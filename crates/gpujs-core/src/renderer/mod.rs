//! Core `wgpu 31` rendering engine, Reverse-Z pass orchestration, pipeline caching, and GPU
//! resource management shared across Native and WebGPU/WASM targets.
//!
//! # Bind Group Architecture
//! All standard and GPU-driven instanced shaders adhere to a fixed 3-tier bind group hierarchy
//! ordered from lowest to highest update frequency:
//! - **`@group(0)` — Per-Frame & IBL**:
//!   - `binding 0`: `FrameUniformGpu` (`view`, `proj`, `view_proj`, `inv_view_proj`, camera position, viewport/time, 6 Reverse-Z frustum planes)
//!   - `binding 1`: read-only storage `LightUniformBufferGpu` (analytical lights + environment/background parameters)
//!   - `binding 2`: diffuse irradiance `Cube` texture
//!   - `binding 3`: GGX prefiltered specular `Cube` mip chain (`5` roughness levels)
//!   - `binding 4`: split-sum BRDF integration 2D LUT
//!   - `binding 5`: filtering IBL `Sampler`
//! - **`@group(1)` — Per-Material**:
//!   - Basic materials bind an empty layout (`group1_empty_bind_group`).
//!   - PBR materials bind `PbrMaterialUniformGpu` (`binding 0`), five 2D textures (`baseColor`,
//!     `normal`, `metallicRoughness`, `occlusion`, `emissive` at `bindings 1..=5`), and a
//!     filtering sampler (`binding 6`).
//! - **`@group(2)` — Per-Object / Instance Storage**:
//!   - `binding 0`: read-only storage array of `ObjectGpuData` (`176` bytes per entry)
//!   - `binding 1`: read-only storage array of `u32` `visible_indices` indirection indices
//!   - Standard meshes bind the engine's dynamic frame buffer; GPU-driven `InstancedPool`s swap
//!     `@group(2)` to their pool-local buffers populated by `culling::CullingSystem`.
//!
//! # Reverse-Z & Pass Ordering
//! The engine renders into a `Depth32Float` attachment cleared to `0.0` (far plane) with
//! `CompareFunction::GreaterEqual` (near plane at `1.0`), dramatically improving floating-point
//! depth precision across large clip ranges. Each frame executes:
//! 1. **Stage 0 (Compute)**: Frustum culling & transform assembly for active `InstancedPool`s.
//! 2. **Opaque & Alpha-Mask**: Standard meshes sorted by `(is_pbr, material, front-to-back view_z)`
//!    for Early-Z rejection, followed by opaque indirect-drawn `InstancedPool`s.
//! 3. **HDR Skybox**: Fullscreen triangle at Reverse-Z `z = 0.0` (`GreaterEqual`, no depth write),
//!    shading only uncovered background pixels.
//! 4. **Transparent (`AlphaMode::Blend`)**: Depth writes disabled, alpha blending enabled, sorted
//!    strictly back-to-front by right-handed `view_z`.
//! 5. **Debug Overlay**: Optional frozen-frustum wireframe (`debug_overlay::DebugOverlay`).

pub mod culling;
pub mod debug_overlay;
pub mod hdr;
pub mod ibl;
pub mod mega_buffer;

use std::collections::HashMap;
use std::num::NonZeroU64;

use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec4};
use slotmap::SlotMap;

use crate::command::{ClientIdTable, DecodedCommand, WirePbrMaterial, decode_command_stream};
use crate::error::{GpuJsError, GpuJsResult};
use crate::geometry::{GeometryData, VertexPbr};
use crate::loader::gltf_loader::{GltfImportResult, load_glb_into_engine};
use crate::math::extract_frustum_planes_reverse_z;
use crate::renderer::culling::CullingSystem;
use crate::renderer::debug_overlay::DebugOverlay;
use crate::renderer::hdr::decode_radiance_hdr;
use crate::renderer::ibl::{EnvironmentMap, IblGenerator};
use crate::renderer::mega_buffer::{GeometrySlice, MegaBuffer};
use crate::resource::{
    AlphaMode, BasicMaterialData, CameraKey, CullMode, GeometryKey, MaterialKey, MaterialRecord,
    MeshAttachment, PbrMaterialDesc, PbrMaterialUniformGpu, TextureColorSpace, TextureKey,
    TextureManager,
};
use crate::scene::instanced_pool::{InstancedPoolKey, InstancedPoolRecord, TransformMode};
use crate::scene::light::{LightRecord, LightUniformBufferGpu};
use crate::scene::{BackgroundMode, Scene};
use crate::shader::ShaderRegistry;

/// Real-time GPU rendering & culling telemetry reported by [`Engine::frame_stats`].
///
/// For GPU-culled `InstancedPool`s, `visible_instances` reflects the most recently completed
/// non-blocking double-buffered staging readback (at most 1–2 frames behind the GPU timeline).
#[derive(Debug, Copy, Clone, Default)]
pub struct FrameStats {
    /// Total active instances across all visible `InstancedPool`s submitted this frame.
    pub total_instances: u32,
    /// Surviving (post-cull) instances reported by GPU readback (or `active_count` if culling is off).
    pub visible_instances: u32,
    /// Fraction of instances culled in `[0.0, 1.0]` (`1.0 - visible_instances / total_instances`).
    pub culled_ratio: f32,
    /// Total render-pass draw calls issued this frame (standard + indirect pools + skybox + debug).
    pub draw_calls: u32,
}

/// `@group(0) @binding(0)` — Per-frame camera & frustum uniform (compile-time verified 384-byte WGSL std140 layout).
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct FrameUniformGpu {
    /// Column-major world-to-view matrix.
    pub view: [[f32; 4]; 4],
    /// Column-major Reverse-Z view-to-clip projection matrix (near = `1.0`, far = `0.0`).
    pub proj: [[f32; 4]; 4],
    /// Column-major combined `proj * view` matrix.
    pub view_proj: [[f32; 4]; 4],
    /// Column-major inverse `(proj * view)^-1`, used by the skybox shader to reconstruct world rays.
    pub inv_view_proj: [[f32; 4]; 4],
    /// Camera world position in `.xyz` and near clip distance in `.w`.
    pub camera_pos: [f32; 4],
    /// `(viewport_width, viewport_height, time_sec, far_clip)`.
    pub viewport_time: [f32; 4],
    /// Six inward-facing Reverse-Z clip frustum planes `(nx, ny, nz, d)` normalized for sphere tests.
    pub frustum_planes: [[f32; 4]; 6],
}

// Compile-time std140 layout verification matching `FrameUniform` in `shaders/common.wgsl`.
const _: () = {
    assert!(std::mem::size_of::<FrameUniformGpu>() == 384);
    assert!(std::mem::offset_of!(FrameUniformGpu, camera_pos) == 256);
    assert!(std::mem::offset_of!(FrameUniformGpu, viewport_time) == 272);
    assert!(std::mem::offset_of!(FrameUniformGpu, frustum_planes) == 288);
};

/// `@group(2) @binding(0)` — Per-object storage entry shared across standard & instanced draws (176 bytes, 16-byte aligned).
///
/// Both CPU-assembled standard meshes and GPU-assembled `InstancedPool` compute outputs write this
/// exact layout so the same vertex/fragment shaders render both paths identically.
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct ObjectGpuData {
    /// Column-major local-to-world model matrix.
    pub model: [[f32; 4]; 4],
    /// Column-major inverse-transpose normal matrix (upper-left `3×3` embedded in `mat4x4<f32>`).
    pub normal_matrix: [[f32; 4]; 4],
    /// Per-instance linear RGBA tint (used directly by Basic materials and multiplied into PBR albedo).
    pub base_color: [f32; 4],
    /// Arbitrary per-instance custom float4 payload forwarded to shaders.
    pub user_data: [f32; 4],
    /// Packed metadata `[client_id, instance_index, shadow_flags, reserved]`.
    pub ids: [u32; 4],
}

