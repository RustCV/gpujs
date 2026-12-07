use std::collections::HashMap;

use glam::{Quat, Vec3, Vec4};

use crate::error::{GpuJsError, GpuJsResult};
use crate::geometry::{GeometryData, VertexPbr};
use crate::resource::{
    AlphaMode, BasicMaterialData, CameraKey, CullMode, GeometryKey, MaterialKey, NodeKey,
    TextureKey,
};
use crate::scene::light::{LightKey, LightKind};
use crate::scene::{BackgroundMode, CameraKind, CameraRecord, Transform};

/// Binary Command Buffer opcodes allocated across specs 001–002 (4-byte aligned little-endian).
pub mod opcode {
    pub const CREATE_NODE: u32 = 0x01;
    pub const DESTROY_NODE: u32 = 0x02;
    pub const SET_PARENT: u32 = 0x03;
    pub const SET_TRANSFORM_TRS: u32 = 0x04;
    pub const SET_VISIBLE: u32 = 0x05;
    pub const SET_LAYERS: u32 = 0x06;
    pub const SET_BACKGROUND_COLOR: u32 = 0x07;
    pub const SET_BACKGROUND_MODE: u32 = 0x08;

    pub const CREATE_CAMERA: u32 = 0x10;
    pub const UPDATE_CAMERA: u32 = 0x11;
    pub const DESTROY_CAMERA: u32 = 0x12;

    pub const CREATE_GEOMETRY: u32 = 0x20;
    pub const DESTROY_GEOMETRY: u32 = 0x21;
    pub const ATTACH_MESH: u32 = 0x22;
    pub const DETACH_MESH: u32 = 0x23;

    pub const DESTROY_TEXTURE: u32 = 0x31;
    pub const CREATE_BASIC_MATERIAL: u32 = 0x32;
    pub const CREATE_PBR_MATERIAL: u32 = 0x33;
    pub const UPDATE_PBR_MATERIAL: u32 = 0x34;
    pub const DESTROY_MATERIAL: u32 = 0x36;

    pub const CREATE_LIGHT: u32 = 0x40;
    pub const UPDATE_LIGHT: u32 = 0x41;
    pub const DESTROY_LIGHT: u32 = 0x42;
    pub const SET_ENV_PARAMS: u32 = 0x43;
}

pub const NO_TEXTURE_ID: u32 = u32::MAX;

/// Maps client-assigned monotonic `u32` IDs to internal generational `SlotMap` keys.
#[derive(Debug, Default)]
pub struct ClientIdTable {
    pub nodes: HashMap<u32, NodeKey>,
    pub cameras: HashMap<u32, CameraKey>,
    pub geometries: HashMap<u32, GeometryKey>,
    pub materials: HashMap<u32, MaterialKey>,
    pub textures: HashMap<u32, TextureKey>,
    pub lights: HashMap<u32, LightKey>,
}

/// Wire payload for PBR material creation / updates using client texture IDs.
#[derive(Debug, Copy, Clone)]
pub struct WirePbrMaterial {
    pub base_color: Vec4,
    pub metallic: f32,
    pub roughness: f32,
    pub normal_scale: f32,
    pub occlusion_strength: f32,
    pub emissive: Vec3,
    pub alpha_cutoff: f32,
    pub alpha_mode: AlphaMode,
    pub cull_mode: CullMode,
    pub base_color_tex_id: Option<u32>,
    pub normal_tex_id: Option<u32>,
    pub metallic_roughness_tex_id: Option<u32>,
    pub occlusion_tex_id: Option<u32>,
    pub emissive_tex_id: Option<u32>,
}

