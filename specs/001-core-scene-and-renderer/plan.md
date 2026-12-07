# Technical Plan: 001 Core Scene Graph, Renderer & Dual-Target Runtime

- **Spec**: [./spec.md](./spec.md)
- **Status**: Approved
- **Milestone**: v0.1 / Week 1

---

## 1. Constitution Compliance Check
- **Spec Before Code**: Derived strictly from approved `001/spec.md`; zero code written prior to sign-off.
- **Dual-Target Parity**: All scene, math, geometry, command decoding, and `wgpu` rendering live in `gpujs-core`; platform bindings are isolated to thin `gpujs-native` (`winit` + headless) and `gpujs-wasm` (`wasm-bindgen`) crates.
- **Right-Handed Y-up + Reverse-Z**: Uses `glam::Mat4::perspective_reverse_rh` / finite Reverse-Z orthographic projection with `Depth32Float`, `CompareFunction::GreaterEqual`, clear `0.0`.
- **Zero `Rc<RefCell>` Trees**: Uses `slotmap::SlotMap` generational keys and a flat depth-sorted topology vector.
- **WGSL Alignment Safety**: Uniform structs derive `encase::ShaderType` (or verified 16-byte aligned `#[repr(C)]` with `const_assert!`).
- **Batched FFI**: Routine TS mutations serialize into a 4-byte aligned binary Command Buffer flushed once per `render()`.
- **WASM Size Budget**: Workspace `[profile.release]` enables `lto = true`, `opt-level = "z"`, `codegen-units = 1`, `panic = "abort"`, plus `wasm-opt -Oz` build script.

---

## 2. Module & File Changes

### Workspace Root
- `Cargo.toml` — Workspace manifest (`resolver = "2"`, shared dependencies, release size profile, `MIT OR Apache-2.0`).
- `package.json` — Root npm workspaces (`packages/*`, `apps/*`) compatible with `npm`, `pnpm`, and `bun`.
- `LICENSE-MIT`, `LICENSE-APACHE` — Dual license files.

### `crates/gpujs-core`
- `src/error.rs` — `GpuJsError` enum with stable error codes (`WEBGPU_UNAVAILABLE`, `ADAPTER_NOT_FOUND`, `DEVICE_LOST`, `INVALID_HANDLE`, `CYCLE_DETECTED`, `BUFFER_LAYOUT_ERROR`, `OUT_OF_BOUNDS`).
- `src/math/mod.rs` — Reverse-Z perspective & orthographic projection builders, frustum 6-plane extraction, `BoundingSphere`, `Aabb`.
- `src/geometry/mod.rs` — Unified `VertexPbr` (48-byte stride: `pos[3]`, `normal[3]`, `uv[2]`, `tangent[4]`), `GeometryData`, `MegaBuffer` (unified vertex/index GPU pool with free-list slice allocation), and 6 parametric primitive builders (`box`, `sphere`, `plane`, `cylinder`, `torus`, `fullscreen_quad`) + `from_attributes` with auto normal/tangent/bounds computation.
- `src/resource/mod.rs` — `SlotMap` registries (`NodeKey`, `CameraKey`, `GeometryKey`, `MaterialKey`, `TextureKey`, `MeshKey`), handle encoding/decoding (`u64` packed generational key for WASM safety), `PipelineCache`.
- `src/scene/mod.rs` — Flat `Scene` storing `NodeRecord { local_trs, world_mat, parent, depth, visible_self, visible_world, layers, dirty }` with cycle detection and depth-ordered linear `update_world_matrices()`.
- `src/command/mod.rs` — Binary Command Buffer reader (`Opcode: u32`, `PayloadLen: u32`, aligned payload) decoding opcodes `0x01..0x3F` into `Engine` state mutations with bounds & handle validation.
- `src/renderer/mod.rs` — `GpuContext` (`wgpu::Device`, `Queue`, `Surface` or headless texture target), Reverse-Z `Depth32Float` attachment manager, `Group 0` (`CameraUniform`) + `Group 2` (`ModelStorageBuffer`) layouts, baseline forward shader (`basic.wgsl`), and `render_scene(scene, camera)` loop.

