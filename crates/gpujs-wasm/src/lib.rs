//! WebAssembly (`wasm32`) WebGPU bridge exposing [`mojing::Engine`] to the TypeScript SDK
//! (`packages/gpujs`) via `wasm-bindgen`.
//!
//! # Architecture & Zero-Copy Instanced Memory Contract
//! - **Batched Command Stream**: Scene mutations (nodes, transforms, materials, lights, pools) are
//!   encoded by the TS frontend into an aligned binary buffer and flushed once per frame through
//!   [`WasmEngine::submit_commands`], avoiding per-object JS↔WASM boundary overhead.
//! - **Zero-Copy Linear-Memory Pointers**: For high-frequency `InstancedPool` updates (10k–100k+
//!   instances), [`WasmEngine::pool_transforms_ptr`], [`WasmEngine::pool_colors_ptr`],
//!   [`WasmEngine::pool_user_data_ptr`], and [`WasmEngine::pool_flags_ptr`] export raw byte offsets
//!   into the WASM linear memory (`wasm.memory.buffer`) alongside their element lengths so JS can
//!   construct `Float32Array` / `Uint32Array` views and write directly into Rust's SoA `Vec`s.
//! - **CRITICAL — `WebAssembly.Memory.grow()` Detachment**: Any Rust allocation that grows WASM
//!   linear memory (`memory.grow()`), or any pool `reserve()` that reallocates its underlying
//!   `Vec`s, **detaches** all existing JS `ArrayBuffer` / `TypedArray` views and/or invalidates
//!   previously exported byte offsets. The TypeScript SDK **must** check `view.buffer.byteLength`
//!   (or `view.buffer !== wasm.memory.buffer`) and re-query `pool_*_ptr` / `pool_*_len` after any
//!   WASM call that can allocate (especially `submit_commands`, `reserve`, `load_glb_bytes`, or
//!   `upload_texture_rgba`).

#[cfg(target_arch = "wasm32")]
mod wasm_bridge {
use glam::{Vec3, Vec4};
use mojing::math::Ray;
use mojing::renderer::picking::{
    PICK_BYTES_PER_PIXEL, clamp_pick_rect, extract_unique_ids_from_padded_rows,
    reconstruct_world_position,
};
use mojing::resource::custom_material::{
    CustomMaterialMode, CustomShaderDesc, CustomUniformBlock,
};
use mojing::resource::{AlphaMode, CullMode, PbrMaterialDesc, TextureColorSpace};
use mojing::scene::raycast::RaycastOptions;
use mojing::{Engine, MojingError};
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// Converts a typed [`MojingError`] into a plain JS error object `{ code: string, message: string }`
/// matching the TypeScript SDK's `GpuJsError` contract.
fn to_js_error(err: MojingError) -> JsValue {
    let obj = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&obj, &"code".into(), &err.code().into());
    let _ = js_sys::Reflect::set(&obj, &"message".into(), &err.to_string().into());
    obj.into()
}

/// Serializable node metadata returned to TypeScript after importing a `.glb` asset.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsImportedNode {
    /// Assigned TypeScript/client node ID.
    client_id: u32,
    /// Parent node's client ID, or `None` for the imported root.
    parent_client_id: Option<u32>,
    /// Optional glTF node name preserved for scene-graph lookup on the TS side.
    name: Option<String>,
}

/// Serializable result payload returned by [`WasmEngine::load_glb_bytes`].
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsGltfImportResult {
    /// Client ID of the synthetic or glTF root node.
    root_client_id: u32,
    /// Next unused client ID so the TS ID allocator stays synchronized with Rust.
    next_client_id: u32,
    /// Flat list of all imported nodes in hierarchy order.
    nodes: Vec<JsImportedNode>,
}

/// Serializable per-frame GPU telemetry returned by [`WasmEngine::get_frame_stats`].
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsFrameStats {
    total_instances: u32,
    visible_instances: u32,
    culled_ratio: f32,
    draw_calls: u32,
}

