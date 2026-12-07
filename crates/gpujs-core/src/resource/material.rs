use bytemuck::{Pod, Zeroable};
use glam::{Vec3, Vec4};

use crate::resource::texture::TextureManager;
use crate::resource::{BasicMaterialData, CullMode, TextureKey};

/// Alpha blending mode matching glTF 2.0 specification.
#[derive(Debug, Copy, Clone, PartialEq, Eq, Hash, Default)]
pub enum AlphaMode {
    #[default]
    Opaque = 0,
    Mask = 1,
    Blend = 2,
}

impl AlphaMode {
    pub fn from_u32(v: u32) -> Self {
        match v {
            1 => Self::Mask,
            2 => Self::Blend,
            _ => Self::Opaque,
        }
    }
}

/// Metallic-Roughness PBR material descriptor.
#[derive(Debug, Copy, Clone)]
pub struct PbrMaterialDesc {
    pub base_color: Vec4,
    pub metallic: f32,
    pub roughness: f32,
    pub normal_scale: f32,
    pub occlusion_strength: f32,
    pub emissive: Vec3,
    pub alpha_cutoff: f32,
    pub alpha_mode: AlphaMode,
    pub cull_mode: CullMode,
    pub base_color_tex: Option<TextureKey>,
    pub normal_tex: Option<TextureKey>,
    pub metallic_roughness_tex: Option<TextureKey>,
    pub occlusion_tex: Option<TextureKey>,
    pub emissive_tex: Option<TextureKey>,
}

impl Default for PbrMaterialDesc {
    fn default() -> Self {
        Self {
            base_color: Vec4::ONE,
            metallic: 0.0,
            roughness: 0.5,
            normal_scale: 1.0,
            occlusion_strength: 1.0,
            emissive: Vec3::ZERO,
            alpha_cutoff: 0.5,
            alpha_mode: AlphaMode::Opaque,
            cull_mode: CullMode::Back,
            base_color_tex: None,
            normal_tex: None,
            metallic_roughness_tex: None,
            occlusion_tex: None,
            emissive_tex: None,
        }
    }
}

/// `Group 1`, binding 0 — PBR material uniform (64 bytes, compile-time verified 16-byte alignment).
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct PbrMaterialUniformGpu {
    pub base_color: [f32; 4],
    pub emissive_cutoff: [f32; 4],
    pub pbr_params: [f32; 4],
    pub flags: [u32; 4],
}

const _: () = {
    assert!(std::mem::size_of::<PbrMaterialUniformGpu>() == 64);
    assert!(std::mem::offset_of!(PbrMaterialUniformGpu, flags) == 48);
};

impl PbrMaterialDesc {
    pub fn to_uniform(&self) -> PbrMaterialUniformGpu {
        let mut tex_mask = 0u32;
        if self.base_color_tex.is_some() {
            tex_mask |= 1;
        }
        if self.normal_tex.is_some() {
            tex_mask |= 2;
        }
        if self.metallic_roughness_tex.is_some() {
            tex_mask |= 4;
        }
        if self.occlusion_tex.is_some() {
            tex_mask |= 8;
        }
        if self.emissive_tex.is_some() {
            tex_mask |= 16;
        }
        let double_sided = u32::from(self.cull_mode == CullMode::None);
        PbrMaterialUniformGpu {
            base_color: self.base_color.to_array(),
            emissive_cutoff: [
                self.emissive.x,
                self.emissive.y,
                self.emissive.z,
                self.alpha_cutoff,
            ],
            pbr_params: [
                self.metallic.clamp(0.0, 1.0),
                self.roughness.clamp(0.04, 1.0),
                self.normal_scale,
                self.occlusion_strength.clamp(0.0, 1.0),
            ],
            flags: [tex_mask, self.alpha_mode as u32, double_sided, 0],
        }
    }
}

/// GPU-resident material record supporting both Week 1 Basic materials and full Metallic-Roughness PBR.
pub enum MaterialRecord {
    Basic(BasicMaterialData),
    Pbr {
        desc: PbrMaterialDesc,
        uniform_buf: wgpu::Buffer,
        bind_group: wgpu::BindGroup,
    },
}

impl MaterialRecord {
    pub fn new_pbr(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        layout: &wgpu::BindGroupLayout,
        textures: &TextureManager,
        desc: PbrMaterialDesc,
    ) -> Self {
        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("gpujs.pbr_material_uniform"),
            size: std::mem::size_of::<PbrMaterialUniformGpu>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let u = desc.to_uniform();
        queue.write_buffer(&uniform_buf, 0, bytemuck::bytes_of(&u));

        let bind_group = Self::build_bind_group(device, layout, textures, &uniform_buf, &desc);
        Self::Pbr {
            desc,
            uniform_buf,
            bind_group,
        }
    }

    pub fn build_bind_group(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        textures: &TextureManager,
        uniform_buf: &wgpu::Buffer,
        desc: &PbrMaterialDesc,
    ) -> wgpu::BindGroup {
        let resolve = |opt: Option<TextureKey>, fallback: TextureKey| -> &wgpu::TextureView {
            opt.and_then(|k| textures.get(k))
                .or_else(|| textures.get(fallback))
                .map(|r| &r.view)
                .expect("fallback texture must exist")
        };

        let base_view = resolve(desc.base_color_tex, textures.white_srgb);
        let norm_view = resolve(desc.normal_tex, textures.flat_normal);
        let mr_view = resolve(desc.metallic_roughness_tex, textures.white_linear);
        let ao_view = resolve(desc.occlusion_tex, textures.white_linear);
        let em_view = resolve(desc.emissive_tex, textures.white_srgb);

        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("gpujs.pbr_material_bg"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniform_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(base_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(norm_view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(mr_view),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: wgpu::BindingResource::TextureView(ao_view),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::TextureView(em_view),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: wgpu::BindingResource::Sampler(&textures.default_sampler),
                },
            ],
        })
    }

    pub fn alpha_mode(&self) -> AlphaMode {
        match self {
            Self::Basic(_) => AlphaMode::Opaque,
            Self::Pbr { desc, .. } => desc.alpha_mode,
        }
    }

    pub fn cull_mode(&self) -> CullMode {
        match self {
            Self::Basic(b) => b.cull_mode,
            Self::Pbr { desc, .. } => desc.cull_mode,
        }
    }

    pub fn is_pbr(&self) -> bool {
        matches!(self, Self::Pbr { .. })
    }
}
