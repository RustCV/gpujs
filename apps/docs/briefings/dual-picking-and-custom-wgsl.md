# Dual-Track Picking (SAH BVH + GPU ID-Buffer), Custom WGSL & OrbitControls

> **Topic**: Dual-track picking (CPU SAH BVH + GPU ID-Buffer), dual-mode Custom WGSL shaders, and damped `OrbitControls`
> **Audience**: Developers building precision 3D interaction workflows and safe user-authored WGSL shader pipelines.

## 1. Why a Dual-Track Picking Architecture (CPU SAH BVH vs. GPU ID-Buffer)?

No single picking algorithm excels at both sub-millimeter CAD triangle inspection and 100k-instance marquee box selection:

| Dimension | CPU Track (`Scene::raycast` + SAH BVH) | GPU Track (`renderer.pick` / `pickRect`) |
| --- | --- | --- |
| **Complexity** | `O(log N)` local-space bounding-box pruning | `O(1)` pixel readback (independent of instance count) |
| **Returned Data** | Exact triangle index, barycentric normal & UV, world hit point | `(nodeId, instanceId)` + Reverse-Z reconstructed `worldPosition` |
| **Sync / Async** | Fully synchronous (`< 0.5 ms` on 50k triangles) | Async Promise (built-in FIFO queue prevents staging buffer races) |
| **Best Fit** | CAD snapping, surface decals, precise hover normals, ray occlusion | 100k `InstancedPool` click picking, Shift+Drag marquee box selection |

## 2. CPU Track: Flat 32-Byte SAH BVH & Lazy Per-Geometry Caching

In [bvh.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/math/bvh.rs) and [raycast.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/scene/raycast.rs):

1. **Cache-friendly 32-byte flat nodes (`BvhNode`)**:
   - Instead of pointer-chasing `Box<Node>` trees, all nodes live contiguously in a `Vec<BvhNode>` at 32 bytes each (`min: [f32; 3]`, `left_or_first: u32`, `max: [f32; 3]`, `tri_count: u32`)—fitting two nodes per 64-byte CPU cache line.
2. **8-Bin Surface Area Heuristic (SAH)**:
   - Evaluating 8 split bins along the longest axis minimizes surface-area cost `C = A_L · N_L + A_R · N_R`, cutting triangle intersection tests by 2×–4× compared to midpoint splitting on uneven CAD and glTF meshes.
   - Traversal pushes the **near child first** and tightens `t_max` immediately upon hitting a closer triangle to prune farther subtrees.
3. **Lazy per-geometry cache**:
   - Meshes that are never raycast incur zero BVH build time or RAM. Only when a ray passes a node's world AABB does Rust construct and cache the local-space BVH keyed by `GeometryId` (shared automatically across every `Mesh` reusing that geometry).
   - World-space normals transform via the inverse transpose (`inverse().transpose()`) of the model matrix so non-uniform scaling preserves exact surface orthogonality.

## 3. GPU Track: `Rgba32Uint` Depth Bit-Packing & Borrow-Safe Async Readback

In [picking.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/picking.wgsl) and [picking.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/picking.rs), `gpujs` resolves a subtle cross-platform WebGPU constraint:

1. **Bypassing Chrome Dawn's `Depth32Float` copy restriction**:
   - Core WebGPU forbids calling `copy_texture_to_buffer` directly on a `Depth32Float` attachment.
   - `gpujs` packs picking outputs into a single **`Rgba32Uint`** render target (16 bytes/pixel):
     - `.r = node_id` (`pool_id` for an `InstancedPool`)
     - `.g = instance_id` (`0` for regular meshes; original pre-cull logical `instance_id` for instanced pools)
     - `.b = bitcast<u32>(in.clip_position.z)` (packs the exact IEEE-754 Reverse-Z fragment depth bits straight into the unsigned integer channel)
     - `.a = 0u`
   - That satisfies Chrome Dawn 100% and fetches both **ID + Reverse-Z depth** in a **single** `copy_texture_to_buffer` transfer.
