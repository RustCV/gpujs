# Technical Plan: 003 GPU-Driven Instancing, Compute Culling & Benchmark Suite

- **Spec**: [./spec.md](./spec.md)
- **Status**: Approved
- **Milestone**: v0.1 / Week 3

---

## 1. Constitution Compliance Check
- **GPU-Driven First**: Compute Shader assembles TRS transforms into world/normal matrices, performs sphere-vs-frustum culling, atomically populates `DrawIndexedIndirectArgs`, and emits `VisibleInstanceIndices` for a single `draw_indexed_indirect` call per pool.
- **Zero-Copy FFI**: `InstancedPool` owns contiguous Rust `Vec<f32>`/`Vec<u32>` buffers exposed to JS via direct WASM linear memory `Float32Array` / `Uint32Array` views with automatic detached-buffer re-acquisition after `memory.grow()`.
- **Non-Blocking Readback**: GPU visible instance counts are read back via double-buffered `MAP_READ` staging buffers + `map_async`, never blocking the render loop.
- **Throughput Budget**: Designed for `>= 60 FPS` at 100,000 dynamic PBR instances in TRS mode (only 48 bytes/instance CPU->GPU dirty upload vs 64 bytes Mat4).

---

## 2. Module & File Changes

### `crates/gpujs-core`
- `src/scene/instanced_pool.rs` — `InstancedPoolRecord` owning:
  - CPU staging arrays (aligned for direct WASM memory pointer exposure):
    - `transforms: Vec<f32>` (TRS mode: 12 floats / 48 bytes per instance `[px, py, pz, flags_bits, qx, qy, qz, qw, sx, sy, sz, pad]`; Mat4 mode: 16 floats / 64 bytes per instance)
    - `colors: Vec<f32>` (4 floats / 16 bytes RGBA per instance)
    - `user_data: Vec<f32>` (4 floats / 16 bytes per instance)
  - Dirty range tracker (`DirtyRangeTracker`) coalescing overlapping `[start, end)` intervals for minimal `queue.write_buffer` uploads.
  - Explicit `reserve(new_capacity)` reallocating CPU vectors and GPU storage buffers while copying `[0..active_count)` seamlessly.
  - GPU Buffers: `raw_transform_buf`, `color_buf`, `user_data_buf`, `assembled_gpu_data_buf` (`ObjectGpuData[]`), `visible_indices_buf` (`u32[]`), `indirect_args_buf` (`DrawIndexedIndirectArgs`, 20 bytes), and double-buffered `stats_readback_bufs: [wgpu::Buffer; 2]`.
- `src/shaders/compute/cull_instances.wgsl` — Workgroup size `64`:
  1. Early-out if `idx >= params.active_count` or `(flags & VISIBLE_BIT) == 0`.
  2. Assemble `model: mat4x4<f32>` & `normal_mat: mat4x4<f32>` from TRS (handling negative-scale determinant / inverse-transpose cleanly) OR copy Mat4 directly.
  3. Compute world bounding sphere: `world_center = (model * vec4(local_sphere.xyz, 1.0)).xyz`, `world_radius = local_sphere.w * max(|sx|, max(|sy|, |sz|))`.
  4. If `params.culling_enabled != 0u`, test `dot(plane.xyz, world_center) + plane.w < -world_radius` against all 6 normalized frustum planes (using frozen camera planes if `freeze_culling` is enabled).
  5. Write `ObjectGpuData` into `assembled_gpu_data_buf[idx]` (with `ids = vec4(pool_node_id, idx, flags, mat_id)`).
  6. Atomically increment `indirect.instance_count` and store `visible_indices[slot] = idx`.
- `src/renderer/culling.rs` — `CullingPass` resetting `indirect_args` (`index_count`, `instance_count = 0`, `first_index`, `base_vertex`, `first_instance = 0`), dispatching `ceil(active_count / 64)` workgroups (skipping if `active_count == 0`), scheduling non-blocking copy to the alternating staging buffer, and polling completed async maps to update `FrameStats`.
- `src/renderer/debug_overlay.rs` — Lightweight line-list wireframe renderer drawing the frozen camera frustum (12 edges derived from `inv_view_proj` NDC corners in Reverse-Z `[0, 1]`) when `freezeCullingFrustum` is active.
- `src/shaders/pbr.wgsl` — Update vertex shader to index `objects[visible_indices[in_instance_index]]` uniformly for both standard draws and indirect instanced draws.

### `crates/gpujs-wasm` & `packages/gpujs`
- Opcodes `0x50..0x55` (`CREATE_INSTANCED_POOL`, `RESERVE_INSTANCED_POOL`, `SET_POOL_COUNT`, `MARK_POOL_DIRTY_RANGE`, `SET_POOL_FLAGS`, `DESTROY_INSTANCED_POOL`) and `0x61 SET_FREEZE_CULLING`.
- WASM pointer accessors for zero-copy views:
  - `get_pool_transform_ptr(pool_id: u32) -> *mut f32` (+ `len`)
  - `get_pool_color_ptr(pool_id: u32) -> *mut f32`
  - `get_pool_userdata_ptr(pool_id: u32) -> *mut f32`
  - `get_frame_stats_json() -> JsValue`
