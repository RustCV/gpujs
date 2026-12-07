use bytemuck::{Pod, Zeroable};
use glam::Vec3;
use slotmap::{SlotMap, new_key_type};

new_key_type! {
    pub struct LightKey;
}

pub const MAX_DIRECTIONAL_LIGHTS: usize = 4;
pub const MAX_PUNCTUAL_LIGHTS: usize = 64;

#[derive(Debug, Copy, Clone, PartialEq)]
pub enum LightKind {
    Directional {
        direction: Vec3, // Direction rays travel OR light-to-scene; normalized to toward-light on GPU
        color: Vec3,
        intensity: f32,
        cast_shadow: bool,
    },
    Point {
        position: Vec3,
        color: Vec3,
        intensity: f32,
        range: f32,
    },
    Spot {
        position: Vec3,
        direction: Vec3, // Direction spot points toward
        color: Vec3,
        intensity: f32,
        range: f32,
        inner_cone_cos: f32,
        outer_cone_cos: f32,
    },
}

#[derive(Debug, Copy, Clone)]
pub struct LightRecord {
    pub client_id: u32,
    pub enabled: bool,
    pub kind: LightKind,
}

#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct DirectionalLightGpu {
    /// xyz = normalized direction TOWARD the light, w = intensity
    pub direction_intensity: [f32; 4],
    /// rgb = linear color, w = shadow map index (-1.0 if none)
    pub color_shadow_idx: [f32; 4],
}

#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct PunctualLightGpu {
    /// xyz = world position, w = max range (<= 0 means infinite)
    pub position_range: [f32; 4],
    /// rgb = linear color, w = intensity
    pub color_intensity: [f32; 4],
    /// xyz = normalized spot emission direction, w = 0.0 (point) | 1.0 (spot)
    pub direction_type: [f32; 4],
    /// x = cos(inner), y = cos(outer), z = 1 / max(cos_inner - cos_outer, 1e-4), w = 0
    pub cone_params: [f32; 4],
}

/// `Group 0`, binding 1 — Multi-light + environment uniform/storage buffer (compile-time 16-byte aligned).
#[repr(C)]
#[derive(Debug, Copy, Clone, Pod, Zeroable)]
pub struct LightUniformBufferGpu {
    /// x = dir_count (<=4), y = punctual_count (<=64), z = has_ibl (0/1), w = background_mode (0=solid,1=skybox,2=transparent)
    pub counts: [u32; 4],
    /// x = env_intensity, y = env_rotation_rad, z = bg_blur (0..1), w = bg_intensity
    pub env_params: [f32; 4],
    /// Background linear RGBA color (for solid mode)
    pub background_color: [f32; 4],
    pub dir_lights: [DirectionalLightGpu; MAX_DIRECTIONAL_LIGHTS],
    pub punctual_lights: [PunctualLightGpu; MAX_PUNCTUAL_LIGHTS],
}

const _: () = {
    assert!(std::mem::size_of::<DirectionalLightGpu>() == 32);
    assert!(std::mem::size_of::<PunctualLightGpu>() == 64);
    assert!(std::mem::size_of::<LightUniformBufferGpu>() == 48 + 4 * 32 + 64 * 64);
};

#[derive(Debug, Default)]
pub struct LightPool {
    lights: SlotMap<LightKey, LightRecord>,
}