/// Decoded command enum emitted from a binary command stream.
#[derive(Debug)]
pub enum DecodedCommand {
    CreateNode {
        client_id: u32,
        layers: u32,
        visible: bool,
    },
    DestroyNode {
        client_id: u32,
    },
    SetParent {
        child_id: u32,
        parent_id: Option<u32>,
    },
    SetTransformTrs {
        node_id: u32,
        transform: Transform,
    },
    SetVisible {
        node_id: u32,
        visible: bool,
    },
    SetLayers {
        node_id: u32,
        layers: u32,
    },
    SetBackground {
        mode: BackgroundMode,
    },
    CreateCamera {
        cam_id: u32,
        camera: CameraRecord,
    },
    UpdateCamera {
        cam_id: u32,
        camera: CameraRecord,
    },
    DestroyCamera {
        cam_id: u32,
    },
    CreateGeometry {
        geo_id: u32,
        data: GeometryData,
    },
    DestroyGeometry {
        geo_id: u32,
    },
    AttachMesh {
        node_id: u32,
        geo_id: u32,
        mat_id: u32,
        flags: u32,
    },
    DetachMesh {
        node_id: u32,
    },
    DestroyTexture {
        tex_id: u32,
    },
    CreateBasicMaterial {
        mat_id: u32,
        material: BasicMaterialData,
    },
    CreatePbrMaterial {
        mat_id: u32,
        material: WirePbrMaterial,
    },
    UpdatePbrMaterial {
        mat_id: u32,
        material: WirePbrMaterial,
    },
    DestroyMaterial {
        mat_id: u32,
    },
    CreateLight {
        light_id: u32,
        enabled: bool,
        kind: LightKind,
    },
    UpdateLight {
        light_id: u32,
        enabled: bool,
        kind: LightKind,
    },
    DestroyLight {
        light_id: u32,
    },
    SetEnvParams {
        intensity: f32,
        rotation_rad: f32,
    },
}

struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.offset)
    }

    fn read_u32(&mut self) -> GpuJsResult<u32> {
        if self.remaining() < 4 {
            return Err(GpuJsError::CommandDecodeError(
                "Unexpected EOF reading u32".into(),
            ));
        }
        let val = u32::from_le_bytes(self.bytes[self.offset..self.offset + 4].try_into().unwrap());
        self.offset += 4;
        Ok(val)
    }

    fn read_opt_id(&mut self) -> GpuJsResult<Option<u32>> {
        let v = self.read_u32()?;
        Ok((v != NO_TEXTURE_ID).then_some(v))
    }

    fn read_f32(&mut self) -> GpuJsResult<f32> {
        Ok(f32::from_bits(self.read_u32()?))
    }

    fn read_vec3(&mut self) -> GpuJsResult<Vec3> {
        Ok(Vec3::new(
            self.read_f32()?,
            self.read_f32()?,
            self.read_f32()?,
        ))
    }

    fn read_vec4(&mut self) -> GpuJsResult<Vec4> {
        Ok(Vec4::new(
            self.read_f32()?,
            self.read_f32()?,
            self.read_f32()?,
            self.read_f32()?,
        ))
    }

    fn read_slice(&mut self, len: usize) -> GpuJsResult<&'a [u8]> {
        if self.remaining() < len {
            return Err(GpuJsError::CommandDecodeError(format!(
                "Truncated payload: expected {len} bytes, {} remaining",
                self.remaining()
            )));
        }
        let slice = &self.bytes[self.offset..self.offset + len];
        self.offset += len;
        Ok(slice)
    }
}

fn read_wire_pbr(p: &mut Cursor<'_>) -> GpuJsResult<WirePbrMaterial> {
    let base_color = p.read_vec4()?;
    let metallic = p.read_f32()?;
    let roughness = p.read_f32()?;
    let normal_scale = p.read_f32()?;
    let occlusion_strength = p.read_f32()?;
    let emissive = p.read_vec3()?;
    let alpha_cutoff = p.read_f32()?;
    let alpha_mode = AlphaMode::from_u32(p.read_u32()?);
    let cull_mode = CullMode::from_u32(p.read_u32()?);
    let base_color_tex_id = p.read_opt_id()?;
    let normal_tex_id = p.read_opt_id()?;
    let metallic_roughness_tex_id = p.read_opt_id()?;
    let occlusion_tex_id = p.read_opt_id()?;
    let emissive_tex_id = p.read_opt_id()?;
    Ok(WirePbrMaterial {
        base_color,
        metallic,
        roughness,
        normal_scale,
        occlusion_strength,
        emissive,
        alpha_cutoff,
        alpha_mode,
        cull_mode,
        base_color_tex_id,
        normal_tex_id,
        metallic_roughness_tex_id,
        occlusion_tex_id,
        emissive_tex_id,
    })
}

