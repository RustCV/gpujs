# Technical Plan: 005 Dual-Track Picking, Custom WGSL Materials & OrbitControls

- **Spec**: [./spec.md](./spec.md)
- **Status**: Approved
- **Milestone**: v0.1 / Week 5 (+ Week 6 v0.1 Release Hardening)

---

## 1. Constitution Compliance Check
- **O(1) Massive Picking**: GPU ID-Buffer picking renders standard meshes + GPU-culled `InstancedPool` instances into an on-demand offscreen `Rg32Uint` + `Depth32Float` target, reading back only the requested `1x1` pixel or `w x h` marquee rect asynchronously (`<= 2` frames latency, independent of 100k+ instance count).
- **Non-Destructive Shader Validation**: Custom WGSL compilation runs inside `wgpu::Device::push_error_scope(ErrorFilter::Validation)` + `pop_error_scope()`, surfacing structured `SHADER_COMPILATION_ERROR` with WGSL line numbers without crashing or invalidating existing scene pipelines.
- **Zero-Runtime-Dependency TS SDK**: `OrbitControls` is implemented natively in TypeScript using standard Pointer & Wheel DOM events with zero external packages.
- **Dual-Target Parity**: CPU BVH, GPU picking pass, and dual-mode Custom WGSL pipelines work identically on Native Metal and WebGPU/WASM.

---

## 2. Module & File Changes

### `crates/gpujs-core`
- `src/math/bvh.rs` — Flat cache-friendly **CPU BVH** (`BvhNode { aabb_min, aabb_max, left_or_first_tri, tri_count }`) built lazily per `GeometryData` using binned Surface Area Heuristic (SAH, 8 bins) + Möller–Trumbore ray-triangle intersection returning barycentric `(u, v)` for exact interpolated normal and UV.
- `src/scene/raycast.rs` — `Scene::raycast(ray, RaycastOptions { layers, max_distance, include_hidden })`:
  1. Broad-phase world AABB check across visible matching-layer meshes.
  2. Transform ray into local mesh space (`world_mat.inverse()`), traverse cached geometry BVH, transform hit point & normal back to world space, and sort ascending by world distance.
- `src/renderer/picking.rs` — `GpuPickingPass`:
  - Lazily allocated offscreen attachments matching viewport size: `id_tex` (`Rg32Uint`, cleared to `[0, 0]`, where `r = node_id` (1-based, 0=background), `g = instance_id`) and `depth_tex` (`Depth32Float`, Reverse-Z).
  - `src/shaders/picking.wgsl`: minimal vertex/fragment shader writing `vec2<u32>(obj.ids.x, obj.ids.y)` (supports both standard meshes and GPU-culled `InstancedPool` indirect draws, plus PBR-Hook custom vertex displacement when present).
  - Single-pixel `pick(x, y)`: renders picking pass (or reuses cached picking frame if scene/camera unchanged this frame!), copies `1x1` pixel of `id_tex` (8 bytes, padded to 256-byte row pitch) and `1x1` pixel of `depth_tex` (4 bytes, padded to 256-byte row pitch) to staging buffers, asynchronously maps and reconstructs `worldPosition` via `inv_view_proj * vec4(ndc_x, ndc_y, depth_z, 1.0)`.
  - Marquee `pick_rect(x, y, w, h)`: clamps rect to viewport, computes WebGPU-compliant `bytes_per_row = align_up(w * 8, 256)`, copies `w x h` region of `id_tex`, strips row padding in Rust, deduplicates `(node_id, instance_id)` via `HashSet<(u32, u32)>`, and returns unique hits.
  - Serializes overlapping in-flight pick requests via an internal async FIFO queue (`PickQueue`) preventing `Buffer is already mapped` panics.
- `src/resource/custom_material.rs` — Dual-mode `CustomShaderMaterial`:
  - **Raw WGSL Mode**: Prepends standard `Group 0` (`FrameUniform`) + `Group 2` (`ObjectGpuData` & `VisibleIndices`) + user `Group 1` (`CustomUniforms` buffer + up to 4 optional custom textures/samplers) declarations, compiles user `@vertex` + `@fragment` WGSL inside `push_error_scope(Validation)`.
  - **PBR Hook Mode**: Splices user `hook_vertex(in_pos, in_normal, in_uv, time, custom) -> HookVertexOut` and/or `hook_fragment(in_pbr, world_pos, uv, time, custom) -> HookFragmentOut` into `pbr.wgsl` AND into `shadow_depth.wgsl` (when `vertexHookWgsl` is provided) so displaced silhouettes cast matching shadows!
  - Preserves previous valid pipeline/material on compilation failure and returns structured `GpuJsError(SHADER_COMPILATION_ERROR { message, line })`.

### `crates/gpujs-wasm` & `packages/gpujs`
- Opcodes `0x35 CREATE_CUSTOM_MATERIAL`, `0x37 UPDATE_CUSTOM_UNIFORM`.
- WASM exports:
  - `raycast_sync(ox, oy, oz, dx, dy, dz, layers, max_dist) -> JsValue`
  - `pick_async(x: u32, y: u32) -> Promise<JsValue>`
  - `pick_rect_async(x: u32, y: u32, w: u32, h: u32) -> Promise<JsValue>`
  - `create_custom_material_async(mat_id: u32, desc_json: JsValue) -> Promise<void>` (async so `pop_error_scope()` returns structured WGSL diagnostics as a clean rejected `GpuJsError(SHADER_COMPILATION_ERROR)`!).