impl LightPool {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, record: LightRecord) -> LightKey {
        self.lights.insert(record)
    }

    pub fn get_mut(&mut self, key: LightKey) -> Option<&mut LightRecord> {
        self.lights.get_mut(key)
    }

    pub fn remove(&mut self, key: LightKey) -> bool {
        self.lights.remove(key).is_some()
    }

    /// Packs active lights into GPU layout, deterministically clamping overflow to spec limits.
    pub fn pack_gpu(
        &self,
        has_ibl: bool,
        background_mode: u32,
        background_color: [f32; 4],
        env_intensity: f32,
        env_rotation_rad: f32,
        bg_blur: f32,
        bg_intensity: f32,
    ) -> LightUniformBufferGpu {
        let mut out = LightUniformBufferGpu::zeroed();
        out.env_params = [
            env_intensity.max(0.0),
            env_rotation_rad,
            bg_blur.clamp(0.0, 1.0),
            bg_intensity.max(0.0),
        ];
        out.background_color = background_color;

        let mut dir_count = 0usize;
        let mut punctual_count = 0usize;
        let mut dir_overflow = 0usize;
        let mut punctual_overflow = 0usize;

        for (_, light) in &self.lights {
            if !light.enabled {
                continue;
            }
            match light.kind {
                LightKind::Directional {
                    direction,
                    color,
                    intensity,
                    cast_shadow,
                } => {
                    if dir_count < MAX_DIRECTIONAL_LIGHTS {
                        let toward = direction.normalize_or(Vec3::Y);
                        out.dir_lights[dir_count] = DirectionalLightGpu {
                            direction_intensity: [toward.x, toward.y, toward.z, intensity.max(0.0)],
                            color_shadow_idx: [
                                color.x,
                                color.y,
                                color.z,
                                if cast_shadow && dir_count == 0 { 0.0 } else { -1.0 },
                            ],
                        };
                        dir_count += 1;
                    } else {
                        dir_overflow += 1;
                    }
                }
                LightKind::Point {
                    position,
                    color,
                    intensity,
                    range,
                } => {
                    if punctual_count < MAX_PUNCTUAL_LIGHTS {
                        out.punctual_lights[punctual_count] = PunctualLightGpu {
                            position_range: [position.x, position.y, position.z, range.max(0.0)],
                            color_intensity: [color.x, color.y, color.z, intensity.max(0.0)],
                            direction_type: [0.0, -1.0, 0.0, 0.0],
                            cone_params: [0.0; 4],
                        };
                        punctual_count += 1;
                    } else {
                        punctual_overflow += 1;
                    }
                }
                LightKind::Spot {
                    position,
                    direction,
                    color,
                    intensity,
                    range,
                    inner_cone_cos,
                    outer_cone_cos,
                } => {
                    if punctual_count < MAX_PUNCTUAL_LIGHTS {
                        let dir = direction.normalize_or(Vec3::NEG_Y);
                        let inner = inner_cone_cos.clamp(-1.0, 1.0);
                        let outer = outer_cone_cos.clamp(-1.0, inner);
                        let inv_delta = 1.0 / (inner - outer).max(1e-4);
                        out.punctual_lights[punctual_count] = PunctualLightGpu {
                            position_range: [position.x, position.y, position.z, range.max(0.0)],
                            color_intensity: [color.x, color.y, color.z, intensity.max(0.0)],
                            direction_type: [dir.x, dir.y, dir.z, 1.0],
                            cone_params: [inner, outer, inv_delta, 0.0],
                        };
                        punctual_count += 1;
                    } else {
                        punctual_overflow += 1;
                    }
                }
            }
        }

        if dir_overflow > 0 {
            log::warn!(
                "DirectionalLight limit ({MAX_DIRECTIONAL_LIGHTS}) exceeded by {dir_overflow}; clamping active lights"
            );
        }
        if punctual_overflow > 0 {
            log::warn!(
                "Point/Spot light limit ({MAX_PUNCTUAL_LIGHTS}) exceeded by {punctual_overflow}; clamping active lights"
            );
        }

        out.counts = [
            dir_count as u32,
            punctual_count as u32,
            u32::from(has_ibl),
            background_mode,
        ];
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn light_pool_clamps_overflow_deterministically() {
        let mut pool = LightPool::new();
        for i in 0..7 {
            pool.insert(LightRecord {
                client_id: i,
                enabled: true,
                kind: LightKind::Directional {
                    direction: Vec3::new(0.0, 1.0, 0.0),
                    color: Vec3::ONE,
                    intensity: 2.0,
                    cast_shadow: false,
                },
            });
        }
        for i in 0..70 {
            pool.insert(LightRecord {
                client_id: 100 + i,
                enabled: true,
                kind: LightKind::Point {
                    position: Vec3::new(i as f32, 1.0, 0.0),
                    color: Vec3::ONE,
                    intensity: 5.0,
                    range: 10.0,
                },
            });
        }

        let gpu = pool.pack_gpu(true, 1, [0.0; 4], 1.0, 0.0, 0.2, 1.0);
        assert_eq!(gpu.counts[0], MAX_DIRECTIONAL_LIGHTS as u32);
        assert_eq!(gpu.counts[1], MAX_PUNCTUAL_LIGHTS as u32);
        assert_eq!(gpu.counts[2], 1);
    }

    #[test]
    fn spot_light_cone_params_guard_equal_angles() {
        let mut pool = LightPool::new();
        pool.insert(LightRecord {
            client_id: 1,
            enabled: true,
            kind: LightKind::Spot {
                position: Vec3::Y,
                direction: Vec3::NEG_Y,
                color: Vec3::ONE,
                intensity: 10.0,
                range: 20.0,
                inner_cone_cos: 0.8,
                outer_cone_cos: 0.9, // intentionally swapped; should clamp cleanly
            },
        });
        let gpu = pool.pack_gpu(false, 0, [0.0; 4], 1.0, 0.0, 0.0, 1.0);
        assert_eq!(gpu.counts[1], 1);
        assert!(gpu.punctual_lights[0].cone_params[2].is_finite());
        assert_eq!(gpu.punctual_lights[0].direction_type[3], 1.0);
    }
}
