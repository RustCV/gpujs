pub mod hdr;
pub mod ibl;
pub mod mega_buffer;

use std::collections::HashMap;
use std::num::NonZeroU64;

use bytemuck::{Pod, Zeroable};
use glam::Vec4;
use slotmap::SlotMap;

use crate::command::{ClientIdTable, DecodedCommand, WirePbrMaterial, decode_command_stream};
use crate::error::{GpuJsError, GpuJsResult};
use crate::geometry::{GeometryData, VertexPbr};
use crate::loader::gltf_loader::{GltfImportResult, load_glb_into_engine};
use crate::math::extract_frustum_planes_reverse_z;
use crate::renderer::hdr::decode_radiance_hdr;
use crate::renderer::ibl::{EnvironmentMap, IblGenerator};
use crate::renderer::mega_buffer::{GeometrySlice, MegaBuffer};
use crate::resource::{
    AlphaMode, BasicMaterialData, CameraKey, CullMode, GeometryKey, MaterialKey, MaterialRecord,
    MeshAttachment, PbrMaterialDesc, PbrMaterialUniformGpu, TextureColorSpace, TextureKey,
    TextureManager,
};
use crate::scene::light::{LightRecord, LightUniformBufferGpu};
use crate::scene::{BackgroundMode, Scene};
use crate::shader::ShaderRegistry;

/// `Group 0`, binding 0 — Per-frame camera & frustum uniform (compile-time verified 16-byte WGSL std140 layout).
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct FrameUniformGpu {
    pub view: [[f32; 4]; 4],
    pub proj: [[f32; 4]; 4],
    pub view_proj: [[f32; 4]; 4],
    pub inv_view_proj: [[f32; 4]; 4],
    pub camera_pos: [f32; 4],
    pub viewport_time: [f32; 4],
    pub frustum_planes: [[f32; 4]; 6],
}

const _: () = {
    assert!(std::mem::size_of::<FrameUniformGpu>() == 384);
    assert!(std::mem::offset_of!(FrameUniformGpu, camera_pos) == 256);
    assert!(std::mem::offset_of!(FrameUniformGpu, viewport_time) == 272);
    assert!(std::mem::offset_of!(FrameUniformGpu, frustum_planes) == 288);
};

/// `Group 2`, binding 0 — Per-object storage entry shared across standard & instanced draws (176 bytes, 16-byte aligned).
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct ObjectGpuData {
    pub model: [[f32; 4]; 4],
    pub normal_matrix: [[f32; 4]; 4],
    pub base_color: [f32; 4],
    pub user_data: [f32; 4],
    pub ids: [u32; 4],
}

const _: () = {
    assert!(std::mem::size_of::<ObjectGpuData>() == 176);
    assert!(std::mem::offset_of!(ObjectGpuData, base_color) == 128);
    assert!(std::mem::offset_of!(ObjectGpuData, user_data) == 144);
    assert!(std::mem::offset_of!(ObjectGpuData, ids) == 160);
};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Hash)]
struct PipelineKey {
    is_pbr: bool,
    alpha_mode: AlphaMode,
    cull_mode: CullMode,
    color_format: wgpu::TextureFormat,
}

/// Platform-agnostic core `wgpu` rendering engine driving both Native and WebGPU/WASM targets.
pub struct Engine {
    device: wgpu::Device,
    queue: wgpu::Queue,
    color_format: wgpu::TextureFormat,
    width: u32,
    height: u32,
    depth_view: Option<wgpu::TextureView>,

    pub scene: Scene,
    pub id_table: ClientIdTable,
    pub shaders: ShaderRegistry,
    pub textures: TextureManager,
    ibl_generator: IblGenerator,
    environment: EnvironmentMap,

    mega_buffer: MegaBuffer,
    geometries: SlotMap<GeometryKey, GeometrySlice>,
    materials: SlotMap<MaterialKey, MaterialRecord>,

    basic_shader_module: wgpu::ShaderModule,
    pbr_shader_module: wgpu::ShaderModule,
    skybox_pipeline: wgpu::RenderPipeline,

    group0_layout: wgpu::BindGroupLayout,
    group1_pbr_layout: wgpu::BindGroupLayout,
    group2_layout: wgpu::BindGroupLayout,
    basic_pipeline_layout: wgpu::PipelineLayout,
    pbr_pipeline_layout: wgpu::PipelineLayout,
    pipeline_cache: HashMap<PipelineKey, wgpu::RenderPipeline>,

