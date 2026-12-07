#![cfg(target_arch = "wasm32")]

use gpujs_core::resource::TextureColorSpace;
use gpujs_core::{Engine, GpuJsError};
use serde::Serialize;
use wasm_bindgen::prelude::*;

fn to_js_error(err: GpuJsError) -> JsValue {
    let obj = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&obj, &"code".into(), &err.code().into());
    let _ = js_sys::Reflect::set(&obj, &"message".into(), &err.to_string().into());
    obj.into()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsImportedNode {
    client_id: u32,
    parent_client_id: Option<u32>,
    name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsGltfImportResult {
    root_client_id: u32,
    next_client_id: u32,
    nodes: Vec<JsImportedNode>,
}

/// WebAssembly engine wrapper exposed to the TypeScript SDK (`packages/gpujs`).
#[wasm_bindgen]
pub struct WasmEngine {
    surface: Option<wgpu::Surface<'static>>,
    surface_config: wgpu::SurfaceConfiguration,
    engine: Option<Engine>,
    disposed: bool,
}

#[wasm_bindgen]
impl WasmEngine {
    /// Initializes a WebGPU device & surface bound to `canvas`.
    pub async fn create(
        canvas: web_sys::HtmlCanvasElement,
        width: u32,
        height: u32,
        on_device_lost: Option<js_sys::Function>,
    ) -> Result<WasmEngine, JsValue> {
        console_error_panic_hook::set_once();

        let window = web_sys::window().ok_or_else(|| {
            to_js_error(GpuJsError::WebGpuUnavailable("window unavailable".into()))
        })?;
        let navigator = window.navigator();
        let gpu_prop = js_sys::Reflect::get(&navigator, &"gpu".into()).unwrap_or(JsValue::UNDEFINED);
        if gpu_prop.is_undefined() || gpu_prop.is_null() {
            return Err(to_js_error(GpuJsError::WebGpuUnavailable(
                "navigator.gpu is not available in this browser".into(),
            )));
        }

        let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
        desc.backends = wgpu::Backends::BROWSER_WEBGPU;
        let instance = wgpu::Instance::new(desc);

        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .map_err(|e| to_js_error(GpuJsError::WebGpuUnavailable(e.to_string())))?;

        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
                ..Default::default()
            })
            .await
            .map_err(|e| to_js_error(GpuJsError::AdapterNotFound(e.to_string())))?;

        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("gpujs.webgpu_device"),
                required_limits: wgpu::Limits::default().using_resolution(adapter.limits()),
                ..Default::default()
            })
            .await
            .map_err(|e| to_js_error(GpuJsError::DeviceLost(e.to_string())))?;

        if let Some(cb) = on_device_lost {
            let cb_holder = send_wrapper::SendClosure(cb);
            device.set_device_lost_callback(move |reason, message| {
                let err = to_js_error(GpuJsError::DeviceLost(format!("{reason:?}: {message}")));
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
            .unwrap_or(caps.formats[0]);

        // Prefer PreMultiplied alpha so `scene.background = 'transparent'` composites over DOM cleanly.
        let alpha_mode = if caps
            .alpha_modes
            .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
        {
            wgpu::CompositeAlphaMode::PreMultiplied
        } else {
            caps.alpha_modes[0]
        };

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

    pub fn submit_commands(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        if self.disposed {
            return Err(to_js_error(GpuJsError::InvalidHandle {
                kind: "renderer",
                id: 0,
            }));
        }
        let Some(engine) = &mut self.engine else {
            return Ok(());
        };
        engine.submit_commands(bytes).map_err(to_js_error)
    }

    /// Uploads tightly-packed RGBA8 pixels to a 2D GPU texture with optional GPU mipmap chain.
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
            return Err(to_js_error(GpuJsError::InvalidHandle {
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
            return Err(to_js_error(GpuJsError::InvalidHandle {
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
            return Err(to_js_error(GpuJsError::InvalidHandle {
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
            .map_err(|e| to_js_error(GpuJsError::AssetDecodeError(e.to_string())))
    }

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

    pub fn render(&mut self, camera_client_id: u32, time_sec: f32) -> Result<(), JsValue> {
        if self.disposed {
            return Err(to_js_error(GpuJsError::InvalidHandle {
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

    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.surface = None;
        self.engine = None;
    }
}

mod send_wrapper {
    pub struct SendClosure(pub js_sys::Function);
    // SAFETY: wasm32 without atomics runs strictly on a single browser thread.
    unsafe impl Send for SendClosure {}
    unsafe impl Sync for SendClosure {}
}