- TS SDK:
  - `scene.raycast(ray, options?)`, `camera.screenPointToRay(x, y, viewportWidth, viewportHeight)`.
  - `renderer.pick(x, y)` and `renderer.pickRect(x, y, w, h)`.
  - `CustomShaderMaterial` (`mode: 'raw' | 'pbr-hook'`, typed `setUniform(name, number | Float32Array | number[])`).
  - `OrbitControls` (`packages/gpujs/src/controls/orbit-controls.ts`) with pointer/wheel/touch damping, polar & distance limits, `setTarget`, `update(dt)`, `dispose()`.
- Playground Demos 4 & 5:
  - **Demo 4**: 100k dynamic cubes with hover/click GPU `pick()` highlight + Shift-drag visual marquee `pickRect()` selection + hero `DamagedHelmet.glb` CPU BVH `raycast()` live normal arrow indicator.
  - **Demo 5**: Split showcase with Raw WGSL holographic energy sphere alongside PBR-Hook animated vertex-wave metallic wave surface reflecting HDR IBL and casting real-time soft shadows + live WGSL code editor pane demonstrating non-destructive error diagnostics.
- Briefings:
  - `docs/briefings/05-dual-picking-and-custom-wgsl.md`
  - `docs/briefings/06-wasm-perf-and-release.md` (Week 6 final optimization & release hardening pass).

---

## 3. Data Structures, Shader Layouts & Wire Contracts

### GPU Picking Target & Readback Alignment
```rust
pub const COPY_BYTES_PER_ROW_ALIGNMENT: u32 = 256;

#[inline]
pub fn aligned_bytes_per_row(width: u32, bytes_per_pixel: u32) -> u32 {
    let unaligned = width * bytes_per_pixel;
    (unaligned + COPY_BYTES_PER_ROW_ALIGNMENT - 1) & !(COPY_BYTES_PER_ROW_ALIGNMENT - 1)
}
```
- `id_tex`: `wgpu::TextureFormat::Rg32Uint` (`8` bytes/pixel: `r = node_id`, `g = instance_id`).
- `depth_tex`: `wgpu::TextureFormat::Depth32Float` (`4` bytes/pixel, Reverse-Z).

### PBR Hook WGSL Contract (`mode: 'pbr-hook'`)
```wgsl
struct PbrHookVertexInput {
    position: vec3<f32>,
    normal: vec3<f32>,
    uv: vec2<f32>,
    instance_id: u32,
    time: f32,
};

struct PbrHookFragmentInput {
    base_color: vec4<f32>,
    metallic: f32,
    roughness: f32,
    emissive: vec3<f32>,
    world_pos: vec3<f32>,
    world_normal: vec3<f32>,
    uv: vec2<f32>,
    time: f32,
};
```
User provides `fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32>` (position offset) and/or `fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput` (mutated PBR surface properties).

---

## 4. Key Algorithms & Control Flow
1. **World Position Reconstruction from Reverse-Z Pick Depth**:
   ```rust
   let ndc_x = (x as f32 + 0.5) / width as f32 * 2.0 - 1.0;
   let ndc_y = 1.0 - (y as f32 + 0.5) / height as f32 * 2.0; // flip Y for WebGPU top-left origin
   let clip = glam::Vec4::new(ndc_x, ndc_y, depth_z, 1.0);
   let world_h = camera.inv_view_proj * clip;
   let world_pos = world_h.truncate() / world_h.w;
   ```
2. **Pick Request Serialization**: `PickQueue` ensures at most one active staging buffer mapping at any time; concurrent `renderer.pick()` / `pickRect()` calls await the previous readback completion before scheduling their own copy + `map_async`, guaranteeing zero `Buffer is already mapped` errors.
3. **Non-Destructive WGSL Compilation**: Wrap `device.create_shader_module` and `device.create_render_pipeline` in `device.push_error_scope(ErrorFilter::Validation)`. Await `device.pop_error_scope()`. If `Some(wgpu::Error::Validation { description, .. })`, parse line number if present, return `Err(GpuJsError::ShaderCompilation { message, line })`, and leave the existing material registry completely untouched.
4. **Week 6 v0.1 Release Hardening**: Audit all crate dependencies (`cargo tree`, `twiggy` on `.wasm`), trim unused image codecs/features if `.wasm` gzip approaches 500 KB, run full 5-Demo Playground + Golden Image suite + `npm`/`pnpm`/`bun` matrix verification.

---

## 5. Verification & Test Strategy
- **Rust Unit Tests (`cargo test -p gpujs-core`)**:
  - SAH BVH construction + Möller–Trumbore intersection accuracy (hit point, normal, UV, back-face, maxDistance, layer filtering) + 50k-triangle benchmark (`< 0.5 ms` per ray, `NFR-002`).
  - `aligned_bytes_per_row` & padded buffer row-stripping + deduplication tests.
  - Reverse-Z `worldPosition` unprojection accuracy test (`< 1e-4` error).
- **Native Headless Tests (`cargo test -p gpujs-native`)**:
  - `tests/golden_custom_wgsl.rs`: Renders Raw WGSL hologram + PBR-Hook displaced metallic wave with IBL and matching shadow silhouette (`AC-003`, `AC-005`).
  - `tests/gpu_picking.rs`: Headless GPU `pick(x, y)` and `pick_rect(x, y, w, h)` verifying exact `(nodeId, instanceId)` hits, `worldPosition`, out-of-bounds clamping, and broken WGSL non-destructive error handling (`AC-004`).
- **Browser & Final v0.1 DoD Verification**:
  - Demo 4 (100k `pick()` + `pickRect()` + `DamagedHelmet` CPU BVH normal indicator) & Demo 5 (Raw WGSL + PBR-Hook + live broken-shader error recovery).
  - Final v0.1 DoD Gate: 5 Demos green, Golden Image tests green, `.wasm` gzip `< 500 KB`, `npm`/`pnpm`/`bun` builds green, all 6 briefings published.
