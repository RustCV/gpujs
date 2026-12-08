# wgpu Resource Model & Reverse-Z Depth System

> **Topic**: Core scene graph, renderer foundation, and Reverse-Z depth precision
> **Audience**: Rust and graphics developers looking straight at modern WebGPU architecture and real source mappings inside `gpujs`.

## 1. Why Modern Engines Use Reverse-Z (Instead of OpenGL `[-1, 1]`)

In traditional WebGL / OpenGL NDC, clip-space depth maps the near plane to `-1.0` (stored as `0.0` in the depth buffer) and the far plane to `+1.0` (stored as `1.0`). That produces a well-known floating-point precision trap:

- Perspective depth varies as `1 / z`, packing **almost every distant surface into `[0.99, 1.0]`**.
- IEEE-754 `f32` mantissa precision is **coarsest near `1.0`** and **exponentially dense near `0.0`**. Stacking those two non-linearities guarantees distant Z-fighting in large CAD, geospatial, or outdoor scenes.

**How `gpujs` solves it with Reverse-Z** (see [crates/mojing-core/src/math/mod.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/math/mod.rs)):

- Maps the near plane to `1.0` and the far plane to `0.0` (naturally supporting `far = f32::INFINITY` as well).
- The `1 / z` far-distance compression lands directly on the exponentially dense `f32` region near `0.0`—**canceling out the non-linearity for nearly uniform precision across the entire frustum**.
- Matching GPU pipeline state (see [crates/mojing-core/src/renderer/mod.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/mod.rs)):
  1. Depth texture format: `wgpu::TextureFormat::Depth32Float` (never integer `Depth24Plus`, which lacks floating-point exponent density near `0.0`).
  2. Depth compare op: `CompareFunction::GreaterEqual` (closer objects have **larger** depth values).
  3. Clear value per frame: `LoadOp::Clear(0.0)` (the farthest background depth is `0.0`).

## 2. The `wgpu` Object Model (Through a Rust Ownership Lens)

| `wgpu` Object | Responsibility & Cost | Production Pattern in `gpujs` |
| :--- | :--- | :--- |
| **`Instance / Adapter`** | Enumerates physical GPUs (Metal / Vulkan / DX12 / browser WebGPU) | Acquired asynchronously once at startup |
| **`Device`** | Logical GPU factory for Buffers, Textures, Pipelines, and BindGroups | Thread-safe (`Arc` internally); drives async readbacks via `device.poll(...)` |
| **`Queue`** | Command submission and upload channel (`write_buffer`, `submit`, `present`) | Presents swapchain frames via `queue.present(surface_texture)` |
| **`RenderPipeline`** | **Very expensive** (compiles WGSL to MSL/SPIR-V/DXIL and bakes blend/cull/depth state) | Never recreated per frame; cached by `PipelineKey` in `Engine::pipeline_cache` |
| **`BindGroup`** | Binds concrete buffers/textures to WGSL `@group(N) @binding(M)` slots | Strictly tiered by **update frequency** to avoid per-object rebinding |

### Three-Tier BindGroup Frequency Hierarchy

```wgsl
@group(0) @binding(0) var<uniform> frame: FrameUniform;                 // Updated once per frame (camera/frustum/time)
// @group(1) reserved for Per-Material bindings (PBR textures & material parameters)
@group(2) @binding(0) var<storage, read> objects: array<ObjectGpuData>; // Contiguous object pool
@group(2) @binding(1) var<storage, read> visible_indices: array<u32>;   // Visible indirection table
```

**Architectural payoff**: Even when drawing a handful of cubes, the core shaders read `objects[visible_indices[in.instance_index]]` from day one—so plugging in **Compute Shader frustum culling + `draw_indexed_indirect`** requires zero changes to the main rendering shader's addressing model.

## 3. WGSL Uniform Alignment Invariants in Practice

WGSL enforces strict `std140`-style alignment for `uniform` address spaces:

- `vec3<f32>` requires **16-byte alignment** (not 12 bytes).
- `array<T, N>` elements in a `uniform` buffer must have a stride that is a **multiple of 16 bytes**.

**`gpujs`'s zero-overhead solution** (see [crates/mojing-core/src/renderer/mod.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/mod.rs)):

- Every GPU-shared struct uses exclusively 16-byte naturally aligned fields (`[[f32; 4]; 4]`, `[f32; 4]`, `[u32; 4]`) and avoids `vec3` in host-shared layouts.
- Paired with `#[repr(C)]`, `bytemuck::Pod`, and compile-time `const _: () = { assert!(size_of::<...>() == ...); assert!(offset_of!(...) == ...); };` checks:
  - **Zero heap allocation**: Upload directly via `bytemuck::bytes_of(&frame_uniform)` every frame.
  - **Compile-time safety**: Any accidental field-offset drift fails compilation immediately instead of causing silent black frames.

## 4. Zero-Roundtrip JS ↔ WASM Command Batching

In [packages/gpujs/src/renderer/webgpu-renderer.ts](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/src/renderer/webgpu-renderer.ts):

- Calling `new Mesh()`, `node.position.set(x, y, z)`, or `node.add(child)` triggers **0 WASM FFI calls**.
- TypeScript allocates monotonically increasing `u32` client IDs synchronously and serializes all dirty mutations into a compact 4-byte-aligned binary `CommandEncoder` inside `renderer.render()`, crossing the WASM boundary **exactly once per frame** (`wasm.submit_commands(bytes)`).
- Explicit `dispose()` plus a `FinalizationRegistry` safety net automatically emit `DESTROY_*` opcodes to prevent GPU memory leaks.

## 5. Next Briefing

Continue to [WGSL PBR & Compute HDR IBL](/briefings/wgsl-pbr-and-ibl-compute) to explore the `@group(1)` material layer, Cook-Torrance GGX math, WebGPU texture format rules, and GPU Compute HDR IBL prefiltering.