fn read_wire_light(p: &mut Cursor<'_>) -> GpuJsResult<(u32, bool, LightKind)> {
    let light_id = p.read_u32()?;
    let kind_tag = p.read_u32()?;
    let enabled = p.read_u32()? != 0;
    let cast_shadow = p.read_u32()? != 0;
    let position = p.read_vec3()?;
    let direction = p.read_vec3()?;
    let color = p.read_vec3()?;
    let intensity = p.read_f32()?;
    let range = p.read_f32()?;
    let inner_cone_cos = p.read_f32()?;
    let outer_cone_cos = p.read_f32()?;

    let kind = match kind_tag {
        0 => LightKind::Directional {
            direction,
            color,
            intensity,
            cast_shadow,
        },
        1 => LightKind::Point {
            position,
            color,
            intensity,
            range,
        },
        _ => LightKind::Spot {
            position,
            direction,
            color,
            intensity,
            range,
            inner_cone_cos,
            outer_cone_cos,
        },
    };
    Ok((light_id, enabled, kind))
}

/// Decodes a complete binary command stream into a vector of validated `DecodedCommand`s.
pub fn decode_command_stream(bytes: &[u8]) -> GpuJsResult<Vec<DecodedCommand>> {
    if bytes.len() % 4 != 0 {
        return Err(GpuJsError::CommandDecodeError(format!(
            "Command buffer byte length ({}) must be 4-byte aligned",
            bytes.len()
        )));
    }

    let mut reader = Cursor::new(bytes);
    let mut commands = Vec::new();

    while reader.remaining() > 0 {
        let op = reader.read_u32()?;
        let payload_len = reader.read_u32()? as usize;
        if payload_len % 4 != 0 {
            return Err(GpuJsError::CommandDecodeError(format!(
                "Opcode 0x{op:02x} payload length ({payload_len}) is not 4-byte aligned"
            )));
        }
        let payload_bytes = reader.read_slice(payload_len)?;
        let mut p = Cursor::new(payload_bytes);

        let cmd = match op {
            opcode::CREATE_NODE => DecodedCommand::CreateNode {
                client_id: p.read_u32()?,
                layers: p.read_u32()?,
                visible: p.read_u32()? != 0,
            },
            opcode::DESTROY_NODE => DecodedCommand::DestroyNode {
                client_id: p.read_u32()?,
            },
            opcode::SET_PARENT => {
                let child_id = p.read_u32()?;
                let raw_parent = p.read_u32()?;
                DecodedCommand::SetParent {
                    child_id,
                    parent_id: if raw_parent == u32::MAX {
                        None
                    } else {
                        Some(raw_parent)
                    },
                }
            }
            opcode::SET_TRANSFORM_TRS => {
                let node_id = p.read_u32()?;
                let position = p.read_vec3()?;
                let rot_v4 = p.read_vec4()?;
                let scale = p.read_vec3()?;
                DecodedCommand::SetTransformTrs {
                    node_id,
                    transform: Transform {
                        position,
                        rotation: Quat::from_vec4(rot_v4).normalize(),
                        scale,
                    },
                }
            }
            opcode::SET_VISIBLE => DecodedCommand::SetVisible {
                node_id: p.read_u32()?,
                visible: p.read_u32()? != 0,
            },
            opcode::SET_LAYERS => DecodedCommand::SetLayers {
                node_id: p.read_u32()?,
                layers: p.read_u32()?,
            },
            opcode::SET_BACKGROUND_COLOR => DecodedCommand::SetBackground {
                mode: BackgroundMode::Solid(p.read_vec4()?.to_array()),
            },
            opcode::SET_BACKGROUND_MODE => {
                let tag = p.read_u32()?;
                let color = p.read_vec4()?.to_array();
                let blur = p.read_f32()?;
                let intensity = p.read_f32()?;
                let mode = match tag {
                    1 => BackgroundMode::Skybox { blur, intensity },
                    2 => BackgroundMode::Transparent,
                    _ => BackgroundMode::Solid(color),
                };
                DecodedCommand::SetBackground { mode }
            }
            opcode::CREATE_CAMERA | opcode::UPDATE_CAMERA => {
                let cam_id = p.read_u32()?;
                let kind_tag = p.read_u32()?;
                let layers = p.read_u32()?;
                let position = p.read_vec3()?;
                let rot = Quat::from_vec4(p.read_vec4()?).normalize();
                let p0 = p.read_f32()?;
                let p1 = p.read_f32()?;
                let p2 = p.read_f32()?;
                let p3 = p.read_f32()?;
                let p4 = p.read_f32()?;
                let p5 = p.read_f32()?;
                let kind = if kind_tag == 0 {
                    CameraKind::Perspective {
                        fov_y_rad: p0,
                        aspect: p1,
                        near: p2,
                        far: p3,
                    }
                } else {
                    CameraKind::Orthographic {
                        left: p0,
                        right: p1,
                        bottom: p2,
                        top: p3,
                        near: p4,
                        far: p5,
                    }
                };
                let camera = CameraRecord {
                    kind,
                    position,
                    rotation: rot,
                    layers,
                };
                if op == opcode::CREATE_CAMERA {
                    DecodedCommand::CreateCamera { cam_id, camera }
                } else {
                    DecodedCommand::UpdateCamera { cam_id, camera }
                }
            }
            opcode::DESTROY_CAMERA => DecodedCommand::DestroyCamera {
                cam_id: p.read_u32()?,
            },
            opcode::CREATE_GEOMETRY => {
                let geo_id = p.read_u32()?;
                let vert_count = p.read_u32()? as usize;
                let idx_count = p.read_u32()? as usize;
                let vert_bytes_len = vert_count
                    .checked_mul(std::mem::size_of::<VertexPbr>())
                    .ok_or_else(|| GpuJsError::CommandDecodeError("vertex size overflow".into()))?;
                let idx_bytes_len = idx_count
                    .checked_mul(4)
                    .ok_or_else(|| GpuJsError::CommandDecodeError("index size overflow".into()))?;

                let vert_bytes = p.read_slice(vert_bytes_len)?;
                let idx_bytes = p.read_slice(idx_bytes_len)?;

                let mut positions = Vec::with_capacity(vert_count);
                let mut normals = Vec::with_capacity(vert_count);
                let mut uvs = Vec::with_capacity(vert_count);
                let mut tangents = Vec::with_capacity(vert_count);
                for chunk in vert_bytes.chunks_exact(48) {
                    let floats: [f32; 12] = *bytemuck::from_bytes(chunk);
                    positions.push([floats[0], floats[1], floats[2]]);
                    normals.push([floats[3], floats[4], floats[5]]);
                    uvs.push([floats[6], floats[7]]);
                    tangents.push([floats[8], floats[9], floats[10], floats[11]]);
                }
                let mut indices = Vec::with_capacity(idx_count);
                for chunk in idx_bytes.chunks_exact(4) {
                    indices.push(u32::from_le_bytes(chunk.try_into().unwrap()));
                }
                let data = GeometryData::from_attributes(
                    &positions,
                    Some(&normals),
                    Some(&uvs),
                    Some(&tangents),
                    Some(&indices),
                )?;
                DecodedCommand::CreateGeometry { geo_id, data }
            }
            opcode::DESTROY_GEOMETRY => DecodedCommand::DestroyGeometry {
                geo_id: p.read_u32()?,
            },
            opcode::ATTACH_MESH => DecodedCommand::AttachMesh {
                node_id: p.read_u32()?,
                geo_id: p.read_u32()?,
                mat_id: p.read_u32()?,
                flags: p.read_u32()?,
            },
            opcode::DETACH_MESH => DecodedCommand::DetachMesh {
                node_id: p.read_u32()?,
            },
            opcode::DESTROY_TEXTURE => DecodedCommand::DestroyTexture {
                tex_id: p.read_u32()?,
            },
            opcode::CREATE_BASIC_MATERIAL => {
                let mat_id = p.read_u32()?;
                let base_color = p.read_vec4()?;
                let cull_mode = CullMode::from_u32(p.read_u32()?);
                DecodedCommand::CreateBasicMaterial {
                    mat_id,
                    material: BasicMaterialData {
                        base_color,
                        cull_mode,
                    },
                }
            }
            opcode::CREATE_PBR_MATERIAL => {
                let mat_id = p.read_u32()?;
                let material = read_wire_pbr(&mut p)?;
                DecodedCommand::CreatePbrMaterial { mat_id, material }
            }
            opcode::UPDATE_PBR_MATERIAL => {
                let mat_id = p.read_u32()?;
                let material = read_wire_pbr(&mut p)?;
                DecodedCommand::UpdatePbrMaterial { mat_id, material }
            }
            opcode::DESTROY_MATERIAL => DecodedCommand::DestroyMaterial {
                mat_id: p.read_u32()?,
            },
            opcode::CREATE_LIGHT => {
                let (light_id, enabled, kind) = read_wire_light(&mut p)?;
                DecodedCommand::CreateLight {
                    light_id,
                    enabled,
                    kind,
                }
            }
            opcode::UPDATE_LIGHT => {
                let (light_id, enabled, kind) = read_wire_light(&mut p)?;
                DecodedCommand::UpdateLight {
                    light_id,
                    enabled,
                    kind,
                }
            }
            opcode::DESTROY_LIGHT => DecodedCommand::DestroyLight {
                light_id: p.read_u32()?,
            },
            opcode::SET_ENV_PARAMS => DecodedCommand::SetEnvParams {
                intensity: p.read_f32()?,
                rotation_rad: p.read_f32()?,
            },
            unknown => {
                return Err(GpuJsError::CommandDecodeError(format!(
                    "Unknown command opcode 0x{unknown:02x}"
                )));
            }
        };

        commands.push(cmd);
    }

    Ok(commands)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_cmd(buf: &mut Vec<u8>, op: u32, payload: &[u8]) {
        buf.extend_from_slice(&op.to_le_bytes());
        buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        buf.extend_from_slice(payload);
    }

    #[test]
    fn roundtrip_node_transform_and_material_commands() {
        let mut buf = Vec::new();
        let mut p1 = Vec::new();
        p1.extend_from_slice(&7u32.to_le_bytes());
        p1.extend_from_slice(&1u32.to_le_bytes());
        p1.extend_from_slice(&1u32.to_le_bytes());
        push_cmd(&mut buf, opcode::CREATE_NODE, &p1);

        let mut p2 = Vec::new();
        p2.extend_from_slice(&7u32.to_le_bytes());
        for f in [1.0f32, 2.0, 3.0, 0.0, 0.0, 0.0, 1.0, 2.0, 2.0, 2.0] {
            p2.extend_from_slice(&f.to_le_bytes());
        }
        push_cmd(&mut buf, opcode::SET_TRANSFORM_TRS, &p2);

        let cmds = decode_command_stream(&buf).unwrap();
        assert_eq!(cmds.len(), 2);
        match &cmds[1] {
            DecodedCommand::SetTransformTrs { node_id, transform } => {
                assert_eq!(*node_id, 7);
                assert_eq!(transform.position, Vec3::new(1.0, 2.0, 3.0));
                assert_eq!(transform.scale, Vec3::splat(2.0));
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }

    #[test]
    fn truncated_or_unaligned_stream_returns_command_decode_error() {
        assert_eq!(
            decode_command_stream(&[1, 2, 3]).unwrap_err().code(),
            "COMMAND_DECODE_ERROR"
        );
        let mut bad = Vec::new();
        bad.extend_from_slice(&opcode::CREATE_NODE.to_le_bytes());
        bad.extend_from_slice(&16u32.to_le_bytes());
        bad.extend_from_slice(&1u32.to_le_bytes());
        assert_eq!(
            decode_command_stream(&bad).unwrap_err().code(),
            "COMMAND_DECODE_ERROR"
        );
    }
}