- TS SDK `InstancedPool` class:
  - `writeTransforms(fn: (view: Float32Array, count: number, stride: number) => void)` — checks `view.buffer.byteLength === 0`, automatically re-binds from `wasm.memory.buffer` + pointer if detached!
  - `writeColors(...)`, `writeUserData(...)`, `setInstanceVisible(index, visible)`, `markDirtyRange(start, count)`, `reserve(newCapacity)`, `setCount(count)`.
  - `renderer.getFrameStats()` and `renderer.setFreezeCullingFrustum(enabled)`.
- Playground Demos 2 & 3:
  - **Demo 2**: 100,000 rotating PBR cubes with real-time `gpuCulling` toggle, `Freeze Frustum` debug camera mode (with wireframe frustum overlay), instance count slider (`10k / 50k / 100k`), and live telemetry HUD.
  - **Demo 3**: Fair side-by-side Benchmark switching cleanly between `gpujs (100k TRS GPU Culling)`, `Three.js (WebGLRenderer InstancedMesh)`, and `Three.js (WebGPURenderer InstancedMesh)` running the exact same orbital wave equation, lighting, material, and FPS / 1% Low / frame-time chart.
- Briefing: `docs/briefings/03-gpu-driven-culling-indirect.md`.

---

## 3. Data Structures, Shader Layouts & Wire Contracts

### `DrawIndexedIndirectArgs` (20 bytes, matches WebGPU spec)
```rust
#[repr(C)]
#[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
pub struct DrawIndexedIndirectArgs {
    pub index_count: u32,
    pub instance_count: u32,
    pub first_index: u32,
    pub base_vertex: i32,
    pub first_instance: u32,
}
```

### Compact TRS Instance Record (48 bytes, 12 `f32`, 16-byte aligned)
```text
Float 0..3 : pos.x, pos.y, pos.z, bitcast<f32>(flags)   // bit 0 = visible
Float 4..7 : quat.x, quat.y, quat.z, quat.w
Float 8..11: scale.x, scale.y, scale.z, _pad
```

### `CullParamsUniform` (`encase::ShaderType`)
```rust
#[derive(encase::ShaderType)]
pub struct CullParamsUniform {
    pub frustum_planes: [glam::Vec4; 6],
    pub local_bounding_sphere: glam::Vec4, // xyz = center, w = radius
    pub counts_and_flags: glam::UVec4,     // x = active_count, y = culling_enabled, z = transform_mode (0=TRS,1=Mat4), w = pool_node_id
    pub material_id_pad: glam::UVec4,      // x = material_id
}
```

---

## 4. Key Algorithms & Control Flow
1. **Dirty Range Coalescing**: `DirtyRangeTracker` sorts and merges overlapping `[start, end)` spans before uploading; if total dirty span exceeds 75% of active buffer, coalesces into a single `queue.write_buffer` call to minimize WebGPU queue overhead.
2. **Negative-Scale Safe Normal Matrix**: In `cull_instances.wgsl`, for TRS mode, compute `inv_scale = vec3(1.0 / sx, 1.0 / sy, 1.0 / sz)` (clamping near-zero scale safely) and assemble `normal_mat = R * diag(inv_scale)` — mathematically exact inverse-transpose in 12 ALU ops with zero 3x3 matrix inversion! For Mat4 mode, compute analytic 3x3 cofactor/adjugate.
3. **Double-Buffered Non-Blocking Stats Readback**: Frame `N` copies `indirect_args_buf[4..8]` (`instance_count`) into `stats_readback_bufs[N % 2]`. Frame `N + 1` checks if `stats_readback_bufs[(N + 1) % 2]` has completed its `map_async`, reads the `u32`, unmaps it, and refreshes `visibleInstances`. Zero GPU pipeline stalls.
4. **Fair Benchmark Protocol**: Both `gpujs` and Three.js receive identical seeded initial positions (`Mulberry32` PRNG), identical `BoxGeometry(0.5, 0.5, 0.5)`, identical directional + hemisphere/IBL lighting, identical per-frame sinusoidal wave transform update, and identical viewport dimensions.

---

## 5. Verification & Test Strategy
- **Rust Unit Tests (`cargo test -p gpujs-core`)**:
  - `DirtyRangeTracker` coalescing, clamping, and out-of-bounds rejection (`OUT_OF_BOUNDS`).
  - `InstancedPool` `reserve()` data preservation and active count boundary (`0`, `capacity`).
  - Frustum plane extraction & sphere culling math (including non-uniform and negative scales).
- **Native Golden Image Tests (`cargo test -p gpujs-native`)**:
  - `tests/golden_instancing.rs`: Render 10,000 instanced PBR cubes with `gpuCulling = true` and `gpuCulling = false`, asserting pixel-identical output inside the frustum (`AC-005`) and verifying `visibleInstances < 10_000` when zoomed in.
- **WASM Memory-Growth Stress Test**:
  - Automated Playwright/unit harness allocating large buffers to force `WebAssembly.Memory.grow()` between frames and verifying `pool.writeTransforms()` transparently re-binds without throwing detached `ArrayBuffer` errors (`NFR-003`).
- **Browser Playground Benchmarks**:
  - Verify Demo 2 hits `>= 60 FPS` at 100,000 cubes with `drawCalls == 1` (`AC-001`) and Freeze-Frustum visually reveals culled volumes (`AC-002`).
  - Verify Demo 3 cleanly runs `gpujs`, Three.js WebGL, and Three.js WebGPU presets (`AC-004`).
