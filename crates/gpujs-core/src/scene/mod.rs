pub mod light;

use glam::{Mat3, Mat4, Quat, Vec3};
use slotmap::SlotMap;

use crate::error::{GpuJsError, GpuJsResult};
use crate::math::{look_at_rh, orthographic_reverse_z_rh, perspective_reverse_z_rh};
use crate::resource::{CameraKey, MeshAttachment, NodeKey};
use crate::scene::light::LightPool;

/// Scene background mode supporting Solid Color, Blurred HDR Skybox, or Transparent Canvas DOM compositing.
#[derive(Debug, Copy, Clone, PartialEq)]
pub enum BackgroundMode {
    Solid([f32; 4]),
    Skybox { blur: f32, intensity: f32 },
    Transparent,
}

impl Default for BackgroundMode {
    fn default() -> Self {
        Self::Solid([0.06, 0.07, 0.1, 1.0])
    }
}

/// Local TRS transform for a scene node.
#[derive(Debug, Copy, Clone, PartialEq)]
pub struct Transform {
    pub position: Vec3,
    pub rotation: Quat,
    pub scale: Vec3,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            scale: Vec3::ONE,
        }
    }
}

impl Transform {
    #[inline]
    pub fn to_mat4(&self) -> Mat4 {
        Mat4::from_scale_rotation_translation(self.scale, self.rotation.normalize(), self.position)
    }
}

/// Projection parameters for a scene camera.
#[derive(Debug, Copy, Clone, PartialEq)]
pub enum CameraKind {
    Perspective {
        fov_y_rad: f32,
        aspect: f32,
        near: f32,
        far: f32,
    },
    Orthographic {
        left: f32,
        right: f32,
        bottom: f32,
        top: f32,
        near: f32,
        far: f32,
    },
}

/// Scene camera supporting both Perspective and Orthographic Reverse-Z projections.
#[derive(Debug, Copy, Clone)]
pub struct CameraRecord {
    pub kind: CameraKind,
    pub position: Vec3,
    pub rotation: Quat,
    pub layers: u32,
}

impl CameraRecord {
    pub fn new_perspective(fov_y_rad: f32, aspect: f32, near: f32, far: f32) -> Self {
        Self {
            kind: CameraKind::Perspective {
                fov_y_rad,
                aspect,
                near,
                far,
            },
            position: Vec3::new(0.0, 0.0, 5.0),
            rotation: Quat::IDENTITY,
            layers: 1,
        }
    }

    pub fn new_orthographic(
        left: f32,
        right: f32,
        bottom: f32,
        top: f32,
        near: f32,
        far: f32,
    ) -> Self {
        Self {
            kind: CameraKind::Orthographic {
                left,
                right,
                bottom,
                top,
                near,
                far,
            },
            position: Vec3::new(0.0, 0.0, 5.0),
            rotation: Quat::IDENTITY,
            layers: 1,
        }
    }

    pub fn look_at(&mut self, eye: Vec3, target: Vec3, up: Vec3) {
        self.position = eye;
        let view = look_at_rh(eye, target, up);
        let (_, rot, _) = view.inverse().to_scale_rotation_translation();
        self.rotation = rot.normalize();
    }

    pub fn view_matrix(&self) -> Mat4 {
        Mat4::from_rotation_translation(self.rotation.normalize(), self.position).inverse()
    }

    pub fn proj_matrix(&self) -> Mat4 {
        match self.kind {
            CameraKind::Perspective {
                fov_y_rad,
                aspect,
                near,
                far,
            } => perspective_reverse_z_rh(fov_y_rad, aspect, near, far),
            CameraKind::Orthographic {
                left,
                right,
                bottom,
                top,
                near,
                far,
            } => orthographic_reverse_z_rh(left, right, bottom, top, near, far),
        }
    }

    pub fn near_far(&self) -> (f32, f32) {
        match self.kind {
            CameraKind::Perspective { near, far, .. } => (near, far),
            CameraKind::Orthographic { near, far, .. } => (near, far),
        }
    }
}

