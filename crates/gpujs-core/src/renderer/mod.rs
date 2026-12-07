pub mod mega_buffer;

use std::collections::HashMap;
use std::num::NonZeroU64;

use bytemuck::{Pod, Zeroable};
use slotmap::SlotMap;

use crate::command::{ClientIdTable, DecodedCommand, decode_command_stream};
use crate::error::{GpuJsError, GpuJsResult};
use crate::geometry::{GeometryData, VertexPbr};
use crate::math::extract_frustum_planes_reverse_z;
use crate::renderer::mega_buffer::{GeometrySlice, MegaBuffer};
use crate::resource::{
    BasicMaterialData, CameraKey, CullMode, GeometryKey, MaterialKey, MeshAttachment,
};
use crate::scene::Scene;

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
    mega_buffer: MegaBuffer,
    geometries: SlotMap<GeometryKey, GeometrySlice>,
    materials: SlotMap<MaterialKey, BasicMaterialData>,

    shader_module: wgpu::ShaderModule,
    group0_layout: wgpu::BindGroupLayout,
    group1_layout: wgpu::BindGroupLayout,
    group2_layout: wgpu::BindGroupLayout,
    pipeline_layout: wgpu::PipelineLayout,
    pipeline_cache: HashMap<PipelineKey, wgpu::RenderPipeline>,

    frame_uniform_buf: wgpu::Buffer,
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
        let shader_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("gpujs.basic_wgsl"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/basic.wgsl").into()),
        });

        let group0_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.group0_frame_layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: NonZeroU64::new(std::mem::size_of::<FrameUniformGpu>() as u64),
                },
                count: None,
            }],
        });

        // Group 1 reserved for Per-Material bindings (populated with PBR textures in spec 002)
        let group1_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("gpujs.group1_material_placeholder_layout"),
            entries: &[],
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
                        min_binding_size: NonZeroU64::new(std::mem::size_of::<ObjectGpuData>() as u64),
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: Some(std::num::NonZeroU64::new(4).unwrap()),
                    },
                    count: None,
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("gpujs.basic_pipeline_layout"),
            bind_group_layouts: &[
                Some(&group0_layout),
                Some(&group1_layout),
                Some(&group2_layout),
            ],
            immediate_size: 0,
        });

        let frame_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.frame_uniform_buf"),
            size: std::mem::size_of::<FrameUniformGpu>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let group0_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.group0_frame_bg"),
            layout: &group0_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: frame_uniform_buf.as_entire_binding(),
            }],
        });

        let group1_empty_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.group1_empty_bg"),
            layout: &group1_layout,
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
            mega_buffer,
            geometries: SlotMap::with_key(),
            materials: SlotMap::with_key(),
            shader_module,
            group0_layout,
            group1_layout,
            group2_layout,
            pipeline_layout,
            pipeline_cache: HashMap::new(),
            frame_uniform_buf,
            group0_bind_group,
            group1_empty_bind_group,
            object_storage_buf,
            object_storage_capacity: Self::INITIAL_OBJECT_CAPACITY,
            visible_indices_buf,
            group2_bind_group,
        }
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

    pub fn group1_layout(&self) -> &wgpu::BindGroupLayout {
        &self.group1_layout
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

    /// Resizes depth attachments cleanly. Zero dimensions are stored safely without creating
    /// invalid 0x0 GPU textures.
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

    pub fn create_basic_material(&mut self, mat: BasicMaterialData) -> MaterialKey {
        self.materials.insert(mat)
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
                DecodedCommand::SetBackgroundColor { color } => {
                    self.scene.background_color = color;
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
                DecodedCommand::CreateBasicMaterial { mat_id, material } => {
                    let key = self.create_basic_material(material);
                    self.id_table.materials.insert(mat_id, key);
                }
                DecodedCommand::DestroyMaterial { mat_id } => {
                    if let Some(key) = self.id_table.materials.remove(&mat_id) {
                        self.materials.remove(key);
                    }
                }
            }
        }
        Ok(())
    }

    fn get_or_create_pipeline(&mut self, cull_mode: CullMode) -> &wgpu::RenderPipeline {
        let key = PipelineKey {
            cull_mode,
            color_format: self.color_format,
        };
        if !self.pipeline_cache.contains_key(&key) {
            let pipeline = self
                .device
                .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("gpujs.basic_pipeline"),
                    layout: Some(&self.pipeline_layout),
                    vertex: wgpu::VertexState {
                        module: &self.shader_module,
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
                        depth_write_enabled: Some(true),
                        // Reverse-Z: near=1.0, far=0.0 -> closer fragments have GREATER depth!
                        depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                        stencil: wgpu::StencilState::default(),
                        bias: wgpu::DepthBiasState::default(),
                    }),
                    multisample: wgpu::MultisampleState::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &self.shader_module,
                        entry_point: Some("fs_main"),
                        compilation_options: wgpu::PipelineCompilationOptions::default(),
                        targets: &[Some(wgpu::ColorTargetState {
                            format: self.color_format,
                            blend: Some(wgpu::BlendState::REPLACE),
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

    /// Renders the scene from a client-ID camera into `color_view`.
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

    /// Renders the scene from `camera_key` into `color_view` using Reverse-Z depth testing.
    pub fn render_to_view(
        &mut self,
        color_view: &wgpu::TextureView,
        camera_key: CameraKey,
        time_sec: f32,
    ) -> GpuJsResult<()> {
        // Zero-size viewport guard (spec 001 Edge Case)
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

        let visible_meshes = self.scene.visible_meshes_for_camera(camera_key);

        let mut draw_items: Vec<(GeometrySlice, CullMode, u32)> =
            Vec::with_capacity(visible_meshes.len());
        let mut gpu_objects: Vec<ObjectGpuData> = Vec::with_capacity(visible_meshes.len());
        let mut visible_indices: Vec<u32> = Vec::with_capacity(visible_meshes.len());

        for item in &visible_meshes {
            let (Some(&geo), Some(&mat)) = (
                self.geometries.get(item.mesh.geometry),
                self.materials.get(item.mesh.material),
            ) else {
                continue;
            };
            let idx = gpu_objects.len() as u32;
            let flags = (u32::from(item.mesh.cast_shadow)) | (u32::from(item.mesh.receive_shadow) << 1);
            gpu_objects.push(ObjectGpuData {
                model: item.world_matrix.to_cols_array_2d(),
                normal_matrix: item.normal_matrix.to_cols_array_2d(),
                base_color: mat.base_color.to_array(),
                user_data: [0.0; 4],
                ids: [item.client_id, 0, flags, 0],
            });
            visible_indices.push(idx);
            draw_items.push((geo, mat.cull_mode, idx));
        }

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

        // Pre-warm pipelines before borrowing self immutably inside render pass
        for &(_, cull_mode, _) in &draw_items {
            let _ = self.get_or_create_pipeline(cull_mode);
        }

        let bg = self.scene.background_color;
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
                            r: bg[0] as f64,
                            g: bg[1] as f64,
                            b: bg[2] as f64,
                            a: bg[3] as f64,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: depth_view,
                    depth_ops: Some(wgpu::Operations {
                        // Reverse-Z clears depth to 0.0 (far plane)
                        load: wgpu::LoadOp::Clear(0.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });

            if !draw_items.is_empty() {
                pass.set_bind_group(0, &self.group0_bind_group, &[]);
                pass.set_bind_group(1, &self.group1_empty_bind_group, &[]);
                pass.set_bind_group(2, &self.group2_bind_group, &[]);
                pass.set_vertex_buffer(0, self.mega_buffer.vertex_buffer().slice(..));
                pass.set_index_buffer(
                    self.mega_buffer.index_buffer().slice(..),
                    wgpu::IndexFormat::Uint32,
                );

                let mut active_cull: Option<CullMode> = None;
                for &(slice, cull_mode, obj_idx) in &draw_items {
                    if active_cull != Some(cull_mode) {
                        let key = PipelineKey {
                            cull_mode,
                            color_format: self.color_format,
                        };
                        pass.set_pipeline(&self.pipeline_cache[&key]);
                        active_cull = Some(cull_mode);
                    }
                    pass.draw_indexed(
                        slice.first_index..(slice.first_index + slice.index_count),
                        slice.base_vertex,
                        obj_idx..(obj_idx + 1),
                    );
                }
            }
        }

        self.queue.submit(std::iter::once(encoder.finish()));
        Ok(())
    }
}
