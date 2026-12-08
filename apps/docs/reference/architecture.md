# Engine Architecture

`gpujs` is engineered as a **two-tier WebGPU engine** split cleanly across two repositories under **`mojing-org`**: an ergonomic, zero-dependency TypeScript SDK ([`mojing-org/gpujs`](https://github.com/mojing-org/gpujs)) backed by the standalone [**Mojing (`《墨经》`)**](https://github.com/mojing-org/mojing) **Rust + `wgpu`** rendering core published on `crates.io`. Named after the 4th-century BCE Mohist optics classic *Mojing* (the earliest treatise on pinhole projection, shadows, and mirror reflection), `Mojing` targets both **WebAssembly (WebGPU)** and **Native (Vulkan / Metal / DX12)** from a single pure-Rust codebase.

## System Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    TypeScript SDK (@gpujs-org/core)                     │
│  Scene / ObjectNode / Mesh / PbrMaterial / CustomShaderMaterial /       │
│  InstancedPool / OrbitControls / GpuJsError   (0 runtime npm deps)      │
└──────────────────┬───────────────────────────────────┬──────────────────┘
                   │ Pre-WASM Probe (selectAndCreateBackend)
                   ▼                                   │ (WebGPU unavailable &
        [WebGPU Available]                             │  fallback: 'webgl2')
   1x Batched Binary Command Buffer                    ▼
   + Zero-Copy WebAssembly.Memory             Dynamic import('./webgl2-*.js')
                   │                          28.2 KB gzip / 23.8 KB Brotli
                   ▼                          (Skips .wasm download completely!)
┌──────────────────────────────────────┐    ┌─────────────────────────────┐
│     gpujs-wasm (wasm-bindgen)        │    │ Isolated WebGL2 Backend     │
│  328.3 KB Brotli / 418.7 KB gzip-9   │    │ (packages/gpujs/src/        │
└──────────────────┬───────────────────┘    │  backends/webgl2/)          │
                   ▼                        │ • Same binary cmd decoder   │
┌──────────────────────────────────────┐    │ • Pure-TS GLSL ES 3.00 PBR  │
│  Mojing / mojing-core (Rust + wgpu)  │    │ • Pure-TS glTF / HDR / BVH  │
│ • SlotMap Arenas & Topological Scene │    │ • CPU culling + instancing  │
│ • Native glTF/HDR & SAH BVH          │    └─────────────────────────────┘
│ • Compute IBL & Compute Mipmaps      │
│ • 5-Pass HDR Render Graph            │
│ • GPU ID-Buffer Picker & Custom WGSL │
└──────────┬───────────────────┬───────┘
           │ WebGPU (Browser)  │ Vulkan / Metal / DX12
           ▼                   ▼
   Browser <canvas>     mojing-native (Desktop & Headless Golden Image CI)
```

## Isolated Lazy WebGL2 Compatibility Backend

To support mobile WebViews and browsers without a WebGPU adapter **without** adding a single line of OpenGL/GLES code to Rust (`crates/`), `gpujs` enforces physical dual-backend isolation:

- **Pre-WASM Capability Probe**: `selectAndCreateBackend()` checks `navigator.gpu` and `requestAdapter()` (with automatic `high-performance` -> default retry) *before* fetching `gpujs_wasm_bg.wasm`.
- **`0 KB` WebGPU Overhead**: On WebGPU-capable browsers, the dynamic `import('./backends/webgl2/index.js')` branch is never executed (`npm run check:budgets` enforces zero leaked WebGL2 symbols in `dist/index.js`).
- **Skip `.wasm` on Fallback**: On non-WebGPU browsers, the engine bypasses the ~1 MB `.wasm` binary completely and loads only the `28.2 KB` gzip (`23.8 KB` Brotli) pure-TypeScript WebGL2 chunk.
- **Shared Binary Command Contract**: Both backends consume the exact same 4-byte-aligned binary Command Buffer produced by `CommandEncoder`, preserving 100% SDK API compatibility. See [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility).

## Two-Tier JS ↔ WASM Bridge

A naive FFI bridge that invokes a WASM function for every `mesh.position.set()` or per-instance matrix update spends more time marshaling arguments than rendering. `gpujs` eliminates FFI overhead with three complementary data paths:

1. **Batched Binary Command Buffer (`submit_commands`)**: Reactive JS setters flip dirty bits on `ObjectNode`, `PbrMaterial`, `Light`, `Camera`, and `Scene`. Inside `renderer.render()`, `CommandEncoder` packs only dirty state deltas into a single 4-byte-aligned little-endian `Uint8Array` and crosses the JS→WASM boundary **once per frame**.
2. **Zero-Copy WASM Linear Memory (`InstancedPool`)**: For 100k+ instances, `InstancedPool` exposes live `Float32Array` / `Uint32Array` views directly into Rust's `WebAssembly.Memory.buffer`. Every writer entry validates both `memory.buffer` identity (guarding against detachment after `WebAssembly.Memory.grow()`) and Rust's `Vec` pointer before writing, while `DirtyMask` uploads only modified byte slices to WebGPU.
3. **Bulk Binary Asset Streams**: Large assets (`.glb` models, `.hdr` environments, RGBA textures) bypass the command encoder and stream straight into Rust decoders, keeping decoded geometry, image pixels, and material tables off the JavaScript GC heap.

## Rust Crates (`mojing-org/mojing` & `mojing-org/gpujs`)

| Crate | Repository | Role |
| --- | --- | --- |
| **`mojing`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | Unified top-level Rust facade crate on `crates.io` (`default = []`, optional `features = ["native"]`), re-exporting `mojing-core` cleanly for both native and `wasm32` targets. |
| **`mojing-core`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | Platform-agnostic rendering engine built on `wgpu`, `glam`, `bytemuck`, `slotmap`, `gltf`, and `image`. Owns the scene graph, SAH BVH, HDR Render Graph, PBR/IBL/Culling/Bloom/ToneMap WGSL shaders, GPU ID-Buffer picker, and Custom WGSL preprocessor/compiler. |
| **`mojing-native`** | [`mojing-org/mojing`](https://github.com/mojing-org/mojing) | Native Metal / Vulkan / DX12 headless offscreen renderer (`HeadlessRenderer`) powering automated Golden Image visual regression tests, plus an interactive desktop demo example. |
| **`crates/gpujs-wasm`** | [`mojing-org/gpujs`](https://github.com/mojing-org/gpujs) | Thin `wasm-bindgen` adapter depending directly on `mojing` from `crates.io`: acquires WebGPU surfaces from `<canvas>`, forwards `DEVICE_LOST` callbacks, exposes `submit_commands`, zero-copy `pool_*_ptr/len` accessors, and async picking/shader compilation promises. |

## 5-Pass HDR Render Graph

Every frame executes an explicit, topologically ordered pass graph inside `mojing-core`:

1. **`ShadowMapPass`**: Renders shadow-casting meshes and instanced pools into a directional Reverse-Z `Depth32Float` shadow map (`512²`–`4096²`), including vertex-displaced `'pbr-hook'` custom shaders.
2. **`ComputeCullingPass`**: Expands 48-byte TRS records (`4.8 MB/frame` for 100k instances vs `6.4 MB/frame` for 64-byte `Mat4`) into `ObjectGpuData`, frustum-culls bounding spheres against the camera's 6 planes (`70%` culled in 100k-cube benchmarks: `30,012` drawn vs `100,000`), and compacts surviving indices into a single indirect draw buffer.
3. **`MainHdrPass`**: Renders into `Rgba16Float` (with dynamic `4×` or `1×` MSAA) + Reverse-Z `Depth32Float` (`[1, 0]`): HDR skybox, opaque & alpha-masked PBR/custom meshes, GPU-culled indirect pools, back-to-front sorted transparent meshes, and optional frozen-frustum debug wireframes.
4. **`BloomPass`**: Extracts HDR highlights with a Karis-averaged prefilter across a 6-level mipmap downsample chain, then reconstructs soft physical bloom via a 9-tap tent upsample pyramid.
5. **`ToneMapCompositePass`**: Applies linear `exposure`, composites additive Bloom, runs ACES Filmic / AgX / None tone mapping, and outputs directly to the display swapchain.

## Native/Web Isomorphism & Golden Image Verification

Because `mojing-core` contains zero browser-specific code, the exact same WGSL shaders, command decoder, Reverse-Z math, PBR BRDF, shadows, Bloom, and picking logic execute identically on:
- **Browsers** via `gpujs-wasm` + WebGPU
- **Headless CI runners** via `mojing-native` + offscreen `wgpu` rendering

Visual correctness is guarded by automated **Golden Image** tests covering PBR materials, HDR IBL, Reverse-Z depth precision, PCF soft shadows, transparent sorting, Bloom/AgX tone mapping, GPU culling, and Custom WGSL shaders—catching regressions at the pixel level before release.

## WASM SIMD128 & Size Engineering

Release builds of `gpujs-wasm` are tuned for fast web startup without sacrificing compute throughput:

- **Cargo release profile**: `opt-level = "z"`, full LTO, `codegen-units = 1`, `panic = "abort"`.
- **WASM SIMD128 + `wasm-opt`**: Compiled with `simd128` vectorization and post-processed with Binaryen `wasm-opt -Oz --enable-simd`.
- **Build-time WGSL minification**: Comments and redundant whitespace are stripped from embedded WGSL shaders at compile time (`build.rs`) while preserving exact shader semantics.
- **Verified v0.1.1 artifact sizes** (enforced automatically in CI via `npm run check:budgets`):
  - Core `.wasm` (raw / gzip-9 / Brotli-11): **`1,053.7 KB`** / **`418.7 KB`** (`< 500 KB` ceiling) / **`328.3 KB`**
  - Lazy WebGL2 chunk (raw / gzip-9 / Brotli-11): **`125.4 KB`** / **`28.2 KB`** (`< 60 KB` ceiling) / **`23.8 KB`** (`0 KB` on WebGPU browsers)
  - Runtime npm dependencies: **`0`**