// Compile-time storage-buffer layout verification matching `ObjectData` in `shaders/common.wgsl`.
const _: () = {
    assert!(std::mem::size_of::<ObjectGpuData>() == 176);
    assert!(std::mem::offset_of!(ObjectGpuData, base_color) == 128);
    assert!(std::mem::offset_of!(ObjectGpuData, user_data) == 144);
    assert!(std::mem::offset_of!(ObjectGpuData, ids) == 160);
};

/// Cache key identifying a unique `wgpu::RenderPipeline` permutation in [`Engine::pipeline_cache`].
///
/// Materials sharing the same shader class, alpha blending mode, face culling state, and target
/// surface format reuse a single compiled GPU pipeline regardless of how many distinct material
/// uniforms or textures exist.
#[derive(Debug, Copy, Clone, PartialEq, Eq, Hash)]
struct PipelineKey {
    /// `true` for the PBR metallic-roughness + IBL shader, `false` for the unlit/basic shader.
    is_pbr: bool,
    /// Opaque, alpha-mask, or alpha-blended transparency state (controls blend state and depth write).
    alpha_mode: AlphaMode,
    /// Back-face, front-face, or disabled (`None`, double-sided) rasterizer culling.
    cull_mode: CullMode,
    /// Color attachment pixel format of the target surface or headless texture.
    color_format: wgpu::TextureFormat,
}

/// Platform-agnostic core `wgpu` rendering engine driving both Native and WebGPU/WASM targets.
///
/// Owns the GPU device/queue, scene graph, `MegaBuffer`, `IblGenerator`, `CullingSystem`,
/// `DebugOverlay`, bind group layouts, and lazy `RenderPipeline` cache.
pub struct Engine {
    /// Logical `wgpu` device handle.
    device: wgpu::Device,
    /// Primary GPU command queue.
    queue: wgpu::Queue,
    /// Target color attachment format (e.g. `Bgra8UnormSrgb` or `Rgba8UnormSrgb`).
    color_format: wgpu::TextureFormat,
    /// Current viewport width in physical pixels (`0` when minimized).
    width: u32,
    /// Current viewport height in physical pixels (`0` when minimized).
    height: u32,
    /// Lazily (re-)allocated Reverse-Z `Depth32Float` texture view matching `(width, height)`.
    depth_view: Option<wgpu::TextureView>,

    /// Hierarchical scene graph, cameras, lights, and background/environment settings.
    pub scene: Scene,
    /// Mapping from TypeScript/client numeric IDs to internal generational `SlotMap` keys.
    pub id_table: ClientIdTable,
    /// WGSL `#include` preprocessor and built-in shader source registry.
    pub shaders: ShaderRegistry,
    /// 2D texture registry with default fallback textures and GPU mipmap generation.
    pub textures: TextureManager,
    /// Compute-shader IBL precomputation pipelines and device-lifetime BRDF LUT.
    ibl_generator: IblGenerator,
    /// Active GPU-resident IBL environment cubemaps (default procedural studio or loaded `.hdr`).
    environment: EnvironmentMap,

    /// Unified GPU vertex/index bump allocator for all meshes.
    mega_buffer: MegaBuffer,
    /// Uploaded geometry slices indexed by generational `GeometryKey`.
    geometries: SlotMap<GeometryKey, GeometrySlice>,
    /// Basic and PBR material records indexed by generational `MaterialKey`.
    materials: SlotMap<MaterialKey, MaterialRecord>,
    /// GPU-driven instanced mesh pools indexed by generational `InstancedPoolKey`.
    pub instanced_pools: SlotMap<InstancedPoolKey, InstancedPoolRecord>,

    /// Compute frustum-culling & indirect-draw pipeline.
    culling_system: CullingSystem,
    /// Wireframe debug renderer visualizing the frozen culling frustum.
    debug_overlay: DebugOverlay,
    /// When `true`, compute culling tests against `frozen_frustum` instead of the live camera.
    freeze_culling: bool,
    /// Captured `(frustum_planes, inv_view_proj)` snapshot while `freeze_culling` is active.
    frozen_frustum: Option<([Vec4; 6], Mat4)>,
    /// Telemetry snapshot captured at the end of the most recent rendered frame.
    last_stats: FrameStats,

    /// Compiled WGSL module for `basic.wgsl`.
    basic_shader_module: wgpu::ShaderModule,
    /// Preprocessed and compiled WGSL module for `pbr.wgsl`.
    pbr_shader_module: wgpu::ShaderModule,
    /// Dedicated fullscreen-triangle HDR skybox pipeline (Reverse-Z `z = 0.0`, `GreaterEqual`).
    skybox_pipeline: wgpu::RenderPipeline,

    /// `@group(0)` layout: `FrameUniformGpu` + `LightUniformBufferGpu` + IBL textures & sampler.
    group0_layout: wgpu::BindGroupLayout,
    /// `@group(1)` layout for PBR materials: uniform + 5 textures + sampler.
    group1_pbr_layout: wgpu::BindGroupLayout,
    /// `@group(2)` layout: `ObjectGpuData[]` + `visible_indices: u32[]`.
    group2_layout: wgpu::BindGroupLayout,
    /// Pipeline layout for Basic shaders (`group0`, empty `group1`, `group2`).
    basic_pipeline_layout: wgpu::PipelineLayout,
    /// Pipeline layout for PBR shaders (`group0`, `group1_pbr`, `group2`).
    pbr_pipeline_layout: wgpu::PipelineLayout,
    /// Lazy cache of compiled `RenderPipeline`s keyed by [`PipelineKey`].
    pipeline_cache: HashMap<PipelineKey, wgpu::RenderPipeline>,

    /// Per-frame camera/frustum uniform buffer (`@group(0) @binding(0)`).
    frame_uniform_buf: wgpu::Buffer,
    /// Per-frame light & environment storage buffer (`@group(0) @binding(1)`).
    light_storage_buf: wgpu::Buffer,
    /// Active `@group(0)` bind group (rebuilt when the HDR environment changes).
    group0_bind_group: wgpu::BindGroup,
    /// Empty `@group(1)` bind group bound for Basic materials.
    group1_empty_bind_group: wgpu::BindGroup,

    /// Dynamic per-frame storage buffer holding [`ObjectGpuData`] for standard (non-instanced) meshes.
    object_storage_buf: wgpu::Buffer,
    /// Allocated element capacity of `object_storage_buf` and `visible_indices_buf`.
    object_storage_capacity: usize,
    /// Identity indirection index buffer (`0, 1, 2, ...`) for standard meshes (`@group(2) @binding(1)`).
    visible_indices_buf: wgpu::Buffer,
    /// `@group(2)` bind group for standard meshes (rebuilt whenever `object_storage_capacity` grows).
    group2_bind_group: wgpu::BindGroup,
}

impl Engine {
    /// Reverse-Z depth attachment format (`Depth32Float`, cleared to `0.0`, tested with `GreaterEqual`).
    pub const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
    /// Initial capacity of the standard-mesh `ObjectGpuData` storage buffer before 2× growth.
    const INITIAL_OBJECT_CAPACITY: usize = 256;

