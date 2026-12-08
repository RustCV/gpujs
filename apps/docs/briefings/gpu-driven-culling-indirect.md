# GPU-Driven Rendering, Compute Frustum Culling & Zero-Copy WASM Bridge

> **Topic**: 100k+ GPU-driven instancing, Compute frustum culling, and zero-copy WASM linear memory
> **Core Source**: [instanced_pool.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/scene/instanced_pool.rs), [cull_instances.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/compute/cull_instances.wgsl), [culling.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/culling.rs), [instanced-pool.ts](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/src/scene/instanced-pool.ts)

## 1. Why Traditional `InstancedMesh` Hits a Wall at 100k Dynamic Objects

Even with traditional WebGL/WebGPU `InstancedMesh` batching, 100,000 moving objects run into **three physical bottlenecks**:

1. **CPU matrix composition wall**: Composing `Matrix4.compose(pos, quat, scale)` in JavaScript every frame consumes heavy single-threaded CPU time and uploads `64 bytes/instance` (`6.4 MB/frame`).
2. **No per-instance frustum culling**: Traditional `InstancedMesh` either disables culling (`frustumCulled = false`)—forcing the ~70% of off-screen cubes through the entire vertex shader—or runs slow per-instance culling loops on the JS main thread.
3. **Cross-boundary copy overhead**: Naive WASM bridges that invoke FFI per object or clone `Float32Array` buffers saturate memory bandwidth before the GPU even starts.

## 2. How `gpujs` Flips the Pipeline (1 Indirect Draw Call for 100k Cubes)

In [cull_instances.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/compute/cull_instances.wgsl) and [culling.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/culling.rs), visibility and draw submission move completely onto the GPU:

1. **Compact 48-byte TRS uploads (25% less bus bandwidth, zero CPU matrix math)**:
   - JavaScript writes only 12 floats (`pos + quat + scale` = `48 bytes`, three naturally 16-byte-aligned `vec4` values) without multiplying any `4×4` matrix on the CPU.
   - **Inverse-free normal matrix math**: For TRS transforms, `(R · S)^(-T) = R · diag(1/sx, 1/sy, 1/sz)`. The shader computes an exact normal matrix that handles non-uniform and negative (mirrored) scaling in roughly 12 ALU ops.
2. **Parallel 6-plane GPU frustum culling**:
   - Dispatched with `@workgroup_size(64, 1, 1)`, 100,000 instances take `1,563` workgroups and complete in **under 0.1 ms** on Apple Silicon GPUs.
   - Bounding-sphere radii scale conservatively by `max(|sx|, |sy|, |sz|)` so stretched meshes never pop out prematurely at screen edges.
3. **Atomic stream compaction + `draw_indexed_indirect`**:
   - Surviving instances execute `let slot = atomicAdd(&indirect_args.instance_count, 1u);` and pack their ID into `visible_indices[slot] = idx;`.
   - The main render pass never asks the CPU how many instances survived; it executes `pass.draw_indexed_indirect(&pool.indirect_args_buf, 0)`—**1 GPU draw call renders every visible instance directly from GPU memory**.

## 3. Zero-Copy WASM Linear Memory Views & `memory.grow()` Detachment Safety

One of the trickiest runtime failure modes in Rust + WASM browser engines involves direct linear-memory views:

- `@gpujs-org/core` accesses `WebAssembly.Memory` directly via `new Float32Array(wasmMemory.buffer, ptr, len)`, letting JavaScript write straight into Rust's `Vec<f32>` backing allocation (**zero copies, zero GC churn**).
- **The hidden hazard**: Whenever Rust grows the WASM heap (for example, `pool.reserve(200_000)` triggering `WebAssembly.Memory.grow()`), the previous `ArrayBuffer` becomes **detached (`byteLength === 0`)** and any stale cached `Float32Array` immediately throws a `TypeError`.
- **`gpujs` safeguard** (see [webgpu-renderer.ts](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/src/renderer/webgpu-renderer.ts)): Before every `writeTransforms` / `writeColors` callback, the bridge verifies `cached.buffer === wasmMemory.buffer && cached.buffer.byteLength > 0 && cached.byteOffset === ptr` and seamlessly rebinds the view if memory grew or reallocated.

## 4. Non-Blocking Ping-Pong GPU Telemetry Readback

Displaying live `Visible Instances` and `Culled Ratio` in a HUD must **never** synchronously `await mapAsync` inside the render loop (which stalls the CPU/GPU pipeline and halves FPS):

- `InstancedPoolRecord` maintains two 4-byte `MAP_READ` staging buffers (ping-pong double buffering) driven by an `Arc<AtomicU8>` state machine.
- Frame `N` copies `indirect_args.instance_count` into slot `0` and kicks off `map_async`; frame `N + 1` non-blockingly polls any ready slot, reads the visible count, and unmaps—running stall-free on both native Metal and browser WebGPU.

## 5. Next Briefing

Continue to [Declarative Render Graph, Shadows & Bloom](/briefings/render-graph-shadows-bloom) to see how shadows, MSAA, Karis Bloom, and ACES/AgX tone mapping compose cleanly around this culling pass.
