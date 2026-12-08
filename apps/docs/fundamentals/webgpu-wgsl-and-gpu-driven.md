# Modern GPU & The GPU-Driven Revolution: WebGPU, WGSL & Indirect Draw

> **What you will unlock:** After this lesson, you will understand why classic WebGL chokes on 100,000 objects, what WebGPU's `Device`, `Queue`, `BindGroup`, `StorageBuffer`, and `Compute Shader` actually are, why `gpujs` enforces 16-byte WGSL alignment, and how **Compute Frustum Culling + `draw_indexed_indirect`** renders 100,000+ dynamic PBR cubes in a single draw call.

## Real-World Analogy: 100,000 Individual Phone Calls vs One Warehouse Manifest

Imagine managing 100,000 factory workers (GPU cores):
- **Legacy CPU-Driven WebGL**: One manager (single-threaded JavaScript) calls each worker on the phone individually: *"Set color red, move box #1, paint! Set color blue, move box #2, paint! ..."* Even though the workers are super fast, the manager spends the entire 16.6 ms frame just dialing phone numbers (**Draw Call overhead**).
- **Modern GPU-Driven WebGPU (`gpujs`)**: The manager drops **one binary manifest** (`StorageBuffer`) at the warehouse gate and rings one bell (**Compute Shader** + **1 `draw_indexed_indirect` call**). Thousands of GPU threads inspect all 100,000 boxes in parallel, discard the 70% sitting behind the camera, pack the surviving 30,000 into a tight list, and draw them all in one shot!

## 1. The WebGPU Resource Model (`wgpu`)

WebGPU replaces WebGL's error-prone global state machine (`gl.bindTexture`, `gl.enable`) with explicit, immutable objects designed for modern Metal / Vulkan / DX12 hardware:

| WebGPU / `wgpu` Object | Plain Meaning |
| :--- | :--- |
| **`Adapter`** | Physical GPU discovered on your computer or phone (e.g. Apple M3, NVIDIA RTX). |
| **`Device`** | Logical handle used to allocate GPU buffers, textures, shaders, and pipelines. |
| **`Queue`** | Submission conveyor belt (`queue.write_buffer`, `queue.submit`) sending recorded command buffers to the GPU. |
| **`Buffer` (`Uniform` vs `Storage`)** | Raw byte memory in VRAM. `UniformBuffer` is tiny & read-only (`<= 64 KB`, great for camera/frame data); `StorageBuffer` is huge & read/write (`100+ MB`, great for 100k instances!). |
| **`BindGroup`** | Pre-validated bundle of buffers + textures + samplers bound in 1 call (`@group(0)` = Frame/Lights/IBL, `@group(1)` = Material, `@group(2)` = Objects/Instances). |
| **`RenderPipeline` / `ComputePipeline`** | Pre-compiled, immutable GPU state + WGSL shader machine code (zero draw-time recompilation stutters). |

## 2. Shaders & WGSL (Vertex, Fragment, and Compute)

A **Shader** is a small program written in **WGSL** (WebGPU Shading Language — strongly typed, Rust-inspired) that runs simultaneously across thousands of GPU threads:

1. **Vertex Shader (`@vertex`)**: Transforms each mesh corner into Clip Space.
2. **Fragment Shader (`@fragment`)**: Computes the final RGBA color of each covered screen pixel.
3. **Compute Shader (`@compute`)**: **General-purpose GPU parallelism** with zero triangles involved! `gpujs` uses Compute Shaders for:
   - Prefiltering HDR IBL cubemaps (`ibl.wgsl`)
   - Generating texture mipmaps (`mipmap.wgsl`)
   - Expanding 48-byte TRS records & culling 100,000 instances against the camera frustum (`cull.wgsl`)

### Why Docs Warn About 16-Byte Alignment (`vec3` Trap!)
In WGSL `uniform` and `storage` structs, **`vec3<f32>` requires 16-byte alignment** even though it only holds 12 bytes! If Rust packs `vec3` + `f32` carelessly without matching WGSL layout rules, every field after it reads garbage memory.
That is why `gpujs` enforces **strict 16-byte `[f32; 4]` aligned structs with compile-time Rust layout assertions** — eliminating silent GPU memory bugs completely.

## 3. How `gpujs` Renders 100,000 Dynamic Cubes in 1 Indirect Draw Call

Look at the complete pipeline executed inside `InstancedPool`:

