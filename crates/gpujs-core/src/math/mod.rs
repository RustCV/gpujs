use glam::{Mat4, Vec3, Vec4};

/// Right-Handed Y-up view matrix looking from `eye` toward `target` with up vector `up`.
pub fn look_at_rh(eye: Vec3, target: Vec3, up: Vec3) -> Mat4 {
    let f = (target - eye).normalize_or(Vec3::NEG_Z);
    let s = f.cross(up).normalize_or(Vec3::X);
    let u = s.cross(f);
    Mat4::from_cols(
        Vec4::new(s.x, u.x, -f.x, 0.0),
        Vec4::new(s.y, u.y, -f.y, 0.0),
        Vec4::new(s.z, u.z, -f.z, 0.0),
        Vec4::new(-s.dot(eye), -u.dot(eye), f.dot(eye), 1.0),
    )
}

/// Right-Handed Y-up perspective projection mapped to WebGPU Reverse-Z depth `[1.0, 0.0]`.
///
/// - View space looks down `-Z` (`z_view = -near` maps to `z_ndc = 1.0`).
/// - If `far` is infinite (`f32::INFINITY`), uses an infinite Reverse-Z projection.
/// - Otherwise maps `z_view = -far` to `z_ndc = 0.0`.
pub fn perspective_reverse_z_rh(fov_y_radians: f32, aspect_ratio: f32, near: f32, far: f32) -> Mat4 {
    let near = near.max(1e-5);
    let aspect = aspect_ratio.max(1e-5);
    let f = 1.0 / (0.5 * fov_y_radians).tan();
    if far.is_infinite() {
        return Mat4::from_cols(
            Vec4::new(f / aspect, 0.0, 0.0, 0.0),
            Vec4::new(0.0, f, 0.0, 0.0),
            Vec4::new(0.0, 0.0, 0.0, -1.0),
            Vec4::new(0.0, 0.0, near, 0.0),
        );
    }
    let far = far.max(near + 1e-4);
    let inv_range = 1.0 / (far - near);
    let a = near * inv_range;
    let b = (near * far) * inv_range;

    Mat4::from_cols(
        Vec4::new(f / aspect, 0.0, 0.0, 0.0),
        Vec4::new(0.0, f, 0.0, 0.0),
        Vec4::new(0.0, 0.0, a, -1.0),
        Vec4::new(0.0, 0.0, b, 0.0),
    )
}

/// Right-Handed Y-up orthographic projection mapped to WebGPU Reverse-Z depth `[1.0, 0.0]`.
///
/// Maps `z_view = -near` to `z_ndc = 1.0` and `z_view = -far` to `z_ndc = 0.0`.
pub fn orthographic_reverse_z_rh(
    left: f32,
    right: f32,
    bottom: f32,
    top: f32,
    near: f32,
    far: f32,
) -> Mat4 {
    let inv_w = 1.0 / (right - left);
    let inv_h = 1.0 / (top - bottom);
    let inv_d = 1.0 / (far - near);

    Mat4::from_cols(
        Vec4::new(2.0 * inv_w, 0.0, 0.0, 0.0),
        Vec4::new(0.0, 2.0 * inv_h, 0.0, 0.0),
        Vec4::new(0.0, 0.0, inv_d, 0.0),
        Vec4::new(
            -(right + left) * inv_w,
            -(top + bottom) * inv_h,
            far * inv_d,
            1.0,
        ),
    )
}