    /// Initializes the core rendering engine on an already-created `wgpu` device and queue.
    ///
    /// Precompiles built-in shaders (`basic.wgsl`, `pbr.wgsl`, `skybox.wgsl`), constructs the
    /// 3-tier `@group(0)`/`@group(1)`/`@group(2)` bind group layouts, generates the device-lifetime
    /// BRDF LUT plus default procedural studio IBL environment, and initializes `MegaBuffer`,
    /// `CullingSystem`, and `DebugOverlay`.
    pub fn new(
        device: wgpu::Device,
        queue: wgpu::Queue,
        color_format: wgpu::TextureFormat,
        width: u32,
        height: u32,
    ) -> Self {
        let shaders = ShaderRegistry::with_builtins();
        let textures = TextureManager::new(&device, &queue);
        let ibl_generator = IblGenerator::new(&device, &queue);
        let environment = ibl_generator.generate_default_studio(&device, &queue);

        let basic_shader_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.basic_wgsl"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/basic.wgsl").into()),
        });

        let pbr_wgsl = shaders
            .preprocess("pbr.wgsl", &[])
            .expect("built-in pbr.wgsl must preprocess cleanly");
        let pbr_shader_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.pbr_wgsl"),
            source: wgpu::ShaderSource::Wgsl(pbr_wgsl.into()),
        });

        let skybox_wgsl = shaders
            .preprocess("skybox.wgsl", &[])
            .expect("built-in skybox.wgsl must preprocess cleanly");
        let skybox_shader_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.skybox_wgsl"),
            source: wgpu::ShaderSource::Wgsl(skybox_wgsl.into()),
        });

        // Group 0: FrameUniform + Lights Storage + IBL (Irradiance, Prefilter, BRDF LUT, Sampler)
        let group0_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.group0_frame_ibl_layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: NonZeroU64::new(
                            std::mem::size_of::<FrameUniformGpu>() as u64,
                        ),
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: NonZeroU64::new(
                            std::mem::size_of::<LightUniformBufferGpu>() as u64,
                        ),
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });

        let group1_empty_layout =
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("gpujs.group1_empty_layout"),
                entries: &[],
            });

        // Group 1 (PBR): PbrMaterialUniform + 5 textures + sampler
        let tex_2d_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let group1_pbr_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.group1_pbr_layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: NonZeroU64::new(
                            std::mem::size_of::<PbrMaterialUniformGpu>() as u64,
                        ),
                    },
                    count: None,
                },
                tex_2d_entry(1),
                tex_2d_entry(2),
                tex_2d_entry(3),
                tex_2d_entry(4),
                tex_2d_entry(5),
                wgpu::BindGroupLayoutEntry {
                    binding: 6,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });

        // Group 2: Per-object storage buffer (`ObjectGpuData[]`) + `visible_indices: u32[]`
        // indirection buffer. Shared between standard draws and compute-culled `InstancedPool`s.
        let group2_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.group2_objects_layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: NonZeroU64::new(
                            std::mem::size_of::<ObjectGpuData>() as u64,
                        ),
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: NonZeroU64::new(4),
                    },
                    count: None,
                },
            ],
        });

        let basic_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("gpujs.basic_pipeline_layout"),
                bind_group_layouts: &[
                    Some(&group0_layout),
                    Some(&group1_empty_layout),
                    Some(&group2_layout),
                ],
                immediate_size: 0,
            });

        let pbr_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.pbr_pipeline_layout"),
            bind_group_layouts: &[
                Some(&group0_layout),
                Some(&group1_pbr_layout),
                Some(&group2_layout),
            ],
            immediate_size: 0,
        });

        // Skybox pipeline renders a vertex-less fullscreen triangle (`draw(0..3, 0..1)`) at
        // Reverse-Z depth 0.0 after all opaque geometry so Early-Z skips occluded skybox pixels.
        let skybox_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.skybox_pipeline_layout"),
            bind_group_layouts: &[Some(&group0_layout)],
            immediate_size: 0,
        });
        let skybox_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("gpujs.skybox_pipeline"),
            layout: Some(&skybox_pl),
            vertex: wgpu::VertexState {
                module: &skybox_shader_module,
                entry_point: Some("vs_skybox"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: Self::DEPTH_FORMAT,
                depth_write_enabled: Some(false),
                // Drawn at z=0.0 (Reverse-Z far plane); only shades untouched background pixels!
                depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &skybox_shader_module,
                entry_point: Some("fs_skybox"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: color_format,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let frame_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.frame_uniform_buf"),
            size: std::mem::size_of::<FrameUniformGpu>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let light_storage_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.light_storage_buf"),
            size: std::mem::size_of::<LightUniformBufferGpu>() as u64,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let group0_bind_group = Self::build_group0_bind_group(
            &device,
            &group0_layout,
            &frame_uniform_buf,
            &light_storage_buf,
            &environment,
            &ibl_generator,
        );

        let group1_empty_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.group1_empty_bg"),
            layout: &group1_empty_layout,
            entries: &[],
        });

        let (object_storage_buf, visible_indices_buf, group2_bind_group) =
            Self::create_object_buffers(&device, &group2_layout, Self::INITIAL_OBJECT_CAPACITY);

        let depth_view = if width > 0 && height > 0 {
            Some(Self::create_depth_view(&device, width, height))
        } else {
            None
        };

        let mega_buffer = MegaBuffer::new(&device);
        let culling_system = CullingSystem::new(&device);
        let debug_overlay = DebugOverlay::new(
            &device,
            &shaders,
            &group0_layout,
            color_format,
            Self::DEPTH_FORMAT,
        );

        Self {
            device,
            queue,
            color_format,
            width,
            height,
            depth_view,
            scene: Scene::new(),
            id_table: ClientIdTable::default(),
            shaders,
            textures,
            ibl_generator,
            environment,
            mega_buffer,
            geometries: SlotMap::with_key(),
            materials: SlotMap::with_key(),
            instanced_pools: SlotMap::with_key(),
            culling_system,
            debug_overlay,
            freeze_culling: false,
            frozen_frustum: None,
            last_stats: FrameStats::default(),
            basic_shader_module,
            pbr_shader_module,
            skybox_pipeline,
            group0_layout,
            group1_pbr_layout,
            group2_layout,
            basic_pipeline_layout,
            pbr_pipeline_layout,
            pipeline_cache: HashMap::new(),
            frame_uniform_buf,
            light_storage_buf,
            group0_bind_group,
            group1_empty_bind_group,
            object_storage_buf,
            object_storage_capacity: Self::INITIAL_OBJECT_CAPACITY,
            visible_indices_buf,
            group2_bind_group,
        }
    }

    /// Builds the `@group(0)` bind group pairing per-frame buffers with the active [`EnvironmentMap`]
    /// and device-lifetime BRDF LUT. Called at init and whenever a new `.hdr` environment is loaded.
    fn build_group0_bind_group(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        frame_uniform_buf: &wgpu::Buffer,
        light_storage_buf: &wgpu::Buffer,
        env: &EnvironmentMap,
        ibl: &IblGenerator,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.group0_frame_ibl_bg"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: frame_uniform_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: light_storage_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&env.irradiance_view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(&env.prefilter_view),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: wgpu::BindingResource::TextureView(&ibl.brdf_lut_view),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::Sampler(&ibl.ibl_sampler),
                },
            ],
        })
    }

    /// Returns a reference to the underlying `wgpu::Device`.
    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    /// Returns a reference to the primary `wgpu::Queue`.
    pub fn queue(&self) -> &wgpu::Queue {
        &self.queue
    }

    /// Returns the color attachment `wgpu::TextureFormat` this engine's pipelines target.
    pub fn color_format(&self) -> wgpu::TextureFormat {
        self.color_format
    }

    /// Returns the `@group(0)` (frame + lights + IBL) `wgpu::BindGroupLayout`.
    pub fn group0_layout(&self) -> &wgpu::BindGroupLayout {
        &self.group0_layout
    }

    /// Returns the `@group(1)` PBR material `wgpu::BindGroupLayout`.
    pub fn group1_pbr_layout(&self) -> &wgpu::BindGroupLayout {
        &self.group1_pbr_layout
    }

    /// Returns the current viewport dimensions `(width, height)` in physical pixels.
    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    /// Returns the GPU rendering and culling telemetry recorded on the last rendered frame.
    pub fn frame_stats(&self) -> FrameStats {
        self.last_stats
    }

    /// Toggles culling-frustum freeze mode for debugging GPU frustum culling.
    ///
    /// When enabled, the next rendered frame snapshots the camera's Reverse-Z frustum planes and
    /// `inv_view_proj` matrix, culling all `InstancedPool`s against that frozen volume and drawing
    /// its wireframe via [`DebugOverlay`]. Disabling clears the cached snapshot immediately.
    pub fn set_freeze_culling_frustum(&mut self, enabled: bool) {
        self.freeze_culling = enabled;
        if !enabled {
            self.frozen_frustum = None;
        }
    }

    /// Allocates a new GPU-driven [`InstancedPoolRecord`] registered under `client_id`.
    ///
    /// Creates both the compute culling `@group(0)` bind group and the render `@group(2)` bind
    /// group so the pool can be culled and drawn via a single `draw_indexed_indirect` call.
    pub fn create_instanced_pool(
        &mut self,
        client_id: u32,
        geometry: GeometryKey,
        material: MaterialKey,
        capacity: usize,
        transform_mode: TransformMode,
        gpu_culling: bool,
    ) -> InstancedPoolKey {
        let pool = InstancedPoolRecord::new(
            &self.device,
            &self.culling_system.bgl,
            &self.group2_layout,
            client_id,
            geometry,
            material,
            capacity,
            transform_mode,
            gpu_culling,
        );
        let key = self.instanced_pools.insert(pool);
        self.id_table.instanced_pools.insert(client_id, key);
        key
    }

    /// Grows an existing `InstancedPool` to at least `new_capacity`, preserving existing instance
    /// data and rebuilding its GPU storage buffers and bind groups.
    pub fn reserve_instanced_pool(&mut self, key: InstancedPoolKey, new_capacity: usize) {
        if let Some(pool) = self.instanced_pools.get_mut(key) {
            pool.reserve(
                &self.device,
                &self.culling_system.bgl,
                &self.group2_layout,
                new_capacity,
            );
        }
    }

    /// Looks up an [`InstancedPoolRecord`] mutably by its TypeScript/client numeric ID.
    ///
    /// Used by `gpujs-wasm` to expose zero-copy linear-memory pointers to the pool's SoA buffers.
    pub fn get_pool_by_client_id_mut(&mut self, client_id: u32) -> Option<&mut InstancedPoolRecord> {
        let &key = self.id_table.instanced_pools.get(&client_id)?;
        self.instanced_pools.get_mut(key)
    }

    /// Allocates a `Depth32Float` Reverse-Z depth texture and view for `(width, height)`.
    fn create_depth_view(device: &wgpu::Device, width: u32, height: u32) -> wgpu::TextureView {
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.depth_reverse_z"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: None,
            format: Self::DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        tex.create_view(&wgpu::TextureViewDescriptor::default())
    }

    /// Allocates the standard-mesh `@group(2)` storage buffers (`ObjectGpuData[]` + `visible_indices`)
    /// and their bind group for `capacity` meshes.
    fn create_object_buffers(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        capacity: usize,
    ) -> (wgpu::Buffer, wgpu::Buffer, wgpu::BindGroup) {
        let cap = capacity.max(1) as u64;
        let obj_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.object_storage_buf"),
            size: cap * (std::mem::size_of::<ObjectGpuData>() as u64),
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let idx_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.visible_indices_buf"),
            size: cap * 4,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.group2_objects_bg"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: obj_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: idx_buf.as_entire_binding(),
                },
            ],
        });
        (obj_buf, idx_buf, bg)
    }

    /// Updates the viewport dimensions and recreates the Reverse-Z depth attachment.
    ///
    /// Passing `0` for either dimension drops the depth attachment and causes subsequent
    /// [`Self::render_to_view`] calls to gracefully no-op (handling minimized windows/canvases).
    pub fn resize(&mut self, width: u32, height: u32) {
        if self.width == width && self.height == height {
            return;
        }
        self.width = width;
        self.height = height;
        self.depth_view = if width > 0 && height > 0 {
            Some(Self::create_depth_view(&self.device, width, height))
        } else {
            None
        };
    }

    /// Uploads mesh `data` into the unified [`MegaBuffer`] and returns its generational [`GeometryKey`].
    pub fn create_geometry(&mut self, data: &GeometryData) -> GeometryKey {
        let slice = self.mega_buffer.upload(&self.device, &self.queue, data);
        self.geometries.insert(slice)
    }

    /// Creates a 2D `RGBA8` GPU texture (sRGB or linear) with optional GPU-generated mipmap chain.
    pub fn create_texture_rgba8(
        &mut self,
        width: u32,
        height: u32,
        color_space: TextureColorSpace,
        generate_mipmaps: bool,
        rgba: &[u8],
    ) -> GpuJsResult<TextureKey> {
        self.textures.create_rgba8(
            &self.device,
            &self.queue,
            width,
            height,
            color_space,
            generate_mipmaps,
            rgba,
        )
    }

    /// Creates a 2D `RGBA8` GPU texture and registers it in [`Self::id_table`] under `client_id`.
    pub fn create_texture_rgba8_with_client_id(
        &mut self,
        client_id: u32,
        width: u32,
        height: u32,
        color_space: TextureColorSpace,
        generate_mipmaps: bool,
        rgba: &[u8],
    ) -> GpuJsResult<TextureKey> {
        let key =
            self.create_texture_rgba8(width, height, color_space, generate_mipmaps, rgba)?;
        self.id_table.textures.insert(client_id, key);
        Ok(key)
    }

    /// Registers an unlit/basic material (binds empty `@group(1)`).
    pub fn create_basic_material(&mut self, mat: BasicMaterialData) -> MaterialKey {
        self.materials.insert(MaterialRecord::Basic(mat))
    }

    /// Creates a metallic-roughness PBR material along with its uniform buffer and `@group(1)` bind group.
    pub fn create_pbr_material(&mut self, desc: PbrMaterialDesc) -> MaterialKey {
        let rec = MaterialRecord::new_pbr(
            &self.device,
            &self.queue,
            &self.group1_pbr_layout,
            &self.textures,
            desc,
        );
        self.materials.insert(rec)
    }

    /// Updates a PBR material's GPU uniform buffer in place, rebuilding its `@group(1)` bind group
    /// only if one or more texture bindings changed.
    pub fn update_pbr_material(
        &mut self,
        key: MaterialKey,
        new_desc: PbrMaterialDesc,
    ) -> GpuJsResult<()> {
        let rec = self
            .materials
            .get_mut(key)
            .ok_or(GpuJsError::InvalidHandle {
                kind: "material",
                id: 0,
            })?;
        match rec {
            MaterialRecord::Pbr {
                desc,
                uniform_buf,
                bind_group,
            } => {
                let textures_changed = desc.base_color_tex != new_desc.base_color_tex
                    || desc.normal_tex != new_desc.normal_tex
                    || desc.metallic_roughness_tex != new_desc.metallic_roughness_tex
                    || desc.occlusion_tex != new_desc.occlusion_tex
                    || desc.emissive_tex != new_desc.emissive_tex;
                *desc = new_desc;
                let u = desc.to_uniform();
                self.queue
                    .write_buffer(uniform_buf, 0, bytemuck::bytes_of(&u));
                if textures_changed {
                    *bind_group = MaterialRecord::build_bind_group(
                        &self.device,
                        &self.group1_pbr_layout,
                        &self.textures,
                        uniform_buf,
                        desc,
                    );
                }
                Ok(())
            }
            MaterialRecord::Basic(_) => Err(GpuJsError::InvalidHandle {
                kind: "pbr_material",
                id: 0,
            }),
        }
    }

    /// Decodes a Radiance `.hdr` binary and regenerates the GPU Compute HDR IBL environment.
    pub fn load_hdr_environment_bytes(&mut self, bytes: &[u8]) -> GpuJsResult<()> {
        let hdr = decode_radiance_hdr(bytes)?;
        self.environment = self
            .ibl_generator
            .generate_from_hdr(&self.device, &self.queue, &hdr);
        self.group0_bind_group = Self::build_group0_bind_group(
            &self.device,
            &self.group0_layout,
            &self.frame_uniform_buf,
            &self.light_storage_buf,
            &self.environment,
            &self.ibl_generator,
        );
        Ok(())
    }

    /// Parses a binary `.glb` asset in Rust and inserts its full PBR hierarchy into `self.scene`.
    pub fn load_glb_bytes(
        &mut self,
        bytes: &[u8],
        next_client_id: &mut u32,
    ) -> GpuJsResult<GltfImportResult> {
        load_glb_into_engine(self, bytes, next_client_id)
    }

    /// Translates wire-format texture client IDs from a decoded command into internal `TextureKey`s.
    fn resolve_wire_pbr(&self, w: WirePbrMaterial) -> PbrMaterialDesc {
        let map_tex = |opt: Option<u32>| opt.and_then(|id| self.id_table.textures.get(&id).copied());
        PbrMaterialDesc {
            base_color: w.base_color,
            metallic: w.metallic,
            roughness: w.roughness,
            normal_scale: w.normal_scale,
            occlusion_strength: w.occlusion_strength,
            emissive: w.emissive,
            alpha_cutoff: w.alpha_cutoff,
            alpha_mode: w.alpha_mode,
            cull_mode: w.cull_mode,
            base_color_tex: map_tex(w.base_color_tex_id),
            normal_tex: map_tex(w.normal_tex_id),
            metallic_roughness_tex: map_tex(w.metallic_roughness_tex_id),
            occlusion_tex: map_tex(w.occlusion_tex_id),
            emissive_tex: map_tex(w.emissive_tex_id),
        }
    }

    /// Decodes and applies an aligned binary command stream flushed from the TS frontend.
    pub fn submit_commands(&mut self, bytes: &[u8]) -> GpuJsResult<()> {
        let commands = decode_command_stream(bytes)?;
        for cmd in commands {
            match cmd {
                DecodedCommand::CreateNode {
                    client_id,
                    layers,
                    visible,
                } => {
                    let key = self.scene.create_node(client_id, layers, visible);
                    self.id_table.nodes.insert(client_id, key);
                }
                DecodedCommand::DestroyNode { client_id } => {
                    if let Some(key) = self.id_table.nodes.remove(&client_id) {
                        self.scene.destroy_node(key);
                    }
                }
                DecodedCommand::SetParent {
                    child_id,
                    parent_id,
                } => {
                    let Some(&child_key) = self.id_table.nodes.get(&child_id) else {
                        continue;
                    };
                    let parent_key = match parent_id {
                        Some(pid) => match self.id_table.nodes.get(&pid) {
                            Some(&pk) => Some(pk),
                            None => continue,
                        },
                        None => None,
                    };
                    self.scene.set_parent(child_key, parent_key)?;
                }
                DecodedCommand::SetTransformTrs { node_id, transform } => {
                    if let Some(&key) = self.id_table.nodes.get(&node_id) {
                        let _ = self.scene.set_transform(key, transform);
                    }
                }
                DecodedCommand::SetVisible { node_id, visible } => {
                    if let Some(&key) = self.id_table.nodes.get(&node_id) {
                        let _ = self.scene.set_visible(key, visible);
                    }
                }
                DecodedCommand::SetLayers { node_id, layers } => {
                    if let Some(&key) = self.id_table.nodes.get(&node_id) {
                        let _ = self.scene.set_layers(key, layers);
                    }
                }
                DecodedCommand::SetBackground { mode } => {
                    self.scene.background = mode;
                }
                DecodedCommand::CreateCamera { cam_id, camera } => {
                    let key = self.scene.create_camera(camera);
                    self.id_table.cameras.insert(cam_id, key);
                }
                DecodedCommand::UpdateCamera { cam_id, camera } => {
                    if let Some(&key) = self.id_table.cameras.get(&cam_id)
                        && let Some(rec) = self.scene.cameras.get_mut(key)
                    {
                        *rec = camera;
                    }
                }
                DecodedCommand::DestroyCamera { cam_id } => {
                    if let Some(key) = self.id_table.cameras.remove(&cam_id) {
                        self.scene.destroy_camera(key);
                    }
                }
                DecodedCommand::CreateGeometry { geo_id, data } => {
                    let key = self.create_geometry(&data);
                    self.id_table.geometries.insert(geo_id, key);
                }
                DecodedCommand::DestroyGeometry { geo_id } => {
                    if let Some(key) = self.id_table.geometries.remove(&geo_id) {
                        self.geometries.remove(key);
                    }
                }
                DecodedCommand::AttachMesh {
                    node_id,
                    geo_id,
                    mat_id,
                    flags,
                } => {
                    let (Some(&nk), Some(&gk), Some(&mk)) = (
                        self.id_table.nodes.get(&node_id),
                        self.id_table.geometries.get(&geo_id),
                        self.id_table.materials.get(&mat_id),
                    ) else {
                        continue;
                    };
                    let attachment = MeshAttachment {
                        geometry: gk,
                        material: mk,
                        cast_shadow: (flags & 1) != 0,
                        receive_shadow: (flags & 2) != 0,
                    };
                    let _ = self.scene.attach_mesh(nk, Some(attachment));
                }
                DecodedCommand::DetachMesh { node_id } => {
                    if let Some(&nk) = self.id_table.nodes.get(&node_id) {
                        let _ = self.scene.attach_mesh(nk, None);
                    }
                }
                DecodedCommand::DestroyTexture { tex_id } => {
                    if let Some(key) = self.id_table.textures.remove(&tex_id) {
                        self.textures.remove(key);
                    }
                }
                DecodedCommand::CreateBasicMaterial { mat_id, material } => {
                    let key = self.create_basic_material(material);
                    self.id_table.materials.insert(mat_id, key);
                }
                DecodedCommand::CreatePbrMaterial { mat_id, material } => {
                    let desc = self.resolve_wire_pbr(material);
                    let key = self.create_pbr_material(desc);
                    self.id_table.materials.insert(mat_id, key);
                }
                DecodedCommand::UpdatePbrMaterial { mat_id, material } => {
                    if let Some(&key) = self.id_table.materials.get(&mat_id) {
                        let desc = self.resolve_wire_pbr(material);
                        let _ = self.update_pbr_material(key, desc);
                    }
                }
                DecodedCommand::DestroyMaterial { mat_id } => {
                    if let Some(key) = self.id_table.materials.remove(&mat_id) {
                        self.materials.remove(key);
                    }
                }
                DecodedCommand::CreateLight {
                    light_id,
                    enabled,
                    kind,
                } => {
                    let key = self.scene.lights.insert(LightRecord {
                        client_id: light_id,
                        enabled,
                        kind,
                    });
                    self.id_table.lights.insert(light_id, key);
                }
                DecodedCommand::UpdateLight {
                    light_id,
                    enabled,
                    kind,
                } => {
                    if let Some(&key) = self.id_table.lights.get(&light_id)
                        && let Some(rec) = self.scene.lights.get_mut(key)
                    {
                        rec.enabled = enabled;
                        rec.kind = kind;
                    }
                }
                DecodedCommand::DestroyLight { light_id } => {
                    if let Some(key) = self.id_table.lights.remove(&light_id) {
                        self.scene.lights.remove(key);
                    }
                }
                DecodedCommand::SetEnvParams {
                    intensity,
                    rotation_rad,
                } => {
                    self.scene.environment_intensity = intensity;
                    self.scene.environment_rotation = rotation_rad;
                }
                DecodedCommand::CreateInstancedPool {
                    pool_id,
                    geo_id,
                    mat_id,
                    capacity,
                    transform_mode,
                    gpu_culling,
                } => {
                    let (Some(&gk), Some(&mk)) = (
                        self.id_table.geometries.get(&geo_id),
                        self.id_table.materials.get(&mat_id),
                    ) else {
                        continue;
                    };
                    self.create_instanced_pool(
                        pool_id,
                        gk,
                        mk,
                        capacity as usize,
                        transform_mode,
                        gpu_culling,
                    );
                }
                DecodedCommand::ReserveInstancedPool {
                    pool_id,
                    new_capacity,
                } => {
                    if let Some(&pk) = self.id_table.instanced_pools.get(&pool_id) {
                        self.reserve_instanced_pool(pk, new_capacity as usize);
                    }
                }
                DecodedCommand::SetPoolCount {
                    pool_id,
                    active_count,
                } => {
                    if let Some(&pk) = self.id_table.instanced_pools.get(&pool_id)
                        && let Some(pool) = self.instanced_pools.get_mut(pk)
                    {
                        pool.set_active_count(active_count as usize)?;
                    }
                }
                DecodedCommand::MarkPoolDirtyRange {
                    pool_id,
                    start,
                    count,
                    mask,
                } => {
                    if let Some(&pk) = self.id_table.instanced_pools.get(&pool_id)
                        && let Some(pool) = self.instanced_pools.get_mut(pk)
                    {
                        pool.mark_dirty_range(start as usize, count as usize, mask)?;
                    }
                }
                DecodedCommand::SetPoolFlags {
                    pool_id,
                    gpu_culling,
                    visible,
                    layers,
                    shadow_flags,
                } => {
                    if let Some(&pk) = self.id_table.instanced_pools.get(&pool_id)
                        && let Some(pool) = self.instanced_pools.get_mut(pk)
                    {
                        pool.gpu_culling = gpu_culling;
                        pool.visible = visible;
                        pool.layers = layers;
                        pool.cast_shadow = (shadow_flags & 1) != 0;
                        pool.receive_shadow = (shadow_flags & 2) != 0;
                    }
                }
                DecodedCommand::DestroyInstancedPool { pool_id } => {
                    if let Some(pk) = self.id_table.instanced_pools.remove(&pool_id) {
                        self.instanced_pools.remove(pk);
                    }
                }
                DecodedCommand::SetFreezeCulling { enabled } => {
                    self.set_freeze_culling_frustum(enabled);
                }
            }
        }
        Ok(())
    }

    /// Returns a cached `wgpu::RenderPipeline` for `(is_pbr, alpha_mode, cull_mode, color_format)`,
    /// compiling and inserting it on first use.
    ///
    /// All pipelines share Reverse-Z `Depth32Float` depth testing (`CompareFunction::GreaterEqual`)
    /// and counter-clockwise front faces (`FrontFace::Ccw`). Transparent (`AlphaMode::Blend`)
    /// pipelines enable standard `ALPHA_BLENDING` and disable depth writes (`depth_write_enabled:
    /// Some(false)`) so back-to-front layers composite without occluding one another.
    fn get_or_create_pipeline(
        &mut self,
        is_pbr: bool,
        alpha_mode: AlphaMode,
        cull_mode: CullMode,
    ) -> &wgpu::RenderPipeline {
        let key = PipelineKey {
            is_pbr,
            alpha_mode,
            cull_mode,
            color_format: self.color_format,
        };
        if !self.pipeline_cache.contains_key(&key) {
            let is_transparent = alpha_mode == AlphaMode::Blend;
            let (layout, module, label) = if is_pbr {
                (&self.pbr_pipeline_layout, &self.pbr_shader_module, "gpujs.pbr_pipeline")
            } else {
                (&self.basic_pipeline_layout, &self.basic_shader_module, "gpujs.basic_pipeline")
            };
            let blend = if is_transparent {
                wgpu::BlendState::ALPHA_BLENDING
            } else {
                wgpu::BlendState::REPLACE
            };
            let pipeline = self
                .device
                .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some(label),
                    layout: Some(layout),
                    vertex: wgpu::VertexState {
                        module,
                        entry_point: Some("vs_main"),
                        compilation_options: wgpu::PipelineCompilationOptions::default(),
                        buffers: &[Some(VertexPbr::buffer_layout())],
                    },
                    primitive: wgpu::PrimitiveState {
                        topology: wgpu::PrimitiveTopology::TriangleList,
                        strip_index_format: None,
                        front_face: wgpu::FrontFace::Ccw,
                        cull_mode: cull_mode.to_wgpu(),
                        unclipped_depth: false,
                        polygon_mode: wgpu::PolygonMode::Fill,
                        conservative: false,
                    },
                    depth_stencil: Some(wgpu::DepthStencilState {
                        format: Self::DEPTH_FORMAT,
                        // Opaque/Mask write Reverse-Z depth; Blend only depth-tests against opaques.
                        depth_write_enabled: Some(!is_transparent),
                        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                        stencil: wgpu::StencilState::default(),
                        bias: wgpu::DepthBiasState::default(),
                    }),
                    multisample: wgpu::MultisampleState::default(),
                    fragment: Some(wgpu::FragmentState {
                        module,
                        entry_point: Some("fs_main"),
                        compilation_options: wgpu::PipelineCompilationOptions::default(),
                        targets: &[Some(wgpu::ColorTargetState {
                            format: self.color_format,
                            blend: Some(blend),
                            write_mask: wgpu::ColorWrites::ALL,
                        })],
                    }),
                    multiview_mask: None,
                    cache: None,
                });
            self.pipeline_cache.insert(key, pipeline);
        }
        &self.pipeline_cache[&key]
    }

    /// Returns the number of unique `wgpu::RenderPipeline` permutations currently cached.
    pub fn cached_pipeline_count(&self) -> usize {
        self.pipeline_cache.len()
    }

    /// Resolves `client_cam_id` via [`Self::id_table`] and renders a full frame into `color_view`.
    ///
    /// Returns [`GpuJsError::InvalidHandle`] if `client_cam_id` does not correspond to a live camera.
    pub fn render_by_client_camera(
        &mut self,
        color_view: &wgpu::TextureView,
        client_cam_id: u32,
        time_sec: f32,
    ) -> GpuJsResult<()> {
        let Some(&cam_key) = self.id_table.cameras.get(&client_cam_id) else {
            return Err(GpuJsError::InvalidHandle {
                kind: "camera",
                id: client_cam_id,
            });
        };
        self.render_to_view(color_view, cam_key, time_sec)
    }

    /// Executes a complete Reverse-Z frame into `color_view` from `camera_key`.
    ///
    /// # Frame Pipeline
    /// 1. Updates dirty scene-graph world/normal matrices and uploads [`FrameUniformGpu`] +
    ///    `LightUniformBufferGpu`.
    /// 2. Collects layer-matched visible standard meshes, partitions them into opaque/mask
    ///    (sorted by pipeline, material, and front-to-back `view_z` for Early-Z) and
    ///    `AlphaMode::Blend` transparent draws (sorted strictly back-to-front by `view_z`), and
    ///    uploads their `@group(2)` [`ObjectGpuData`] array.
    /// 3. Pre-warms `pipeline_cache` for all active standard meshes and `InstancedPool`s.
    /// 4. **Stage 0 (Compute)**: Dispatches [`CullingSystem::prepare_and_dispatch`] for all active
    ///    layer-matched `InstancedPool`s using either the live camera frustum or the frozen debug
    ///    frustum.
    /// 5. **Main Render Pass** (`Depth32Float`, clear = `0.0`, `GreaterEqual`): draws opaque meshes
    ///    & opaque indirect pools → HDR skybox (`z = 0.0`) → back-to-front transparent meshes &
    ///    transparent indirect pools → optional frozen-frustum wireframe overlay.
    /// 6. Submits the command buffer, schedules non-blocking `map_async` readbacks for culled
    ///    instance counts, and updates [`Self::frame_stats`].
    pub fn render_to_view(
        &mut self,
        color_view: &wgpu::TextureView,
        camera_key: CameraKey,
        time_sec: f32,
    ) -> GpuJsResult<()> {
        if self.width == 0 || self.height == 0 {
            return Ok(());
        }
        if self.depth_view.is_none() {
            self.depth_view = Some(Self::create_depth_view(
                &self.device,
                self.width,
                self.height,
            ));
        }

        self.scene.update_world_matrices();

        let camera = *self
            .scene
            .cameras
            .get(camera_key)
            .ok_or(GpuJsError::InvalidHandle {
                kind: "camera",
                id: 0,
            })?;

        let view = camera.view_matrix();
        let proj = camera.proj_matrix();
        let view_proj = proj * view;
        let inv_view_proj = view_proj.inverse();
        let (near, far) = camera.near_far();
        let frustum = extract_frustum_planes_reverse_z(view_proj);

        let frame_uniform = FrameUniformGpu {
            view: view.to_cols_array_2d(),
            proj: proj.to_cols_array_2d(),
            view_proj: view_proj.to_cols_array_2d(),
            inv_view_proj: inv_view_proj.to_cols_array_2d(),
            camera_pos: [camera.position.x, camera.position.y, camera.position.z, near],
            viewport_time: [self.width as f32, self.height as f32, time_sec, far],
            frustum_planes: frustum.map(|v| v.to_array()),
        };
        self.queue
            .write_buffer(&self.frame_uniform_buf, 0, bytemuck::bytes_of(&frame_uniform));

        let (bg_mode_u32, clear_color, bg_blur, bg_intensity) = match self.scene.background {
            BackgroundMode::Solid(c) => (0u32, c, 0.0f32, 1.0f32),
            BackgroundMode::Skybox { blur, intensity } => {
                (1u32, [0.0, 0.0, 0.0, 1.0], blur, intensity)
            }
            BackgroundMode::Transparent => (2u32, [0.0, 0.0, 0.0, 0.0], 0.0, 1.0),
        };

        let light_gpu = self.scene.lights.pack_gpu(
            true,
            bg_mode_u32,
            clear_color,
            self.scene.environment_intensity,
            self.scene.environment_rotation,
            bg_blur,
            bg_intensity,
        );
        self.queue
            .write_buffer(&self.light_storage_buf, 0, bytemuck::bytes_of(&light_gpu));

        let visible_meshes = self.scene.visible_meshes_for_camera(camera_key);

        struct DrawEntry {
            slice: GeometrySlice,
            mat_key: MaterialKey,
            pipeline_key: PipelineKey,
            obj_idx: u32,
            view_z: f32,
        }

        let mut opaque_draws: Vec<DrawEntry> = Vec::with_capacity(visible_meshes.len());
        let mut transparent_draws: Vec<DrawEntry> = Vec::new();
        let mut gpu_objects: Vec<ObjectGpuData> = Vec::with_capacity(visible_meshes.len());
        let mut visible_indices: Vec<u32> = Vec::with_capacity(visible_meshes.len());

        for item in &visible_meshes {
            let (Some(&geo), Some(mat)) = (
                self.geometries.get(item.mesh.geometry),
                self.materials.get(item.mesh.material),
            ) else {
                continue;
            };
            let idx = gpu_objects.len() as u32;
            let flags =
                u32::from(item.mesh.cast_shadow) | (u32::from(item.mesh.receive_shadow) << 1);
            let instance_color = match mat {
                MaterialRecord::Basic(b) => b.base_color.to_array(),
                MaterialRecord::Pbr { .. } => [1.0, 1.0, 1.0, 1.0],
            };
            gpu_objects.push(ObjectGpuData {
                model: item.world_matrix.to_cols_array_2d(),
                normal_matrix: item.normal_matrix.to_cols_array_2d(),
                base_color: instance_color,
                user_data: [0.0; 4],
                ids: [item.client_id, 0, flags, 0],
            });
            visible_indices.push(idx);

            // Right-handed camera looks down -Z, so larger (less negative) view_z is closer to camera.
            let world_center = item.world_matrix.transform_point3(geo.bounding_sphere.center);
            let view_z = (view * Vec4::new(world_center.x, world_center.y, world_center.z, 1.0)).z;

            let alpha_mode = mat.alpha_mode();
            let entry = DrawEntry {
                slice: geo,
                mat_key: item.mesh.material,
                pipeline_key: PipelineKey {
                    is_pbr: mat.is_pbr(),
                    alpha_mode,
                    cull_mode: mat.cull_mode(),
                    color_format: self.color_format,
                },
                obj_idx: idx,
                view_z,
            };
            if alpha_mode == AlphaMode::Blend {
                transparent_draws.push(entry);
            } else {
                opaque_draws.push(entry);
            }
        }

        // Opaque / Mask: batch by pipeline/material to minimize state changes, then sort
        // front-to-back (higher/less-negative RH view_z first) to maximize hardware Early-Z rejection.
        opaque_draws.sort_unstable_by(|a, b| {
            a.pipeline_key
                .is_pbr
                .cmp(&b.pipeline_key.is_pbr)
                .then(a.mat_key.cmp(&b.mat_key))
                .then_with(|| b.view_z.total_cmp(&a.view_z))
        });

        // Transparent: strictly back-to-front (lower/more-negative RH view_z drawn FIRST) so
        // Painter's algorithm alpha blending composites closer glass/translucent surfaces on top.
        transparent_draws.sort_unstable_by(|a, b| a.view_z.total_cmp(&b.view_z));

        if !gpu_objects.is_empty() {
            if gpu_objects.len() > self.object_storage_capacity {
                // Grow standard-mesh storage buffers geometrically (2x) and rebuild `@group(2)`.
                let mut new_cap = self.object_storage_capacity.max(1);
                while new_cap < gpu_objects.len() {
                    new_cap *= 2;
                }
                let (obj_buf, idx_buf, bg) =
                    Self::create_object_buffers(&self.device, &self.group2_layout, new_cap);
                self.object_storage_buf = obj_buf;
                self.visible_indices_buf = idx_buf;
                self.group2_bind_group = bg;
                self.object_storage_capacity = new_cap;
            }
            self.queue.write_buffer(
                &self.object_storage_buf,
                0,
                bytemuck::cast_slice(&gpu_objects),
            );
            self.queue.write_buffer(
                &self.visible_indices_buf,
                0,
                bytemuck::cast_slice(&visible_indices),
            );
        }

        // Pre-warm `pipeline_cache` before borrowing it immutably inside the render pass.
        for d in opaque_draws.iter().chain(transparent_draws.iter()) {
            let _ = self.get_or_create_pipeline(
                d.pipeline_key.is_pbr,
                d.pipeline_key.alpha_mode,
                d.pipeline_key.cull_mode,
            );
        }

        // Collect active visible InstancedPools matching camera layers
        let mut active_pool_keys: Vec<(InstancedPoolKey, PipelineKey, MaterialKey, bool)> =
            Vec::new();
        for (pk, pool) in &self.instanced_pools {
            if !pool.visible || pool.active_count == 0 || (pool.layers & camera.layers) == 0 {
                continue;
            }
            let (Some(_geo), Some(mat)) = (
                self.geometries.get(pool.geometry),
                self.materials.get(pool.material),
            ) else {
                continue;
            };
            let alpha_mode = mat.alpha_mode();
            let pkey = PipelineKey {
                is_pbr: mat.is_pbr(),
                alpha_mode,
                cull_mode: mat.cull_mode(),
                color_format: self.color_format,
            };
            active_pool_keys.push((pk, pkey, pool.material, alpha_mode == AlphaMode::Blend));
        }
        for &(_, pkey, _, _) in &active_pool_keys {
            let _ = self.get_or_create_pipeline(pkey.is_pbr, pkey.alpha_mode, pkey.cull_mode);
        }

        // Resolve culling frustum (active camera vs frozen debug frustum)
        let active_cull_frustum = if self.freeze_culling {
            let (frozen_planes, frozen_inv_vp) =
                *self.frozen_frustum.get_or_insert((frustum, inv_view_proj));
            self.debug_overlay.update_frustum(&self.queue, frozen_inv_vp);
            frozen_planes
        } else {
            frustum
        };

        let draw_skybox = matches!(self.scene.background, BackgroundMode::Skybox { .. });
        let draw_debug_frustum = self.freeze_culling && self.frozen_frustum.is_some();

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("gpujs.frame_encoder"),
            });

        // Stage 0: GPU Compute Frustum Culling & Transform Assembly for all active InstancedPools
        let mut total_instances = 0u32;
        let mut visible_instances = 0u32;
        for &(pk, _, _, _) in &active_pool_keys {
            if let Some(pool) = self.instanced_pools.get_mut(pk)
                && let Some(geo_slice) = self.geometries.get(pool.geometry)
            {
                self.culling_system.prepare_and_dispatch(
                    &self.queue,
                    &mut encoder,
                    pool,
                    geo_slice,
                    &active_cull_frustum,
                );
                total_instances = total_instances.saturating_add(pool.active_count as u32);
                visible_instances = visible_instances.saturating_add(
                    if pool.gpu_culling {
                        pool.last_visible_count.min(pool.active_count as u32)
                    } else {
                        pool.active_count as u32
                    },
                );
            }
        }

        let mut draw_calls = 0u32;
        let depth_view = self.depth_view.as_ref().unwrap();

        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("gpujs.main_reverse_z_pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: color_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: clear_color[0] as f64,
                            g: clear_color[1] as f64,
                            b: clear_color[2] as f64,
                            a: clear_color[3] as f64,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: depth_view,
                    depth_ops: Some(wgpu::Operations {
                        // Reverse-Z clears to 0.0 (far plane); near plane maps to 1.0 (`GreaterEqual`).
                        load: wgpu::LoadOp::Clear(0.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });

            // Bind `@group(0)` (camera, lights, IBL) once for all passes.
            pass.set_bind_group(0, &self.group0_bind_group, &[]);

            // Draws a sorted slice of standard meshes with a single MegaBuffer vertex/index bind,
            // tracking active pipeline & material keys to avoid redundant state switches.
            let draw_batch = |pass: &mut wgpu::RenderPass<'_>, items: &[DrawEntry]| -> u32 {
                if items.is_empty() {
                    return 0;
                }
                pass.set_bind_group(2, &self.group2_bind_group, &[]);
                pass.set_vertex_buffer(0, self.mega_buffer.vertex_buffer().slice(..));
                pass.set_index_buffer(
                    self.mega_buffer.index_buffer().slice(..),
                    wgpu::IndexFormat::Uint32,
                );

                let mut calls = 0u32;
                let mut active_pipe: Option<PipelineKey> = None;
                let mut active_mat: Option<MaterialKey> = None;
                for item in items {
                    if active_pipe != Some(item.pipeline_key) {
                        pass.set_pipeline(&self.pipeline_cache[&item.pipeline_key]);
                        active_pipe = Some(item.pipeline_key);
                    }
                    if active_mat != Some(item.mat_key) {
                        match &self.materials[item.mat_key] {
                            MaterialRecord::Basic(_) => {
                                pass.set_bind_group(1, &self.group1_empty_bind_group, &[]);
                            }
                            MaterialRecord::Pbr { bind_group, .. } => {
                                pass.set_bind_group(1, bind_group, &[]);
                            }
                        }
                        active_mat = Some(item.mat_key);
                    }
                    // `first_instance = item.obj_idx` indexes into `@group(2)` via `@builtin(instance_index)`.
                    pass.draw_indexed(
                        item.slice.first_index..(item.slice.first_index + item.slice.index_count),
                        item.slice.base_vertex,
                        item.obj_idx..(item.obj_idx + 1),
                    );
                    calls += 1;
                }
                calls
            };

            // Draws active `InstancedPool`s matching `transparent_only` via 1 `draw_indexed_indirect`
            // per pool, consuming `indirect_args_buf` and `@group(2)` populated in Stage 0.
            let draw_pools = |pass: &mut wgpu::RenderPass<'_>, transparent_only: bool| -> u32 {
                let mut calls = 0u32;
                for &(pk, pkey, mat_key, is_trans) in &active_pool_keys {
                    if is_trans != transparent_only {
                        continue;
                    }
                    let Some(pool) = self.instanced_pools.get(pk) else {
                        continue;
                    };
                    pass.set_pipeline(&self.pipeline_cache[&pkey]);
                    match &self.materials[mat_key] {
                        MaterialRecord::Basic(_) => {
                            pass.set_bind_group(1, &self.group1_empty_bind_group, &[]);
                        }
                        MaterialRecord::Pbr { bind_group, .. } => {
                            pass.set_bind_group(1, bind_group, &[]);
                        }
                    }
                    pass.set_bind_group(2, &pool.render_group2_bind_group, &[]);
                    pass.set_vertex_buffer(0, self.mega_buffer.vertex_buffer().slice(..));
                    pass.set_index_buffer(
                        self.mega_buffer.index_buffer().slice(..),
                        wgpu::IndexFormat::Uint32,
                    );
                    pass.draw_indexed_indirect(&pool.indirect_args_buf, 0);
                    calls += 1;
                }
                calls
            };

            // 1. Opaque & Alpha-Mask standard meshes + GPU-Driven InstancedPools
            draw_calls += draw_batch(&mut pass, &opaque_draws);
            draw_calls += draw_pools(&mut pass, false);

            // 2. HDR Skybox (at Reverse-Z depth 0.0, only fills uncovered background)
            if draw_skybox {
                pass.set_pipeline(&self.skybox_pipeline);
                pass.set_bind_group(0, &self.group0_bind_group, &[]);
                pass.draw(0..3, 0..1);
                draw_calls += 1;
            }

            // 3. Back-to-front Alpha-Blend transparent meshes + transparent pools
            draw_calls += draw_batch(&mut pass, &transparent_draws);
            draw_calls += draw_pools(&mut pass, true);

            // 4. Optional Freeze-Frustum wireframe debug overlay
            if draw_debug_frustum {
                self.debug_overlay.draw(&mut pass, &self.group0_bind_group);
                draw_calls += 1;
            }
        }

        self.queue.submit(std::iter::once(encoder.finish()));

        // Initiate non-blocking async readback for active pools
        for &(pk, _, _, _) in &active_pool_keys {
            if let Some(pool) = self.instanced_pools.get_mut(pk) {
                CullingSystem::schedule_readback_map(pool);
            }
        }

        let culled_ratio = if total_instances > 0 {
            1.0 - (visible_instances as f32 / total_instances as f32)
        } else {
            0.0
        };
        self.last_stats = FrameStats {
            total_instances,
            visible_instances,
            culled_ratio: culled_ratio.clamp(0.0, 1.0),
            draw_calls,
        };
        Ok(())
    }
}