/// Flat-stored scene node record managed in a `SlotMap`.
#[derive(Debug, Clone)]
pub struct NodeRecord {
    pub client_id: u32,
    pub name: Option<String>,
    pub transform: Transform,
    pub world_matrix: Mat4,
    pub normal_matrix: Mat4,
    pub parent: Option<NodeKey>,
    pub children: Vec<NodeKey>,
    pub depth: u32,
    pub visible_self: bool,
    pub visible_world: bool,
    pub layers: u32,
    pub mesh: Option<MeshAttachment>,
    pub dirty: bool,
}

/// Renderable mesh draw item emitted by `Scene::visible_meshes_for_camera`.
#[derive(Debug, Copy, Clone)]
pub struct RenderableMesh {
    pub node_key: NodeKey,
    pub client_id: u32,
    pub world_matrix: Mat4,
    pub normal_matrix: Mat4,
    pub mesh: MeshAttachment,
}

/// Data-oriented flat scene graph with depth-sorted linear world matrix updates.
#[derive(Debug, Default)]
pub struct Scene {
    pub nodes: SlotMap<NodeKey, NodeRecord>,
    pub cameras: SlotMap<CameraKey, CameraRecord>,
    pub lights: LightPool,
    topo_order: Vec<NodeKey>,
    topology_dirty: bool,
    pub background: BackgroundMode,
    pub environment_intensity: f32,
    pub environment_rotation: f32,
}

impl Scene {
    pub fn new() -> Self {
        Self {
            nodes: SlotMap::with_key(),
            cameras: SlotMap::with_key(),
            lights: LightPool::new(),
            topo_order: Vec::new(),
            topology_dirty: false,
            background: BackgroundMode::default(),
            environment_intensity: 1.0,
            environment_rotation: 0.0,
        }
    }

    pub fn create_node(&mut self, client_id: u32, layers: u32, visible: bool) -> NodeKey {
        let key = self.nodes.insert(NodeRecord {
            client_id,
            name: None,
            transform: Transform::default(),
            world_matrix: Mat4::IDENTITY,
            normal_matrix: Mat4::IDENTITY,
            parent: None,
            children: Vec::new(),
            depth: 0,
            visible_self: visible,
            visible_world: visible,
            layers,
            mesh: None,
            dirty: true,
        });
        self.topology_dirty = true;
        key
    }

    pub fn set_node_name(&mut self, key: NodeKey, name: Option<String>) {
        if let Some(node) = self.nodes.get_mut(key) {
            node.name = name;
        }
    }

    pub fn find_by_name(&self, name: &str) -> Option<NodeKey> {
        self.nodes
            .iter()
            .find_map(|(k, n)| (n.name.as_deref() == Some(name)).then_some(k))
    }

    pub fn destroy_node(&mut self, key: NodeKey) -> bool {
        let Some(record) = self.nodes.remove(key) else {
            return false;
        };
        if let Some(parent_key) = record.parent
            && let Some(parent) = self.nodes.get_mut(parent_key)
        {
            parent.children.retain(|&c| c != key);
        }
        for child_key in record.children {
            if let Some(child) = self.nodes.get_mut(child_key) {
                child.parent = None;
                child.dirty = true;
            }
            self.recompute_subtree_depth(child_key, 0);
        }
        self.topology_dirty = true;
        true
    }

    pub fn set_parent(&mut self, child: NodeKey, new_parent: Option<NodeKey>) -> GpuJsResult<()> {
        let child_client_id = self
            .nodes
            .get(child)
            .ok_or(GpuJsError::InvalidHandle {
                kind: "node",
                id: 0,
            })?
            .client_id;

        if let Some(parent_key) = new_parent {
            let parent_client_id = self
                .nodes
                .get(parent_key)
                .ok_or(GpuJsError::InvalidHandle {
                    kind: "node",
                    id: 0,
                })?
                .client_id;

            let mut cursor = Some(parent_key);
            while let Some(curr) = cursor {
                if curr == child {
                    return Err(GpuJsError::CycleDetected {
                        child: child_client_id,
                        parent: parent_client_id,
                    });
                }
                cursor = self.nodes.get(curr).and_then(|n| n.parent);
            }
        }

        let old_parent = self.nodes[child].parent;
        if old_parent == new_parent {
            return Ok(());
        }
        if let Some(old_p) = old_parent
            && let Some(old_p_rec) = self.nodes.get_mut(old_p)
        {
            old_p_rec.children.retain(|&c| c != child);
        }

        self.nodes[child].parent = new_parent;
        self.nodes[child].dirty = true;
        let new_depth = if let Some(p) = new_parent {
            self.nodes[p].children.push(child);
            self.nodes[p].depth + 1
        } else {
            0
        };
        self.recompute_subtree_depth(child, new_depth);
        self.topology_dirty = true;
        Ok(())
    }