### `crates/gpujs-native`
- `src/lib.rs` — Reusable `HeadlessRenderer` rendering to `Rgba8UnormSrgb` offscreen texture -> CPU readback -> PNG write + golden image pixel-diff comparator (`GoldenTestConfig { max_channel_diff, max_mismatched_ratio }`).
- `src/main.rs` — Interactive `winit 0.30` desktop window showcasing the Week 1 rotating Reverse-Z cube with live resize.
- `tests/golden_cube.rs` — First automated Native Headless Golden Image test (`AC-004`).

### `crates/gpujs-wasm`
- `src/lib.rs` — Thin `wasm-bindgen` exports:
  - `init_engine(canvas: HtmlCanvasElement, config_json: JsValue) -> Promise<WasmEngine>`
  - `WasmEngine::submit_commands(&mut self, bytes: &[u8]) -> Result<(), JsValue>`
  - `WasmEngine::render(&mut self, camera_handle: f64, time_sec: f32) -> Result<(), JsValue>`
  - `WasmEngine::resize(&mut self, width: u32, height: u32)`
  - `WasmEngine::dispose(&mut self)`
  - Structured `GpuJsError` JS payload (`{ code, message }`).

### `packages/gpujs` (TypeScript ESM SDK)
- `package.json`, `tsconfig.json`, `tsup.config.ts` — Zero-runtime-dependency ESM + `.d.ts` build.
- `src/errors.ts` — `GpuJsError` class & `GpuJsErrorCode` union.
- `src/core/handle.ts` — `ResourceRegistry` wrapping `FinalizationRegistry` + idempotent `dispose()` enqueueing `DESTROY_*` commands.
- `src/core/command-encoder.ts` — Growable `ArrayBuffer` / `DataView` binary command writer (4-byte aligned).
- `src/math/index.ts` — Lightweight `Vec3`, `Quat`, `Euler`, `Mat4` dirty-tracking value objects.
- `src/scene/index.ts` — `ObjectNode`, `Scene`, `Mesh`, `PerspectiveCamera`, `OrthographicCamera`.
- `src/geometry/index.ts` — `Geometry`, `BoxGeometry`, `SphereGeometry`, `PlaneGeometry`, `CylinderGeometry`, `TorusGeometry`, `FullScreenQuadGeometry`.
- `src/renderer/webgpu-renderer.ts` — `WebGPURenderer.create(canvas, options?)`, `ResizeObserver` `autoResize` + DPR clamping, `setAnimationLoop`, `render`, `onDeviceLost`, `dispose`.

### `apps/playground`
- `package.json`, `vite.config.ts`, `index.html`, `src/main.ts` — Vite + TS app shell with Demo 0 (Week 1 Reverse-Z Cube + nested hierarchy + layer toggle + DPR resize check).

### Briefings
- `docs/briefings/01-wgpu-and-reverse-z.md` — Deep-dive WebGPU/WGSL briefing for the Week 1 milestone.

---

## 3. Data Structures, Shader Layouts & Wire Contracts

### Unified Vertex Buffer Layout (`VertexPbr`, 48 bytes)
```rust
#[repr(C)]
#[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
pub struct VertexPbr {
    pub position: [f32; 3], // @location(0), offset 0
    pub normal:   [f32; 3], // @location(1), offset 12
    pub uv:       [f32; 2], // @location(2), offset 24
    pub tangent:  [f32; 4], // @location(3), offset 32 (xyz + handedness w)
}
```

