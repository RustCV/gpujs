use bytemuck::{Pod, Zeroable};

use crate::renderer::hdr::{HdrImageF16, generate_procedural_studio_hdr};

#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable)]
struct PrefilterParamsGpu {
    roughness: f32,
    sample_count: u32,
    _pad0: u32,
    _pad1: u32,
}

/// GPU-resident Image-Based Lighting textures generated via Compute Shaders.
pub struct EnvironmentMap {
    pub skybox_cube: wgpu::Texture,
    pub irradiance_cube: wgpu::Texture,
    pub irradiance_view: wgpu::TextureView,
    pub prefilter_cube: wgpu::Texture,
    pub prefilter_view: wgpu::TextureView,
    pub prefilter_mip_levels: u32,
}

/// Pure GPU Compute pipeline set converting equirectangular HDR into Cubemap, Diffuse Irradiance,
/// GGX Prefiltered Specular Mipmap Cubemap, and Split-Sum BRDF LUT.
pub struct IblGenerator {
    equirect_bgl: wgpu::BindGroupLayout,
    equirect_pipeline: wgpu::ComputePipeline,
    irradiance_bgl: wgpu::BindGroupLayout,
    irradiance_pipeline: wgpu::ComputePipeline,
    prefilter_bgl: wgpu::BindGroupLayout,
    prefilter_pipeline: wgpu::ComputePipeline,
    linear_sampler: wgpu::Sampler,

    pub brdf_lut_texture: wgpu::Texture,
    pub brdf_lut_view: wgpu::TextureView,
    pub ibl_sampler: wgpu::Sampler,
}

