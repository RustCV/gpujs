use glam::Vec4;
use slotmap::new_key_type;

new_key_type! {
    pub struct NodeKey;
    pub struct CameraKey;
    pub struct GeometryKey;
    pub struct MaterialKey;
    pub struct TextureKey;
}

/// Face culling mode matching WebGPU conventions.
#[derive(Debug, Copy, Clone, PartialEq, Eq, Hash, Default)]
pub enum CullMode {
    #[default]
    Back,
    Front,
    None,
}

impl CullMode {
    pub fn from_u32(val: u32) -> Self {
        match val {
            1 => Self::Front,
            2 => Self::None,
            _ => Self::Back,
        }
    }

    pub fn to_wgpu(self) -> Option<wgpu::Face> {
        match self {
            Self::Back => Some(wgpu::Face::Back),
            Self::Front => Some(wgpu::Face::Front),
            Self::None => None,
        }
    }
}

/// Week 1 baseline material record (extended with full PBR textures in spec 002).
#[derive(Debug, Copy, Clone)]
pub struct BasicMaterialData {
    pub base_color: Vec4,
    pub cull_mode: CullMode,
}

impl Default for BasicMaterialData {
    fn default() -> Self {
        Self {
            base_color: Vec4::ONE,
            cull_mode: CullMode::Back,
        }
    }
}

/// Mesh attachment binding a geometry and material to a scene node.
#[derive(Debug, Copy, Clone)]
pub struct MeshAttachment {
    pub geometry: GeometryKey,
    pub material: MaterialKey,
    pub cast_shadow: bool,
    pub receive_shadow: bool,
}