/// Extracts 6 normalized frustum planes `[left, right, bottom, top, far, near]`
/// from a Reverse-Z `view_proj` matrix (`0 <= z_clip <= w_clip`).
///
/// Plane convention: `dot(plane.xyz, point) + plane.w >= 0.0` indicates the point is inside.
pub fn extract_frustum_planes_reverse_z(view_proj: Mat4) -> [Vec4; 6] {
    let r0 = view_proj.row(0);
    let r1 = view_proj.row(1);
    let r2 = view_proj.row(2);
    let r3 = view_proj.row(3);

    let raw = [
        r3 + r0, // Left:   x >= -w
        r3 - r0, // Right:  x <=  w
        r3 + r1, // Bottom: y >= -w
        r3 - r1, // Top:    y <=  w
        r2,      // Far:    z >=  0 (Reverse-Z far plane)
        r3 - r2, // Near:   z <=  w (Reverse-Z near plane)
    ];

    raw.map(|p| {
        let len = p.truncate().length();
        if len > 1e-8 { p / len } else { p }
    })
}

/// Axis-aligned bounding box in 3D space.
#[derive(Debug, Copy, Clone, PartialEq)]
pub struct Aabb {
    pub min: Vec3,
    pub max: Vec3,
}

impl Aabb {
    pub fn empty() -> Self {
        Self {
            min: Vec3::splat(f32::INFINITY),
            max: Vec3::splat(f32::NEG_INFINITY),
        }
    }

    pub fn from_points(points: impl IntoIterator<Item = Vec3>) -> Self {
        let mut aabb = Self::empty();
        for p in points {
            aabb.expand_point(p);
        }
        if !aabb.is_valid() {
            return Self {
                min: Vec3::ZERO,
                max: Vec3::ZERO,
            };
        }
        aabb
    }

    #[inline]
    pub fn expand_point(&mut self, p: Vec3) {
        self.min = self.min.min(p);
        self.max = self.max.max(p);
    }

    #[inline]
    pub fn is_valid(&self) -> bool {
        self.min.x <= self.max.x && self.min.y <= self.max.y && self.min.z <= self.max.z
    }

    #[inline]
    pub fn center(&self) -> Vec3 {
        0.5 * (self.min + self.max)
    }

    #[inline]
    pub fn half_extents(&self) -> Vec3 {
        0.5 * (self.max - self.min)
    }

    /// Computes a conservative world-space AABB after applying an affine `Mat4`.
    pub fn transform(&self, mat: Mat4) -> Self {
        let center = mat.transform_point3(self.center());
        let he = self.half_extents();
        let abs_x = mat.x_axis.truncate().abs() * he.x;
        let abs_y = mat.y_axis.truncate().abs() * he.y;
        let abs_z = mat.z_axis.truncate().abs() * he.z;
        let world_he = abs_x + abs_y + abs_z;
        Self {
            min: center - world_he,
            max: center + world_he,
        }
    }
}

/// Bounding sphere used for fast frustum culling and broad-phase tests.
#[derive(Debug, Copy, Clone, PartialEq)]
pub struct BoundingSphere {
    pub center: Vec3,
    pub radius: f32,
}

impl BoundingSphere {
    pub fn from_points(points: &[Vec3]) -> Self {
        if points.is_empty() {
            return Self {
                center: Vec3::ZERO,
                radius: 0.0,
            };
        }
        let aabb = Aabb::from_points(points.iter().copied());
        let center = aabb.center();
        let mut max_sq = 0.0f32;
        for &p in points {
            max_sq = max_sq.max(p.distance_squared(center));
        }
        Self {
            center,
            radius: max_sq.sqrt(),
        }
    }

    /// Transforms the bounding sphere conservatively using max axis scale.
    pub fn transform(&self, mat: Mat4) -> Self {
        let center = mat.transform_point3(self.center);
        let sx = mat.x_axis.truncate().length();
        let sy = mat.y_axis.truncate().length();
        let sz = mat.z_axis.truncate().length();
        let max_scale = sx.max(sy).max(sz);
        Self {
            center,
            radius: self.radius * max_scale,
        }
    }