impl IblGenerator {
    pub const PREFILTER_MIPS: u32 = 5;
    const ENV_CUBE_SIZE: u32 = 256;
    const IRRADIANCE_SIZE: u32 = 32;
    const PREFILTER_SIZE: u32 = 128;
    const BRDF_LUT_SIZE: u32 = 256;

    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let linear_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("gpujs.ibl_gen_sampler"),
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            ..Default::default()
        });

        let ibl_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("gpujs.ibl_sample_sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            ..Default::default()
        });

        // 1. Equirect -> Cube
        let equirect_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.ibl_equirect_bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: wgpu::TextureFormat::Rgba16Float,
                        view_dimension: wgpu::TextureViewDimension::D2Array,
                    },
                    count: None,
                },
            ],
        });
        let equirect_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.ibl_equirect_wgsl"),
            source: wgpu::ShaderSource::Wgsl(
                include_str!("../shaders/compute/ibl_equirect_to_cube.wgsl").into(),
            ),
        });
        let equirect_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.ibl_equirect_pl"),
            bind_group_layouts: &[Some(&equirect_bgl)],
            immediate_size: 0,
        });
        let equirect_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("gpujs.ibl_equirect_pipeline"),
            layout: Some(&equirect_pl),
            module: &equirect_shader,
            entry_point: Some("cs_equirect_to_cube"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        // 2. Irradiance
        let irradiance_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.ibl_irradiance_bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: wgpu::TextureFormat::Rgba16Float,
                        view_dimension: wgpu::TextureViewDimension::D2Array,
                    },
                    count: None,
                },
            ],
        });
        let irradiance_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.ibl_irradiance_wgsl"),
            source: wgpu::ShaderSource::Wgsl(
                include_str!("../shaders/compute/ibl_irradiance.wgsl").into(),
            ),
        });
        let irradiance_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.ibl_irradiance_pl"),
            bind_group_layouts: &[Some(&irradiance_bgl)],
            immediate_size: 0,
        });
        let irradiance_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("gpujs.ibl_irradiance_pipeline"),
            layout: Some(&irradiance_pl),
            module: &irradiance_shader,
            entry_point: Some("cs_irradiance"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        // 3. Prefilter
        let prefilter_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.ibl_prefilter_bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: wgpu::TextureFormat::Rgba16Float,
                        view_dimension: wgpu::TextureViewDimension::D2Array,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: std::num::NonZeroU64::new(
                            std::mem::size_of::<PrefilterParamsGpu>() as u64,
                        ),
                    },
                    count: None,
                },
            ],
        });
        let prefilter_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.ibl_prefilter_wgsl"),
            source: wgpu::ShaderSource::Wgsl(
                include_str!("../shaders/compute/ibl_prefilter.wgsl").into(),
            ),
        });
        let prefilter_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.ibl_prefilter_pl"),
            bind_group_layouts: &[Some(&prefilter_bgl)],
            immediate_size: 0,
        });
        let prefilter_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("gpujs.ibl_prefilter_pipeline"),
            layout: Some(&prefilter_pl),
            module: &prefilter_shader,
            entry_point: Some("cs_prefilter"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });

        // 4. Generate 256x256 BRDF Integration LUT once per device
        let (brdf_lut_texture, brdf_lut_view) = Self::generate_brdf_lut(device, queue);

        Self {
            equirect_bgl,
            equirect_pipeline,
            irradiance_bgl,
            irradiance_pipeline,
            prefilter_bgl,
            prefilter_pipeline,
            linear_sampler,
            brdf_lut_texture,
            brdf_lut_view,
            ibl_sampler,
        }
    }

    fn generate_brdf_lut(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) -> (wgpu::Texture, wgpu::TextureView) {
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.ibl_brdf_lut"),
            size: wgpu::Extent3d {
                width: Self::BRDF_LUT_SIZE,
                height: Self::BRDF_LUT_SIZE,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: None,
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::STORAGE_BINDING,
            view_formats: &[],
        });

        let storage_view = tex.create_view(&wgpu::TextureViewDescriptor::default());
        let bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.ibl_brdf_bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::StorageTexture {
                    access: wgpu::StorageTextureAccess::WriteOnly,
                    format: wgpu::TextureFormat::Rgba16Float,
                    view_dimension: wgpu::TextureViewDimension::D2,
                },
                count: None,
            }],
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.ibl_brdf_lut_wgsl"),
            source: wgpu::ShaderSource::Wgsl(
                include_str!("../shaders/compute/ibl_brdf_lut.wgsl").into(),
            ),
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.ibl_brdf_pl"),
            bind_group_layouts: &[Some(&bgl)],
            immediate_size: 0,
        });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("gpujs.ibl_brdf_pipeline"),
            layout: Some(&pl),
            module: &shader,
            entry_point: Some("cs_brdf_lut"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });
        let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.ibl_brdf_bg"),
            layout: &bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(&storage_view),
            }],
        });

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("gpujs.ibl_brdf_encoder"),
        });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("gpujs.ibl_brdf_pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &bg, &[]);
            pass.dispatch_workgroups(
                Self::BRDF_LUT_SIZE.div_ceil(8),
                Self::BRDF_LUT_SIZE.div_ceil(8),
                1,
            );
        }
        queue.submit(std::iter::once(encoder.finish()));

        let sample_view = tex.create_view(&wgpu::TextureViewDescriptor::default());
        (tex, sample_view)
    }

    /// Generates a default procedural studio HDR IBL environment.
    pub fn generate_default_studio(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) -> EnvironmentMap {
        let studio = generate_procedural_studio_hdr(512, 256);
        self.generate_from_hdr(device, queue, &studio)
    }

    /// Runs the full 3-stage Compute Shader pipeline (Equirect -> Cube -> Irradiance + Prefilter Mips).
    pub fn generate_from_hdr(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        hdr: &HdrImageF16,
    ) -> EnvironmentMap {
        let equirect_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.ibl_equirect_src"),
            size: wgpu::Extent3d {
                width: hdr.width,
                height: hdr.height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: None,
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &equirect_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytemuck::cast_slice(&hdr.rgba_f16),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(hdr.width * 8), // 4 * 2 bytes (Rgba16Float)
                rows_per_image: Some(hdr.height),
            },
            wgpu::Extent3d {
                width: hdr.width,
                height: hdr.height,
                depth_or_array_layers: 1,
            },
        );
        let equirect_view = equirect_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let skybox_cube = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.ibl_skybox_cube"),
            size: wgpu::Extent3d {
                width: Self::ENV_CUBE_SIZE,
                height: Self::ENV_CUBE_SIZE,
                depth_or_array_layers: 6,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: Some(wgpu::TextureViewDimension::Cube),
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::STORAGE_BINDING,
            view_formats: &[],
        });

        let irradiance_cube = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.ibl_irradiance_cube"),
            size: wgpu::Extent3d {
                width: Self::IRRADIANCE_SIZE,
                height: Self::IRRADIANCE_SIZE,
                depth_or_array_layers: 6,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: Some(wgpu::TextureViewDimension::Cube),
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::STORAGE_BINDING,
            view_formats: &[],
        });

        let prefilter_cube = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("gpujs.ibl_prefilter_cube"),
            size: wgpu::Extent3d {
                width: Self::PREFILTER_SIZE,
                height: Self::PREFILTER_SIZE,
                depth_or_array_layers: 6,
            },
            mip_level_count: Self::PREFILTER_MIPS,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            texture_binding_view_dimension: Some(wgpu::TextureViewDimension::Cube),
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::STORAGE_BINDING,
            view_formats: &[],
        });

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("gpujs.ibl_generate_encoder"),
        });

        // Stage 1: Equirectangular -> Environment Cubemap
        let skybox_storage_view = skybox_cube.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            base_mip_level: 0,
            mip_level_count: Some(1),
            base_array_layer: 0,
            array_layer_count: Some(6),
            ..Default::default()
        });
        let eq_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.ibl_equirect_bg"),
            layout: &self.equirect_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&equirect_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.linear_sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&skybox_storage_view),
                },
            ],
        });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("gpujs.ibl_equirect_pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.equirect_pipeline);
            pass.set_bind_group(0, &eq_bg, &[]);
            pass.dispatch_workgroups(
                Self::ENV_CUBE_SIZE.div_ceil(8),
                Self::ENV_CUBE_SIZE.div_ceil(8),
                6,
            );
        }

        let skybox_cube_view = skybox_cube.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::Cube),
            ..Default::default()
        });

        // Stage 2: Diffuse Irradiance Cubemap
        let irr_storage_view = irradiance_cube.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            base_mip_level: 0,
            mip_level_count: Some(1),
            base_array_layer: 0,
            array_layer_count: Some(6),
            ..Default::default()
        });
        let irr_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.ibl_irradiance_bg"),
            layout: &self.irradiance_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&skybox_cube_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.ibl_sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&irr_storage_view),
                },
            ],
        });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("gpujs.ibl_irradiance_pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.irradiance_pipeline);
            pass.set_bind_group(0, &irr_bg, &[]);
            pass.dispatch_workgroups(
                Self::IRRADIANCE_SIZE.div_ceil(8),
                Self::IRRADIANCE_SIZE.div_ceil(8),
                6,
            );
        }

        // Stage 3: Prefiltered Specular Mipmap Cubemap (5 roughness levels)
        for mip in 0..Self::PREFILTER_MIPS {
            let mip_size = (Self::PREFILTER_SIZE >> mip).max(1);
            let roughness = (mip as f32) / ((Self::PREFILTER_MIPS - 1) as f32);
            let params = PrefilterParamsGpu {
                roughness,
                sample_count: if mip == 0 { 32 } else { 128 },
                _pad0: 0,
                _pad1: 0,
            };
            let params_buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("gpujs.ibl_prefilter_params"),
                size: std::mem::size_of::<PrefilterParamsGpu>() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            queue.write_buffer(&params_buf, 0, bytemuck::bytes_of(&params));

            let mip_storage_view = prefilter_cube.create_view(&wgpu::TextureViewDescriptor {
                dimension: Some(wgpu::TextureViewDimension::D2Array),
                base_mip_level: mip,
                mip_level_count: Some(1),
                base_array_layer: 0,
                array_layer_count: Some(6),
                ..Default::default()
            });
            let pf_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("gpujs.ibl_prefilter_bg"),
                layout: &self.prefilter_bgl,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(&skybox_cube_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::Sampler(&self.ibl_sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(&mip_storage_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: params_buf.as_entire_binding(),
                    },
                ],
            });

            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("gpujs.ibl_prefilter_pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.prefilter_pipeline);
            pass.set_bind_group(0, &pf_bg, &[]);
            pass.dispatch_workgroups(mip_size.div_ceil(8), mip_size.div_ceil(8), 6);
        }

        queue.submit(std::iter::once(encoder.finish()));

        let irradiance_view = irradiance_cube.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::Cube),
            ..Default::default()
        });
        let prefilter_view = prefilter_cube.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::Cube),
            ..Default::default()
        });

        EnvironmentMap {
            skybox_cube,
            irradiance_cube,
            irradiance_view,
            prefilter_cube,
            prefilter_view,
            prefilter_mip_levels: Self::PREFILTER_MIPS,
        }
    }
}