### `Group 0` Frame Uniform (`encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct FrameUniform {
    pub view: glam::Mat4,
    pub proj: glam::Mat4,
    pub view_proj: glam::Mat4,
    pub inv_view_proj: glam::Mat4,
    pub camera_pos: glam::Vec4,      // xyz = world pos, w = near
    pub viewport_time: glam::Vec4,   // xy = width/height, z = time_sec, w = far
    pub frustum_planes: [glam::Vec4; 6],
}
```

### `Group 2` Object Instance Storage Entry (`encase::ShaderType`, 160 bytes)
```rust
#[derive(encase::ShaderType)]
pub struct ObjectGpuData {
    pub model: glam::Mat4,
    pub normal_matrix: glam::Mat4,   // inverse-transpose upper 3x3 padded to mat4
    pub base_color: glam::Vec4,      // RGBA multiplier
    pub user_data: glam::Vec4,       // custom shader data
    pub ids: glam::UVec4,            // x = node_id, y = instance_id, z = flags, w = material_id
}
```

### Command Buffer Opcodes Allocated for `001`
| Opcode | Name | Aligned Payload |
| :--- | :--- | :--- |
| `0x01` | `CREATE_NODE` | `client_id: u32, layers: u32, visible: u32` |
| `0x02` | `DESTROY_NODE` | `client_id: u32` |
| `0x03` | `SET_PARENT` | `child_id: u32, parent_id: u32` (`u32::MAX` = root) |
| `0x04` | `SET_TRANSFORM_TRS` | `node_id: u32, pos: [f32;3], rot: [f32;4], scale: [f32;3]` |
| `0x05` | `SET_VISIBLE` | `node_id: u32, visible: u32` |
| `0x06` | `SET_LAYERS` | `node_id: u32, layers: u32` |
| `0x10` | `CREATE_CAMERA` | `cam_id: u32, kind: u32 (0=persp,1=ortho), layers: u32, params: [f32;6]` |
| `0x11` | `UPDATE_CAMERA` | `cam_id: u32, kind: u32, layers: u32, params: [f32;6]` |
| `0x12` | `DESTROY_CAMERA` | `cam_id: u32` |
| `0x20` | `CREATE_GEOMETRY` | `geo_id: u32, vert_count: u32, idx_count: u32, verts[], indices[]` |
| `0x21` | `DESTROY_GEOMETRY` | `geo_id: u32` |
| `0x22` | `ATTACH_MESH` | `node_id: u32, geo_id: u32, mat_id: u32, flags: u32` |
| `0x23` | `DETACH_MESH` | `node_id: u32` |
| `0x32` | `CREATE_BASIC_MATERIAL` | `mat_id: u32, color: [f32;4], cull_mode: u32` |
| `0x36` | `DESTROY_MATERIAL` | `mat_id: u32` |

*(Client-assigned monotonic `u32` IDs map to internal `SlotMap` keys inside `gpujs-core::command::IdTable`, avoiding synchronous WASM round-trips on `new Mesh()` or `new ObjectNode()`!)*

---

## 4. Key Algorithms & Control Flow
1. **Zero-Roundtrip Creation**: TS allocates a monotonic `u32` ID synchronously (`nextId++`), queues `CREATE_*` into the Command Encoder, and registers the wrapper with `FinalizationRegistry`. Zero WASM calls occur until `renderer.render()`.
2. **Flat Topological Update**: On `SET_PARENT`, Rust validates no cycle exists and updates subtree depths, marking `topology_dirty = true`. Before rendering, if `topology_dirty`, active nodes are bucket-sorted by `depth` (`0..max_depth`), then updated in a single linear forward pass (`world = parent.world * local`, `visible_world = parent.visible_world && visible_self`).
3. **Zero-Size Guard**: If `surface_width == 0 || surface_height == 0`, `render()` flushes queued commands (keeping scene state fresh) and returns `Ok(())` without acquiring a swapchain texture.
4. **Device Lost Propagation**: `wgpu::Device::set_device_lost_callback` invokes the JS callback via `js_sys::Function`, surfacing `GpuJsError(DEVICE_LOST)`.

---

## 5. Verification & Test Strategy
- **Rust Unit Tests (`cargo test -p gpujs-core`)**:
  - Reverse-Z perspective & orthographic projection tests (`z_near -> 1.0`, `z_far -> 0.0`, precision at `near=0.05, far=50000`).
  - Scene hierarchy world transform, cycle rejection (`CYCLE_DETECTED`), `visible` inheritance, and `layers` bitmask filtering.
  - All 6 primitive geometry builders (vertex/index validity, unit normals, tangent handedness, bounding sphere accuracy).
  - Binary Command Buffer encode/decode round-trip, malformed/truncated stream rejection, use-after-dispose handling.
- **Native Golden Image Test (`cargo test -p gpujs-native`)**:
  - Headless render of rotating multi-face cube + nested child cube at `512x512` compared against golden baseline PNG.
- **WASM & Frontend Verification**:
  - `wasm-pack build crates/gpujs-wasm --target web --release` + `wasm-opt -Oz` + gzip size print (`< 500 KB`).
  - TypeScript `tsc --noEmit` + Vite production build under `npm` (and verified compatible with `pnpm`/`bun`).
  - Manual visual check in browser Playground (`AC-001`–`AC-006`).