/// Serializable CPU BVH raycast intersection returned by `WasmEngine::raycast_sync`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsRaycastHit {
    node_id: u32,
    distance: f32,
    point: [f32; 3],
    normal: [f32; 3],
    uv: [f32; 2],
    triangle_index: u32,
}

/// Serializable single-pixel GPU pick hit returned by `WasmEngine::pick_async`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsPickHit {
    node_id: u32,
    instance_id: u32,
    world_position: [f32; 3],
}

/// Serializable marquee GPU pick ID pair returned by `WasmEngine::pick_rect_async`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsPickId {
    node_id: u32,
    instance_id: u32,
}

/// Maps a `wgpu::Buffer` asynchronously on WASM without requiring `futures-channel` or blocking.
async fn map_buffer_read_async(buffer: &wgpu::Buffer) -> Result<(), MojingError> {
    let slice = buffer.slice(..);
    let promise = js_sys::Promise::new(&mut |resolve, reject| {
        slice.map_async(wgpu::MapMode::Read, move |res| match res {
            Ok(()) => {
                let _ = resolve.call0(&JsValue::UNDEFINED);
            }
            Err(e) => {
                let _ = reject.call1(&JsValue::UNDEFINED, &JsValue::from_str(&format!("{e:?}")));
            }
        });
    });
    wasm_bindgen_futures::JsFuture::from(promise)
        .await
        .map(|_| ())
        .map_err(|e| MojingError::DeviceLost(format!("pick buffer map_async failed: {e:?}")))
}

/// WebAssembly engine wrapper exposed to the TypeScript SDK (`packages/gpujs`).
///
/// Owns the browser WebGPU canvas surface (`wgpu::SurfaceTarget::Canvas`) and the platform-agnostic
/// [`mojing::Engine`]. Calling [`Self::dispose`] releases all GPU resources immediately and
/// marks the handle disposed so subsequent calls fail cleanly with `INVALID_HANDLE`.
#[wasm_bindgen]
pub struct WasmEngine {
    /// Browser WebGPU canvas surface (`None` after [`Self::dispose`]).
    surface: Option<wgpu::Surface<'static>>,
    /// Active surface configuration preserved for resize and `Outdated`/`Lost` reconfiguration.
    surface_config: wgpu::SurfaceConfiguration,
    /// Core `wgpu` rendering engine (`None` after [`Self::dispose`]).
    engine: Option<Engine>,
    /// Sticky disposal flag preventing use-after-dispose from JS.
    disposed: bool,
}