    fn recompute_subtree_depth(&mut self, root: NodeKey, root_depth: u32) {
        let mut stack = vec![(root, root_depth)];
        while let Some((key, depth)) = stack.pop() {
            if let Some(node) = self.nodes.get_mut(key) {
                node.depth = depth;
                node.dirty = true;
                for &child in &node.children {
                    stack.push((child, depth + 1));
                }
            }
        }
    }

    pub fn set_transform(&mut self, key: NodeKey, transform: Transform) -> GpuJsResult<()> {
        let node = self.nodes.get_mut(key).ok_or(GpuJsError::InvalidHandle {
            kind: "node",
            id: 0,
        })?;
        node.transform = transform;
        node.dirty = true;
        Ok(())
    }

    pub fn set_visible(&mut self, key: NodeKey, visible: bool) -> GpuJsResult<()> {
        let node = self.nodes.get_mut(key).ok_or(GpuJsError::InvalidHandle {
            kind: "node",
            id: 0,
        })?;
        node.visible_self = visible;
        node.dirty = true;
        Ok(())
    }

    pub fn set_layers(&mut self, key: NodeKey, layers: u32) -> GpuJsResult<()> {
        let node = self.nodes.get_mut(key).ok_or(GpuJsError::InvalidHandle {
            kind: "node",
            id: 0,
        })?;
        node.layers = layers;
        Ok(())
    }

    pub fn attach_mesh(&mut self, key: NodeKey, mesh: Option<MeshAttachment>) -> GpuJsResult<()> {
        let node = self.nodes.get_mut(key).ok_or(GpuJsError::InvalidHandle {
            kind: "node",
            id: 0,
        })?;
        node.mesh = mesh;
        Ok(())
    }

    pub fn create_camera(&mut self, camera: CameraRecord) -> CameraKey {
        self.cameras.insert(camera)
    }

    pub fn destroy_camera(&mut self, key: CameraKey) -> bool {
        self.cameras.remove(key).is_some()
    }

    /// Rebuilds the depth-sorted flat traversal array if topology changed, then linearly updates
    /// world matrices and inherited visibility in a single forward pass.
    pub fn update_world_matrices(&mut self) {
        if self.topology_dirty {
            self.topo_order.clear();
            self.topo_order.extend(self.nodes.keys());
            self.topo_order
                .sort_unstable_by_key(|&k| self.nodes[k].depth);
            self.topology_dirty = false;
        }

        for idx in 0..self.topo_order.len() {
            let key = self.topo_order[idx];
            let (parent_key, local, vis_self) = {
                let n = &self.nodes[key];
                (n.parent, n.transform, n.visible_self)
            };

            let (world_mat, vis_world) = match parent_key {
                Some(p) => {
                    let parent = &self.nodes[p];
                    (
                        parent.world_matrix * local.to_mat4(),
                        parent.visible_world && vis_self,
                    )
                }
                None => (local.to_mat4(), vis_self),
            };

            let normal_mat = compute_normal_matrix(world_mat);
            let node = &mut self.nodes[key];
            node.world_matrix = world_mat;
            node.normal_matrix = normal_mat;
            node.visible_world = vis_world;
            node.dirty = false;
        }
    }