    frame_uniform_buf: wgpu::Buffer,
    light_storage_buf: wgpu::Buffer,
    group0_bind_group: wgpu::BindGroup,
    group1_empty_bind_group: wgpu::BindGroup,

    object_storage_buf: wgpu::Buffer,
    object_storage_capacity: usize,
    visible_indices_buf: wgpu::Buffer,
    group2_bind_group: wgpu::BindGroup,
}

impl Engine {
    pub const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
    const INITIAL_OBJECT_CAPACITY: usize = 256;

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

    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    pub fn queue(&self) -> &wgpu::Queue {
        &self.queue
    }

    pub fn color_format(&self) -> wgpu::TextureFormat {
        self.color_format
    }

    pub fn group0_layout(&self) -> &wgpu::BindGroupLayout {
        &self.group0_layout
    }

    pub fn group1_pbr_layout(&self) -> &wgpu::BindGroupLayout {
        &self.group1_pbr_layout
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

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

    pub fn create_geometry(&mut self, data: &GeometryData) -> GeometryKey {
        let slice = self.mega_buffer.upload(&self.device, &self.queue, data);
        self.geometries.insert(slice)
    }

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

    pub fn create_basic_material(&mut self, mat: BasicMaterialData) -> MaterialKey {
        self.materials.insert(MaterialRecord::Basic(mat))
    }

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
            }
        }
        Ok(())
    }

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

    pub fn cached_pipeline_count(&self) -> usize {
        self.pipeline_cache.len()
    }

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

        // Opaque / Mask: batch by pipeline/material then front-to-back (higher view_z is closer in RH)
        opaque_draws.sort_unstable_by(|a, b| {
            a.pipeline_key
                .is_pbr
                .cmp(&b.pipeline_key.is_pbr)
                .then(a.mat_key.cmp(&b.mat_key))
                .then_with(|| b.view_z.total_cmp(&a.view_z))
        });

        // Transparent: strictly back-to-front (lower/more negative view_z drawn FIRST)
        transparent_draws.sort_unstable_by(|a, b| a.view_z.total_cmp(&b.view_z));

        if !gpu_objects.is_empty() {
            if gpu_objects.len() > self.object_storage_capacity {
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

        for d in opaque_draws.iter().chain(transparent_draws.iter()) {
            let _ = self.get_or_create_pipeline(
                d.pipeline_key.is_pbr,
                d.pipeline_key.alpha_mode,
                d.pipeline_key.cull_mode,
            );
        }

        let draw_skybox = matches!(self.scene.background, BackgroundMode::Skybox { .. });
        let depth_view = self.depth_view.as_ref().unwrap();
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("gpujs.frame_encoder"),
            });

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
                        load: wgpu::LoadOp::Clear(0.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });

            pass.set_bind_group(0, &self.group0_bind_group, &[]);

            let draw_batch = |pass: &mut wgpu::RenderPass<'_>, items: &[DrawEntry]| {
                if items.is_empty() {
                    return;
                }
                pass.set_bind_group(2, &self.group2_bind_group, &[]);
                pass.set_vertex_buffer(0, self.mega_buffer.vertex_buffer().slice(..));
                pass.set_index_buffer(
                    self.mega_buffer.index_buffer().slice(..),
                    wgpu::IndexFormat::Uint32,
                );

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
                    pass.draw_indexed(
                        item.slice.first_index..(item.slice.first_index + item.slice.index_count),
                        item.slice.base_vertex,
                        item.obj_idx..(item.obj_idx + 1),
                    );
                }
            };

            // 1. Opaque & Alpha-Mask geometry
            draw_batch(&mut pass, &opaque_draws);

            // 2. HDR Skybox (at Reverse-Z depth 0.0, only fills uncovered background)
            if draw_skybox {
                pass.set_pipeline(&self.skybox_pipeline);
                pass.set_bind_group(0, &self.group0_bind_group, &[]);
                pass.draw(0..3, 0..1);
            }

            // 3. Back-to-front Alpha-Blend transparent geometry
            draw_batch(&mut pass, &transparent_draws);
        }

        self.queue.submit(std::iter::once(encoder.finish()));
        Ok(())
    }
}