2. **256-byte row alignment & marquee deduplication**:
   - WebGPU requires `bytes_per_row` to align to `256` bytes (`wgpu::COPY_BYTES_PER_ROW_ALIGNMENT`). Both single-pixel `1×1` and marquee `w×h` queries share `aligned_bytes_per_row(w * 16)`, deduplicating hits via `HashSet<(u32, u32)>` while filtering out background `(0, 0)`.
3. **Zero-borrow-conflict WASM async readbacks**:
   - In `wasm-bindgen`, an `async fn pick_async(&mut self, ...)` that holds `&mut self` across an `.await` crashes with `recursive use of an object detected` as soon as `requestAnimationFrame` invokes `wasm.render()`.
   - In [crates/gpujs-wasm/src/lib.rs](https://github.com/mojing-org/gpujs/blob/main/crates/gpujs-wasm/src/lib.rs), `pick_async` and `pick_rect_async` **synchronously return `js_sys::Promise`**: they encode and submit the picking pass, release `&mut self` immediately, and move only the owned `staging: wgpu::Buffer` into `wasm_bindgen_futures::future_to_promise(...)` to await `map_async`.

## 4. Dual-Mode `CustomShaderMaterial` & Non-Destructive Error Isolation

In [custom_material.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/resource/custom_material.rs), shader authors can pick between two levels of abstraction:

1. **Raw WGSL Mode (`mode: 'raw'`)**:
   - Automatically injects `FrameUniforms` (`@group(0)`), `ObjectUniforms` + `visible_indices` (`@group(1)`), and a `custom: array<vec4<f32>, 16>` dynamic uniform block (`@group(2)`).
   - You write only `vs_main` and `fs_main` (for example, a Fresnel hologram sphere) while inheriting the full HDR Render Graph (4× MSAA, Bloom, and ACES/AgX).
2. **PBR Hook Mode (`mode: 'pbr-hook'`)**:
   - Keep full Cook-Torrance BRDF, HDR IBL, and PCF shadows untouched while overriding just two concise functions:
     - `fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32>` for local-space vertex displacement (waves, foliage wind, morphs).
     - `fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput` for modifying `base_color`, `metallic`, `roughness`, or `emissive`.
   - **Synchronized displaced shadows**: When compiling a `pbr-hook` material, the engine also compiles a dedicated shadow-depth pipeline (`compose_pbr_hook_shadow_wgsl`) with the exact same `hook_vertex`, so animated waves cast live rippling soft shadows onto the ground.
3. **Non-destructive error scopes (`push_error_scope`)**:
   - Compiling user WGSL wraps pipeline creation in `device.push_error_scope(wgpu::ErrorFilter::Validation)`, awaits `.pop().await`, extracts line numbers, and surfaces a structured `GpuJsError('SHADER_COMPILATION_ERROR')`.
   - Broken shaders never spam uncaught console validation errors and never disrupt the existing 60 FPS scene.

## 5. Zero-Dependency Damped `OrbitControls`

[orbit-controls.ts](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/src/controls/orbit-controls.ts) implements spherical coordinates (`radius`, `theta`, `phi`) in pure TypeScript:

- Left-drag orbit (polar angle clamped to `[0.01, π - 0.01]` to avoid gimbal lock), right-drag / Shift+left-drag screen-space pan, logarithmic wheel zoom, and two-finger touch pinch/pan.
- Frame-rate-independent exponential damping (`1 - exp(-dampingFactor * 60 * dt)`) keeps camera feel identical on 60 Hz, 120 Hz, and 144 Hz displays.
- Clean `dispose()` tears down every `canvas` and `window` listener to eliminate SPA memory leaks.

## 6. Next Briefing

Continue to [WASM Size Budgeting & Multi-Package-Manager Distribution](/briefings/wasm-perf-and-release) for the complete binary-size audit and release-packaging walkthrough.