```text
  JavaScript / TypeScript (Main Thread)
  Writes compact 48-byte TRS (pos + quat + scale = 12 floats)
  directly into WebAssembly.Memory (ZERO copies! 4.8 MB vs 6.4 MB for Mat4)
               │
               ▼  Incremental upload (DirtyMask only uploads changed slice)
  GPU StorageBuffer: raw_trs[0..100_000]
               │
               ▼
  [ComputeCullingPass: @compute @workgroup_size(64)]
   Thread i (100,000 threads in parallel):
   1. Reads raw_trs[i], expands TRS -> 4×4 Model + Normal Matrix on GPU
   2. Tests bounding sphere against Camera's 6 Frustum Planes
   3. Off-screen (~70% in typical views)? STOP!
   4. Visible? Atomically increments indirect.instance_count via atomicAdd()
      and writes i into visible_indices[slot]!
               │
               ▼
  [MainHdrPass: pass.draw_indexed_indirect(indirect_buf, 0)]
   CPU does NOT even know how many cubes survived!
   GPU reads indirect.instance_count directly from VRAM and draws ONLY
   the ~30,012 visible cubes in ONE single hardware draw call!
```

### Why This Beats Traditional `InstancedMesh`
1. **25% Less Bandwidth**: Uploading 48 B TRS (`4.8 MB/frame`) instead of 64 B `Mat4` (`6.4 MB/frame`) saves `96 MB/s` of PCIe/memory bandwidth at 60 FPS.
2. **3.3× Less Vertex Work**: GPU Compute Frustum Culling discards ~70% of off-screen instances *before* the Vertex Shader ever runs (`30,012` drawn vs `100,000`).
3. **Zero Readback Stalls**: Because `draw_indexed_indirect` reads the surviving count directly from VRAM, the CPU never waits for the GPU to finish culling!

## 4. Minimal Code Example & Source Map

```ts
import { BoxGeometry, DirtyMask, PbrMaterial } from '@gpujs-org/core';

const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.5, 0.5, 0.5),
  material: new PbrMaterial({ metallic: 0.75, roughness: 0.25 }),
  capacity: 100_000,
  transformMode: 'trs', // 48 bytes per instance (pos3 + pad, quat4, scale3 + pad)
  gpuCulling: true,     // Enables 6-plane Compute Frustum Culling + Indirect Draw
});
pool.setCount(100_000);

// Zero-copy write directly into WASM linear memory
pool.writeTransforms((buf, count, stride) => {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    buf[o] = (i % 316) * 0.9;
    buf[o + 1] = 0;
    buf[o + 2] = Math.floor(i / 316) * 0.9;
    buf[o + 7] = 1; // identity quat w
    buf[o + 8] = buf[o + 9] = buf[o + 10] = 1;
  }
});
pool.markDirtyRange(0, 100_000, DirtyMask.TRANSFORMS);
```

- **Where this lives in the repo**:
  - Compute culling shader: `crates/mojing-core/src/shader/cull.wgsl`
  - Zero-copy `InstancedPool` TS view rebinding: `packages/gpujs/src/scene/instanced-pool.ts`
  - Dirty range coalescing in Rust: `crates/mojing-core/src/scene/instanced_pool.rs`

## Key Terms Glossary

| Term | Plain Meaning |
| :--- | :--- |
| **Draw Call** | A single CPU instruction telling the GPU to render a batch of geometry. |
| **StorageBuffer** | Large GPU memory array readable and writable by Compute Shaders. |
| **Compute Shader** | Non-graphics GPU program running general math (culling, IBL, physics) across thousands of threads. |
| **Indirect Draw** | Drawing where the GPU itself supplies the vertex/instance count directly from a VRAM buffer. |
| **BindGroup** | Pre-bound table of buffers/textures plugged into shader slots `@group(0..2)`. |
| **WGSL** | WebGPU Shading Language — modern, safe, Rust-like shader language compiled natively by browsers & `wgpu`. |

## Next Steps Unlocked
- Continue to **[3D Interaction & Dual-Track Picking: Raycasting, SAH BVH & GPU ID-Buffer](/fundamentals/raycasting-bvh-and-picking)**
- You can now comfortably read: [100k GPU-Driven Instancing](/tutorials/instancing-100k) · [Custom WGSL Shaders](/tutorials/custom-wgsl) · [GPU-Driven Culling & Indirect Draw Briefing](/briefings/gpu-driven-culling-indirect)