    /// Collects all visible meshes whose 32-bit layer mask overlaps the camera's layers.
    pub fn visible_meshes_for_camera(&self, camera_key: CameraKey) -> Vec<RenderableMesh> {
        let Some(cam) = self.cameras.get(camera_key) else {
            return Vec::new();
        };
        let cam_layers = cam.layers;
        let mut list = Vec::new();
        for &key in &self.topo_order {
            let node = &self.nodes[key];
            if !node.visible_world || (node.layers & cam_layers) == 0 {
                continue;
            }
            if let Some(mesh) = node.mesh {
                list.push(RenderableMesh {
                    node_key: key,
                    client_id: node.client_id,
                    world_matrix: node.world_matrix,
                    normal_matrix: node.normal_matrix,
                    mesh,
                });
            }
        }
        list
    }
}

fn compute_normal_matrix(world: Mat4) -> Mat4 {
    let m3 = Mat3::from_mat4(world);
    let det = m3.determinant();
    let inv_t = if det.abs() > 1e-8 {
        m3.inverse().transpose()
    } else {
        Mat3::IDENTITY
    };
    Mat4::from_mat3(inv_t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resource::{GeometryKey, MaterialKey};
    use slotmap::Key;

    #[test]
    fn nested_hierarchy_inherits_world_transforms_and_visibility() {
        let mut scene = Scene::new();
        let root = scene.create_node(1, 1, true);
        let child = scene.create_node(2, 1, true);
        let grand = scene.create_node(3, 1, true);

        scene.set_parent(child, Some(root)).unwrap();
        scene.set_parent(grand, Some(child)).unwrap();

        scene
            .set_transform(
                root,
                Transform {
                    position: Vec3::new(10.0, 0.0, 0.0),
                    rotation: Quat::from_rotation_y(std::f32::consts::FRAC_PI_2),
                    scale: Vec3::ONE,
                },
            )
            .unwrap();
        scene
            .set_transform(
                child,
                Transform {
                    position: Vec3::new(2.0, 0.0, 0.0),
                    ..Default::default()
                },
            )
            .unwrap();
        scene
            .set_transform(
                grand,
                Transform {
                    position: Vec3::new(0.0, 3.0, 0.0),
                    ..Default::default()
                },
            )
            .unwrap();

        scene.update_world_matrices();

        let grand_pos = scene.nodes[grand].world_matrix.transform_point3(Vec3::ZERO);
        assert!(
            (grand_pos - Vec3::new(10.0, 3.0, -2.0)).length() < 1e-4,
            "grand_pos={grand_pos:?}"
        );
        assert!(scene.nodes[grand].visible_world);

        scene.set_visible(root, false).unwrap();
        scene.update_world_matrices();
        assert!(!scene.nodes[child].visible_world);
        assert!(!scene.nodes[grand].visible_world);
    }

    #[test]
    fn parenting_cycle_is_rejected() {
        let mut scene = Scene::new();
        let a = scene.create_node(1, 1, true);
        let b = scene.create_node(2, 1, true);
        scene.set_parent(b, Some(a)).unwrap();

        let self_cycle = scene.set_parent(a, Some(a)).unwrap_err();
        assert_eq!(self_cycle.code(), "CYCLE_DETECTED");

        let ancestor_cycle = scene.set_parent(a, Some(b)).unwrap_err();
        assert_eq!(ancestor_cycle.code(), "CYCLE_DETECTED");
    }

    #[test]
    fn camera_layers_bitmask_filters_meshes() {
        let mut scene = Scene::new();
        let cam = scene.create_camera(CameraRecord::new_perspective(1.0, 1.0, 0.1, 100.0));
        let n1 = scene.create_node(1, 0b01, true);
        let n2 = scene.create_node(2, 0b10, true);
        let dummy_mesh = MeshAttachment {
            geometry: GeometryKey::null(),
            material: MaterialKey::null(),
            cast_shadow: true,
            receive_shadow: true,
        };
        scene.attach_mesh(n1, Some(dummy_mesh)).unwrap();
        scene.attach_mesh(n2, Some(dummy_mesh)).unwrap();
        scene.update_world_matrices();

        let visible = scene.visible_meshes_for_camera(cam);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].client_id, 1);
    }
}