#[wasm_bindgen]
impl WasmEngine {
    /// Initializes a WebGPU device & surface bound to `canvas`.
    ///
    /// Probes `navigator.gpu` explicitly before creating a `BROWSER_WEBGPU`-only `wgpu::Instance`,
    /// requests the adapter's full supported limits, registers an optional `on_device_lost` JS
    /// callback, and prefers an sRGB format with `CompositeAlphaMode::PreMultiplied` so transparent
    /// backgrounds composite cleanly over HTML DOM content.
    pub async fn create(
        canvas: web_sys::HtmlCanvasElement,
        width: u32,
        height: u32,
        on_device_lost: Option<js_sys::Function>,
    ) -> Result<WasmEngine, JsValue> {
        console_error_panic_hook::set_once();

        let window = web_sys::window().ok_or_else(|| {
            to_js_error(MojingError::WebGpuUnavailable("window unavailable".into()))
        })?;
        let navigator = window.navigator();
        let gpu_prop = js_sys::Reflect::get(&navigator, &"gpu".into()).unwrap_or(JsValue::UNDEFINED);
        if gpu_prop.is_undefined() || gpu_prop.is_null() {
            return Err(to_js_error(MojingError::WebGpuUnavailable(
                "navigator.gpu is not available in this browser".into(),
            )));
        }

        // Restrict strictly to the browser WebGPU backend (no WebGL fallback).
        let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
        desc.backends = wgpu::Backends::BROWSER_WEBGPU;
        let instance = wgpu::Instance::new(desc);

        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .map_err(|e| to_js_error(MojingError::WebGpuUnavailable(e.to_string())))?;

        let adapter = match instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
                ..Default::default()
            })
            .await
        {
            Ok(adapter) => adapter,
            Err(_) => instance
                .request_adapter(&wgpu::RequestAdapterOptions {
                    power_preference: wgpu::PowerPreference::None,
                    compatible_surface: Some(&surface),
                    force_fallback_adapter: false,
                    ..Default::default()
                })
                .await
                .map_err(|e| to_js_error(MojingError::AdapterNotFound(e.to_string())))?,
        };

        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("gpujs.webgpu_device"),
                required_limits: wgpu::Limits::default().using_resolution(adapter.limits()),
                ..Default::default()
            })
            .await
            .map_err(|e| to_js_error(MojingError::DeviceLost(e.to_string())))?;

        if let Some(cb) = on_device_lost {
            // Wrap non-Send JS Function for wgpu's Send+Sync callback bound (safe on single-threaded wasm32).
            let cb_holder = send_wrapper::SendClosure(cb);
            device.set_device_lost_callback(move |reason, message| {
                let err = to_js_error(MojingError::DeviceLost(format!("{reason:?}: {message}")));
                let _ = cb_holder.0.call1(&JsValue::NULL, &err);
            });
        }

        let caps = surface.get_capabilities(&adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(|f| {
                matches!(
                    f,
                    wgpu::TextureFormat::Bgra8UnormSrgb | wgpu::TextureFormat::Rgba8UnormSrgb
                )
            })
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| {
                to_js_error(MojingError::AdapterNotFound(
                    "WebGPU surface reported zero supported swapchain formats".into(),
                ))
            })?;

        // Prefer PreMultiplied alpha so `scene.background = 'transparent'` composites over DOM cleanly.
        let alpha_mode = if caps
            .alpha_modes
            .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
        {
            wgpu::CompositeAlphaMode::PreMultiplied
        } else {
            caps.alpha_modes
                .first()
                .copied()
                .unwrap_or(wgpu::CompositeAlphaMode::Auto)
        };

        // Clamp surface config dimensions to >= 1 because WebGPU rejects 0-sized configure calls.
        let safe_w = width.max(1);
        let safe_h = height.max(1);
        let surface_config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            color_space: wgpu::SurfaceColorSpace::Auto,
            width: safe_w,
            height: safe_h,
            present_mode: wgpu::PresentMode::AutoVsync,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            view_formats: vec![],
        };
        surface.configure(&device, &surface_config);

        let engine = Engine::new(device, queue, format, width, height);

        Ok(Self {
            surface: Some(surface),
            surface_config,
            engine: Some(engine),
            disposed: false,
        })
    }

    /// Decodes and executes an aligned binary command stream flushed from the TypeScript SDK.
    ///
    /// Note: Commands that allocate or resize pools (`CreateInstancedPool`, `ReserveInstancedPool`,
    /// geometry creation) may trigger `WebAssembly.Memory.grow()`, detaching cached JS `TypedArray`
    /// views into WASM linear memory.
    pub fn submit_commands(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        if self.disposed {
            return Err(to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        }
        let Some(engine) = &mut self.engine else {
            return Ok(());
        };
        engine.submit_commands(bytes).map_err(to_js_error)
    }

    /// Uploads tightly-packed `RGBA8` pixels to a 2D GPU texture registered under `tex_id`,
    /// with optional hardware sRGB view format and GPU-computed mipmap chain.
    pub fn upload_texture_rgba(
        &mut self,
        tex_id: u32,
        width: u32,
        height: u32,
        srgb: bool,
        generate_mipmaps: bool,
        rgba: &[u8],
    ) -> Result<(), JsValue> {
        let Some(engine) = &mut self.engine else {
            return Err(to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        };
        engine
            .create_texture_rgba8_with_client_id(
                tex_id,
                width,
                height,
                TextureColorSpace::from_bool(srgb),
                generate_mipmaps,
                rgba,
            )
            .map(|_| ())
            .map_err(to_js_error)
    }

    /// Decodes a Radiance `.hdr` file and regenerates GPU Compute IBL cubemaps.
    pub fn load_hdr_environment(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        let Some(engine) = &mut self.engine else {
            return Err(to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        };
        engine
            .load_hdr_environment_bytes(bytes)
            .map_err(to_js_error)
    }

    /// Parses a binary `.glb` slice in Rust, creates all PBR meshes/textures, and returns node metadata.
    pub fn load_glb_bytes(&mut self, bytes: &[u8], start_client_id: u32) -> Result<JsValue, JsValue> {
        let Some(engine) = &mut self.engine else {
            return Err(to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        };
        let mut next_id = start_client_id;
        let res = engine
            .load_glb_bytes(bytes, &mut next_id)
            .map_err(to_js_error)?;
        let payload = JsGltfImportResult {
            root_client_id: res.root_client_id,
            next_client_id: next_id,
            nodes: res
                .nodes
                .into_iter()
                .map(|n| JsImportedNode {
                    client_id: n.client_id,
                    parent_client_id: n.parent_client_id,
                    name: n.name,
                })
                .collect(),
        };
        serde_wasm_bindgen::to_value(&payload)
            .map_err(|e| to_js_error(MojingError::AssetDecodeError(e.to_string())))
    }

    /// Resizes the engine's Reverse-Z depth target and reconfigures the WebGPU canvas surface.
    ///
    /// When `width == 0` or `height == 0` (e.g., hidden/collapsed canvas), skips `surface.configure`
    /// and causes subsequent [`Self::render`] calls to gracefully no-op.
    pub fn resize(&mut self, width: u32, height: u32) {
        if self.disposed {
            return;
        }
        let Some(engine) = &mut self.engine else {
            return;
        };
        engine.resize(width, height);
        if width > 0 && height > 0 {
            self.surface_config.width = width;
            self.surface_config.height = height;
            if let Some(surface) = &self.surface {
                surface.configure(engine.device(), &self.surface_config);
            }
        }
    }

    /// Acquires the current WebGPU swapchain texture, renders from `camera_client_id`, and presents.
    ///
    /// Automatically reconfigures the surface on `Outdated` / `Lost` frames and no-ops when the
    /// canvas dimensions are zero.
    pub fn render(&mut self, camera_client_id: u32, time_sec: f32) -> Result<(), JsValue> {
        if self.disposed {
            return Err(to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        }
        let (Some(engine), Some(surface)) = (&mut self.engine, &self.surface) else {
            return Ok(());
        };
        let (w, h) = engine.dimensions();
        if w == 0 || h == 0 {
            return Ok(());
        }

        let frame = match surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(tex)
            | wgpu::CurrentSurfaceTexture::Suboptimal(tex) => tex,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                surface.configure(engine.device(), &self.surface_config);
                return Ok(());
            }
            _ => return Ok(()),
        };

        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        engine
            .render_by_client_camera(&view, camera_client_id, time_sec)
            .map_err(to_js_error)?;
        engine.queue().present(frame);
        Ok(())
    }

    /// Returns the latest GPU rendering and culling telemetry as a camelCase JS object.
    pub fn get_frame_stats(&self) -> JsValue {
        let stats = self
            .engine
            .as_ref()
            .map(|e| e.frame_stats())
            .unwrap_or_default();
        let js_stats = JsFrameStats {
            total_instances: stats.total_instances,
            visible_instances: stats.visible_instances,
            culled_ratio: stats.culled_ratio,
            draw_calls: stats.draw_calls,
        };
        serde_wasm_bindgen::to_value(&js_stats).unwrap_or(JsValue::NULL)
    }

    /// Performs synchronous world-space CPU BVH raycasting across the active scene (`FR-001`).
    #[allow(clippy::too_many_arguments)]
    pub fn raycast_sync(
        &mut self,
        ox: f32,
        oy: f32,
        oz: f32,
        dx: f32,
        dy: f32,
        dz: f32,
        layers: u32,
        max_distance: f32,
        include_hidden: bool,
    ) -> JsValue {
        let Some(engine) = &mut self.engine else {
            return serde_wasm_bindgen::to_value(&Vec::<JsRaycastHit>::new())
                .unwrap_or(JsValue::NULL);
        };
        let ray = Ray::new(Vec3::new(ox, oy, oz), Vec3::new(dx, dy, dz));
        let hits: Vec<JsRaycastHit> = engine
            .raycast(
                ray,
                RaycastOptions {
                    layers,
                    max_distance,
                    include_hidden,
                },
            )
            .into_iter()
            .map(|h| JsRaycastHit {
                node_id: h.node_id,
                distance: h.distance,
                point: h.point.to_array(),
                normal: h.normal.to_array(),
                uv: h.uv.to_array(),
                triangle_index: h.triangle_index,
            })
            .collect();
        serde_wasm_bindgen::to_value(&hits).unwrap_or(JsValue::NULL)
    }

    /// Encodes a `1×1` GPU ID-Buffer pick synchronously (releasing `&mut self` immediately so
    /// `requestAnimationFrame` never suffers RefCell borrow aliasing) and returns a JS `Promise`
    /// resolving to `null` or `{ nodeId, instanceId, worldPosition }`.
    pub fn pick_async(
        &mut self,
        camera_client_id: u32,
        x: u32,
        y: u32,
        time_sec: f32,
    ) -> js_sys::Promise {
        let prep = (|| -> Result<Option<(wgpu::Buffer, u32, u32, glam::Mat4)>, MojingError> {
            let engine = self.engine.as_mut().ok_or(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            })?;
            let (w, h) = engine.dimensions();
            let Some(rect) = clamp_pick_rect(x, y, 1, 1, w, h) else {
                return Ok(None);
            };
            let &cam_key =
                engine
                    .id_table
                    .cameras
                    .get(&camera_client_id)
                    .ok_or(MojingError::InvalidHandle {
                        kind: "camera",
                        id: camera_client_id,
                    })?;
            let (staging, _bpr, inv_vp) = engine.encode_picking_pass(cam_key, rect, time_sec)?;
            Ok(Some((staging, w, h, inv_vp)))
        })();

        wasm_bindgen_futures::future_to_promise(async move {
            let Some((staging, w, h, inv_vp)) = prep.map_err(to_js_error)? else {
                return Ok(JsValue::NULL);
            };
            map_buffer_read_async(&staging).await.map_err(to_js_error)?;
            let slice = staging.slice(..);
            let data = slice
                .get_mapped_range()
                .map_err(|e| to_js_error(MojingError::DeviceLost(format!("{e:?}"))))?;
            let node_id = u32::from_le_bytes(data[0..4].try_into().unwrap());
            let instance_id = u32::from_le_bytes(data[4..8].try_into().unwrap());
            let depth_bits = u32::from_le_bytes(data[8..12].try_into().unwrap());
            drop(data);
            staging.unmap();

            if node_id == 0 {
                return Ok(JsValue::NULL);
            }
            let world_pos =
                reconstruct_world_position(x, y, w, h, f32::from_bits(depth_bits), inv_vp);
            let hit = JsPickHit {
                node_id,
                instance_id,
                world_position: world_pos.to_array(),
            };
            Ok(serde_wasm_bindgen::to_value(&hit).unwrap_or(JsValue::NULL))
        })
    }

    /// Encodes a marquee `w × h` GPU ID-Buffer pick synchronously and returns a JS `Promise`
    /// resolving to deduplicated `{ nodeId, instanceId }[]` hits.
    pub fn pick_rect_async(
        &mut self,
        camera_client_id: u32,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
        time_sec: f32,
    ) -> js_sys::Promise {
        let prep = (|| -> Result<Option<(wgpu::Buffer, u32, u32, u32)>, MojingError> {
            let engine = self.engine.as_mut().ok_or(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            })?;
            let (vw, vh) = engine.dimensions();
            let Some(rect) = clamp_pick_rect(x, y, w, h, vw, vh) else {
                return Ok(None);
            };
            let (_, _, rw, rh) = rect;
            let &cam_key =
                engine
                    .id_table
                    .cameras
                    .get(&camera_client_id)
                    .ok_or(MojingError::InvalidHandle {
                        kind: "camera",
                        id: camera_client_id,
                    })?;
            let (staging, bpr, _) = engine.encode_picking_pass(cam_key, rect, time_sec)?;
            Ok(Some((staging, rw, rh, bpr)))
        })();

        wasm_bindgen_futures::future_to_promise(async move {
            let Some((staging, rw, rh, bpr)) = prep.map_err(to_js_error)? else {
                return Ok(
                    serde_wasm_bindgen::to_value(&Vec::<JsPickId>::new()).unwrap_or(JsValue::NULL),
                );
            };
            map_buffer_read_async(&staging).await.map_err(to_js_error)?;
            let slice = staging.slice(..);
            let data = slice
                .get_mapped_range()
                .map_err(|e| to_js_error(MojingError::DeviceLost(format!("{e:?}"))))?;
            let ids: Vec<JsPickId> =
                extract_unique_ids_from_padded_rows(&data, rw, rh, bpr, PICK_BYTES_PER_PIXEL)
                    .into_iter()
                    .map(|p| JsPickId {
                        node_id: p.node_id,
                        instance_id: p.instance_id,
                    })
                    .collect();
            drop(data);
            staging.unmap();
            Ok(serde_wasm_bindgen::to_value(&ids).unwrap_or(JsValue::NULL))
        })
    }

    /// Asynchronously compiles and registers a Dual-Mode `CustomShaderMaterial` (`Raw` or `PbrHook`)
    /// inside a non-destructive `wgpu` validation error scope (`FR-003`, `FR-004`).
    #[allow(clippy::too_many_arguments)]
    pub async fn create_custom_material_async(
        &mut self,
        mat_id: u32,
        mode: u32,
        vertex_wgsl: String,
        fragment_wgsl: String,
        base_color: Vec<f32>,
        metallic: f32,
        roughness: f32,
        alpha_mode: u32,
        cull_mode: u32,
        uniforms_f32: Vec<f32>,
    ) -> Result<(), JsValue> {
        let engine = self.engine.as_mut().ok_or_else(|| {
            to_js_error(MojingError::InvalidHandle {
                kind: "renderer",
                id: 0,
            })
        })?;

        let mut uniforms = CustomUniformBlock::default();
        for slot in 0..16 {
            let base = slot * 4;
            if base + 3 < uniforms_f32.len() {
                uniforms.set_slot(
                    slot,
                    [
                        uniforms_f32[base],
                        uniforms_f32[base + 1],
                        uniforms_f32[base + 2],
                        uniforms_f32[base + 3],
                    ],
                );
            }
        }
        let bc = if base_color.len() >= 4 {
            Vec4::new(base_color[0], base_color[1], base_color[2], base_color[3])
        } else {
            Vec4::ONE
        };

        let desc = CustomShaderDesc {
            mode: CustomMaterialMode::from_u32(mode),
            vertex_wgsl,
            fragment_wgsl,
            base_pbr: PbrMaterialDesc {
                base_color: bc,
                metallic,
                roughness,
                alpha_mode: AlphaMode::from_u32(alpha_mode),
                cull_mode: CullMode::from_u32(cull_mode),
                ..Default::default()
            },
            uniforms,
        };

        engine
            .create_custom_material_with_client_id_async(mat_id, desc)
            .await
            .map(|_| ())
            .map_err(to_js_error)
    }

    /// Returns the raw byte offset in WASM linear memory of `pool_id`'s `transforms: Vec<f32>`
    /// buffer (`0` if `pool_id` does not exist).
    ///
    /// JS constructs a zero-copy `new Float32Array(wasm.memory.buffer, ptr, len)`. Callers MUST
    /// re-query this pointer and recreate the `Float32Array` view whenever `memory.grow()` detaches
    /// `wasm.memory.buffer` or after `reserve()` reallocates the pool's `Vec`.
    pub fn pool_transforms_ptr(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.transforms.as_mut_ptr() as u32)
            .unwrap_or(0)
    }

    /// Returns the number of `f32` elements in `pool_id`'s `transforms` buffer (`12 * capacity` for
    /// TRS mode or `16 * capacity` for Mat4 mode).
    pub fn pool_transforms_len(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.transforms.len() as u32)
            .unwrap_or(0)
    }

    /// Returns the raw byte offset in WASM linear memory of `pool_id`'s `colors: Vec<f32>` buffer
    /// (`0` if not found). Must be re-acquired after `memory.grow()` or pool `reserve()`.
    pub fn pool_colors_ptr(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.colors.as_mut_ptr() as u32)
            .unwrap_or(0)
    }

    /// Returns the number of `f32` elements (`4 * capacity`, linear RGBA) in `pool_id`'s `colors` buffer.
    pub fn pool_colors_len(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.colors.len() as u32)
            .unwrap_or(0)
    }

    /// Returns the raw byte offset in WASM linear memory of `pool_id`'s `user_data: Vec<f32>` buffer
    /// (`0` if not found). Must be re-acquired after `memory.grow()` or pool `reserve()`.
    pub fn pool_user_data_ptr(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.user_data.as_mut_ptr() as u32)
            .unwrap_or(0)
    }

    /// Returns the number of `f32` elements (`4 * capacity`) in `pool_id`'s `user_data` buffer.
    pub fn pool_user_data_len(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.user_data.len() as u32)
            .unwrap_or(0)
    }

    /// Returns the raw byte offset in WASM linear memory of `pool_id`'s `flags: Vec<u32>` buffer
    /// (`0` if not found). Must be re-acquired after `memory.grow()` or pool `reserve()`.
    pub fn pool_flags_ptr(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.flags.as_mut_ptr() as u32)
            .unwrap_or(0)
    }

    /// Returns the number of `u32` elements (`capacity`) in `pool_id`'s `flags` buffer.
    pub fn pool_flags_len(&mut self, pool_id: u32) -> u32 {
        self.engine
            .as_mut()
            .and_then(|e| e.get_pool_by_client_id_mut(pool_id))
            .map(|p| p.flags.len() as u32)
            .unwrap_or(0)
    }

    /// Idempotently drops the WebGPU surface and [`Engine`], freeing GPU resources immediately.
    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.surface = None;
        self.engine = None;
    }
}

/// Internal wrapper allowing a `js_sys::Function` to satisfy `wgpu`'s `Send + Sync` device-lost
/// callback trait bounds on single-threaded `wasm32` targets.
mod send_wrapper {
    pub struct SendClosure(pub js_sys::Function);
    // SAFETY: wasm32 without atomics runs strictly on a single browser thread.
    unsafe impl Send for SendClosure {}
    unsafe impl Sync for SendClosure {}
}
}

#[cfg(target_arch = "wasm32")]
pub use wasm_bridge::*;

#[cfg(test)]
mod tests {
    use mojing::geometry::GeometryData;
    use mojing::MojingError;

    #[test]
    fn mojing_registry_crate_exposes_stable_error_codes_and_geometry() {
        assert_eq!(
            MojingError::WebGpuUnavailable("unavailable".into()).code(),
            "WEBGPU_UNAVAILABLE"
        );
        assert_eq!(
            MojingError::ShaderCompilationError {
                line: Some(7),
                message: "bad wgsl".into(),
            }
            .code(),
            "SHADER_COMPILATION_ERROR"
        );
        let cube = GeometryData::box_mesh(1.0, 1.0, 1.0);
        assert_eq!(cube.indices.len(), 36);
    }
}
