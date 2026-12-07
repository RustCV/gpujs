use crate::geometry::{GeometryData, VertexPbr};
use crate::math::{Aabb, BoundingSphere};

/// Allocation slice inside the unified `MegaBuffer`, directly compatible with `DrawIndexedIndirectArgs`.
#[derive(Debug, Copy, Clone)]
pub struct GeometrySlice {
    pub base_vertex: i32,
    pub vertex_count: u32,
    pub first_index: u32,
    pub index_count: u32,
    pub aabb: Aabb,
    pub bounding_sphere: BoundingSphere,
}

/// Unified GPU vertex and index pool backing all standard meshes and GPU-driven instanced pools.
pub struct MegaBuffer {
    vertex_buffer: wgpu::Buffer,
    index_buffer: wgpu::Buffer,
    vertex_capacity: u32,
    index_capacity: u32,
    vertex_cursor: u32,
    index_cursor: u32,
}

impl MegaBuffer {
    const INITIAL_VERTICES: u32 = 16_384;
    const INITIAL_INDICES: u32 = 65_536;

    pub fn new(device: &wgpu::Device) -> Self {
        let vertex_buffer = Self::alloc_vertex_buffer(device, Self::INITIAL_VERTICES);
        let index_buffer = Self::alloc_index_buffer(device, Self::INITIAL_INDICES);
        Self {
            vertex_buffer,
            index_buffer,
            vertex_capacity: Self::INITIAL_VERTICES,
            index_capacity: Self::INITIAL_INDICES,
            vertex_cursor: 0,
            index_cursor: 0,
        }
    }

    fn alloc_vertex_buffer(device: &wgpu::Device, capacity: u32) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.mega_vertex_buffer"),
            size: (capacity as u64) * (std::mem::size_of::<VertexPbr>() as u64),
            usage: wgpu::BufferUsages::VERTEX
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        })
    }

    fn alloc_index_buffer(device: &wgpu::Device, capacity: u32) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.mega_index_buffer"),
            size: (capacity as u64) * (std::mem::size_of::<u32>() as u64),
            usage: wgpu::BufferUsages::INDEX
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        })
    }

    fn ensure_capacity(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        extra_verts: u32,
        extra_indices: u32,
    ) {
        let needed_verts = self.vertex_cursor.saturating_add(extra_verts);
        let needed_indices = self.index_cursor.saturating_add(extra_indices);

        let grow_verts = needed_verts > self.vertex_capacity;
        let grow_indices = needed_indices > self.index_capacity;
        if !grow_verts && !grow_indices {
            return;
        }

        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("gpujs.mega_buffer_grow"),
        });

        if grow_verts {
            let mut new_cap = self.vertex_capacity.max(1);
            while new_cap < needed_verts {
                new_cap = new_cap.saturating_mul(2);
            }
            let new_buf = Self::alloc_vertex_buffer(device, new_cap);
            let copy_bytes =
                (self.vertex_cursor as u64) * (std::mem::size_of::<VertexPbr>() as u64);
            if copy_bytes > 0 {
                encoder.copy_buffer_to_buffer(&self.vertex_buffer, 0, &new_buf, 0, copy_bytes);
            }
            self.vertex_buffer = new_buf;
            self.vertex_capacity = new_cap;
        }

        if grow_indices {
            let mut new_cap = self.index_capacity.max(1);
            while new_cap < needed_indices {
                new_cap = new_cap.saturating_mul(2);
            }
            let new_buf = Self::alloc_index_buffer(device, new_cap);
            let copy_bytes = (self.index_cursor as u64) * (std::mem::size_of::<u32>() as u64);
            if copy_bytes > 0 {
                encoder.copy_buffer_to_buffer(&self.index_buffer, 0, &new_buf, 0, copy_bytes);
            }
            self.index_buffer = new_buf;
            self.index_capacity = new_cap;
        }

        queue.submit(std::iter::once(encoder.finish()));
    }

    /// Appends geometry into the unified GPU vertex/index pools and returns its draw slice.
    pub fn upload(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        data: &GeometryData,
    ) -> GeometrySlice {
        let vert_count = data.vertices.len() as u32;
        let idx_count = data.indices.len() as u32;
        self.ensure_capacity(device, queue, vert_count, idx_count);

        let base_vertex = self.vertex_cursor as i32;
        let first_index = self.index_cursor;

        let vert_offset_bytes =
            (self.vertex_cursor as u64) * (std::mem::size_of::<VertexPbr>() as u64);
        let idx_offset_bytes = (self.index_cursor as u64) * (std::mem::size_of::<u32>() as u64);

        queue.write_buffer(
            &self.vertex_buffer,
            vert_offset_bytes,
            bytemuck::cast_slice(&data.vertices),
        );
        queue.write_buffer(
            &self.index_buffer,
            idx_offset_bytes,
            bytemuck::cast_slice(&data.indices),
        );

        self.vertex_cursor += vert_count;
        self.index_cursor += idx_count;

        GeometrySlice {
            base_vertex,
            vertex_count: vert_count,
            first_index,
            index_count: idx_count,
            aabb: data.aabb,
            bounding_sphere: data.bounding_sphere,
        }
    }

    #[inline]
    pub fn vertex_buffer(&self) -> &wgpu::Buffer {
        &self.vertex_buffer
    }

    #[inline]
    pub fn index_buffer(&self) -> &wgpu::Buffer {
        &self.index_buffer
    }
}