    /// Returns `true` if the sphere intersects or lies inside all 6 frustum planes.
    pub fn intersects_frustum(&self, planes: &[Vec4; 6]) -> bool {
        for plane in planes {
            let signed_dist = plane.truncate().dot(self.center) + plane.w;
            if signed_dist < -self.radius {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project_z(proj: Mat4, view_z: f32) -> f32 {
        let clip = proj * Vec4::new(0.0, 0.0, view_z, 1.0);
        clip.z / clip.w
    }

    #[test]
    fn perspective_reverse_z_maps_near_to_one_and_far_to_zero() {
        let near = 0.05;
        let far = 50_000.0;
        let proj = perspective_reverse_z_rh(60.0f32.to_radians(), 16.0 / 9.0, near, far);

        let z_near = project_z(proj, -near);
        let z_far = project_z(proj, -far);
        let z_mid = project_z(proj, -10.0);

        assert!((z_near - 1.0).abs() < 1e-5, "z_near={z_near}");
        assert!(z_far.abs() < 1e-5, "z_far={z_far}");
        assert!(z_mid > 0.0 && z_mid < 1.0, "z_mid={z_mid}");

        // Verify distinct precision at extreme far distances (NFR-001)
        let z_far_a = project_z(proj, -40_000.0);
        let z_far_b = project_z(proj, -40_010.0);
        assert!(
            z_far_a > z_far_b,
            "Reverse-Z should preserve ordering near far plane: {z_far_a} vs {z_far_b}"
        );
    }

    #[test]
    fn perspective_infinite_reverse_z_works() {
        let proj = perspective_reverse_z_rh(60.0f32.to_radians(), 1.0, 0.1, f32::INFINITY);
        let z_near = project_z(proj, -0.1);
        let z_very_far = project_z(proj, -1_000_000.0);
        assert!((z_near - 1.0).abs() < 1e-5);
        assert!(z_very_far > 0.0 && z_very_far < 1e-4);
    }

    #[test]
    fn orthographic_reverse_z_maps_near_to_one_and_far_to_zero() {
        let proj = orthographic_reverse_z_rh(-10.0, 10.0, -10.0, 10.0, 1.0, 101.0);
        assert!((project_z(proj, -1.0) - 1.0).abs() < 1e-6);
        assert!(project_z(proj, -101.0).abs() < 1e-6);
        assert!((project_z(proj, -51.0) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn frustum_planes_cull_spheres_correctly() {
        let view = look_at_rh(Vec3::new(0.0, 0.0, 5.0), Vec3::ZERO, Vec3::Y);
        let proj = perspective_reverse_z_rh(60.0f32.to_radians(), 1.0, 0.1, 100.0);
        let planes = extract_frustum_planes_reverse_z(proj * view);

        let inside = BoundingSphere {
            center: Vec3::new(0.0, 0.0, 0.0),
            radius: 0.5,
        };
        let behind_camera = BoundingSphere {
            center: Vec3::new(0.0, 0.0, 10.0),
            radius: 0.5,
        };
        let too_far_right = BoundingSphere {
            center: Vec3::new(20.0, 0.0, 0.0),
            radius: 0.5,
        };
        let beyond_far = BoundingSphere {
            center: Vec3::new(0.0, 0.0, -120.0),
            radius: 1.0,
        };

        assert!(inside.intersects_frustum(&planes));
        assert!(!behind_camera.intersects_frustum(&planes));
        assert!(!too_far_right.intersects_frustum(&planes));
        assert!(!beyond_far.intersects_frustum(&planes));
    }

    #[test]
    fn bounding_sphere_respects_non_uniform_scale() {
        let s = BoundingSphere {
            center: Vec3::ZERO,
            radius: 1.0,
        };
        let mat = Mat4::from_scale_rotation_translation(
            Vec3::new(1.0, 5.0, 2.0),
            glam::Quat::IDENTITY,
            Vec3::new(3.0, 0.0, 0.0),
        );
        let ws = s.transform(mat);
        assert!((ws.center - Vec3::new(3.0, 0.0, 0.0)).length() < 1e-5);
        assert!((ws.radius - 5.0).abs() < 1e-5);
    }
}
