# Introduction

**`gpujs`** (`@gpujs-org/core`) is a modern, GPU-driven 3D rendering engine for WebGPU and Native targets. It pairs the standalone [**Mojing (`《墨经》`)**](https://github.com/mojing-org/mojing) **Rust + `wgpu`** rendering core ([`crates.io/crates/mojing`](https://crates.io/crates/mojing)) compiled to WebAssembly (SIMD128) with a lightweight, **zero-dependency TypeScript SDK**.

Instead of porting legacy WebGL state machines forward, `gpujs` is designed from the ground up around WebGPU's architecture: batched binary command submission, compute-driven frustum culling and indirect drawing, Reverse-Z floating-point depth buffers, and a declarative HDR Render Graph.

## Powered by Mojing (`《墨经》`)

The underlying Rust 3D engine lives in its own repository ([`mojing-org/mojing`](https://github.com/mojing-org/mojing)) and is named after the 4th-century BCE Mohist classic ***Mojing*** (*Mozi*, *Jing Xia*)—humanity's earliest systematic treatise on geometric optics. Its classic propositions on rectilinear light propagation, pinhole projection, umbra/penumbra shadows, and planar/curved mirror reflection map directly onto modern GPU rendering: Reverse-Z perspective cameras, PCF soft shadows, Cook-Torrance PBR + HDR IBL, and SAH BVH raycasting. Rust desktop and headless developers can depend on `mojing` directly from `crates.io`, while web developers get the exact same engine through `@gpujs-org/core`.

## Key Capabilities

- **Compact, Zero-Dependency Distribution**: The entire engine ships as a single `@gpujs-org/core` package with **`0` runtime npm dependencies** and a **`328.3 KB` Brotli-11** (`418.7 KB` gzip-9 / `1,053.7 KB` raw) SIMD128 WASM binary with minified WGSL shaders.
- **Isolated Lazy WebGL2 Compatibility Backend**: On mobile WebViews, Android devices without a WebGPU adapter, or older browsers, `WebGPURenderer.create()` detects WebGPU availability **before** downloading `.wasm`, skips the ~1 MB WASM download entirely, and lazy-loads a **`28.2 KB` gzip (`23.8 KB` Brotli)** pure-TypeScript WebGL2 compatibility backend. WebGPU-capable browsers download **`0 KB`** of WebGL2 code.
- **Batched Binary Command Buffer**: Reactive scene mutations (`position`, `rotation`, `scale`, materials, lights, cameras) are encoded into a 4-byte-aligned binary stream and flushed in **one JS→WASM FFI call per frame**.
- **Zero-Copy 100k+ Instancing**: `InstancedPool` writes transforms, linear RGBA colors, custom `userData`, and flags directly into `WebAssembly.Memory` without per-frame copies. Compact **48-byte TRS** packing reduces bandwidth to `4.8 MB/frame` (compared to `6.4 MB/frame` for 64-byte `Mat4`), while GPU compute culling trims off-screen instances before rasterization (`70%` culled on 100k cubes — `30,012` drawn vs `100,000`).
- **Physically-Based HDR Pipeline**: Full glTF 2.0 Metallic-Roughness PBR, GPU Compute HDR IBL (irradiance, GGX prefiltered specular, BRDF LUT), Reverse-Z PCF soft shadows, runtime `4×` / `1×` MSAA switching, 6-level Karis Mipmap Bloom, and ACES / AgX tone mapping.
- **Dual-Track Picking**: Exact synchronous CPU **SAH BVH** raycasting (`< 0.5 ms` on 50k triangles) alongside O(1) on-demand **GPU ID-Buffer** single-pixel and marquee rectangle selection.
- **Dual-Mode Custom WGSL**: Author complete `'raw'` WGSL shaders or inject lightweight `'pbr-hook'` vertex and fragment functions directly into the engine's PBR, IBL, and shadow passes with non-destructive validation.
- **Native & Web Isomorphism**: The exact same Rust core powers both browser WebGPU (`gpujs-wasm`) and desktop Vulkan / Metal / DX12 (`mojing-native`) for deterministic headless Golden Image verification.

## Coming from Three.js

If you already know Three.js, `gpujs` keeps the ergonomic scene-graph mental model while shifting heavy math, asset decoding, culling, and draw submission into Rust and the GPU:

| Three.js Concept | `gpujs` (`@gpujs-org/core`) | Key Architectural Difference |
| --- | --- | --- |
| `WebGLRenderer` | `await WebGPURenderer.create(canvas, opts)` | Async initialization for WebGPU adapter/device and WASM loading; built-in `ResizeObserver` and HDR post-processing controls. |
| `Object3D` / `Group` | `ObjectNode` | Reactive `Vec3`, `Quat`, and `Euler` properties auto-flag dirty state; world matrices are composed in Rust—no manual `updateMatrixWorld()`. |
| `Mesh` | `Mesh` | Pairs a 48-byte interleaved `Geometry` with `BasicMaterial`, `PbrMaterial`, or `CustomShaderMaterial`. |
| `PerspectiveCamera` / `OrthographicCamera` | `PerspectiveCamera` / `OrthographicCamera` | Right-handed Y-up with **Reverse-Z `[1, 0]`** `Depth32Float` (default `near = 0.05`, `far = 50_000`) and automatic aspect synchronization. |
| `MeshStandardMaterial` | `PbrMaterial` | glTF 2.0 Metallic-Roughness with reactive setters that stream compact `UPDATE_PBR_MATERIAL` commands without pipeline stalls. |
| `InstancedMesh` | `scene.createInstancedPool(opts)` | Zero-copy WASM linear-memory views, 48B TRS GPU matrix expansion, incremental `DirtyMask` uploads, and GPU compute frustum culling + indirect draws. |
| `GLTFLoader` / `RGBELoader` | `scene.loadGLB(src)` / `scene.setEnvironmentHDR(src)` | Decoded natively inside Rust/WASM (avoiding JS heap/GC spikes); IBL cubemaps are computed on the GPU via compute shaders. |
| `Raycaster` | `scene.raycast(ray)` + `renderer.pick()` / `pickRect()` | Dual-track: Rust SAH BVH for exact triangle hits (`< 0.5 ms` on 50k tris) plus GPU ID-Buffer for O(1) instanced & marquee picking. |
| `ShaderMaterial` / `onBeforeCompile` | `CustomShaderMaterial` (`'raw'` / `'pbr-hook'`) | First-class WGSL API with typed hook structs, displaced shadow casting, and non-destructive `SHADER_COMPILATION_ERROR` handling. |
| `EffectComposer` | Built-in Render Graph (`setMsaa`, `setBloom`, `setToneMapping`, `setExposure`) | Zero-copy declarative 5-pass HDR Render Graph configured directly on `WebGPURenderer`. |

## Browser, WebGPU & Mobile Support

`gpujs` runs natively on **WebGPU (`gpujs-wasm`)** wherever available and automatically falls back to its isolated **`28.2 KB` gzip lazy WebGL2 backend** on devices without a WebGPU adapter (`fallback: 'webgl2'` by default):

| Browser / Platform | Active Backend (Default) | Notes |
| --- | --- | --- |
| **Chrome / Edge 113+** (macOS / Windows / ChromeOS) | **WebGPU (`gpujs-wasm`)** | Full Metal / Direct3D 12 / Vulkan performance; `0 KB` WebGL2 code downloaded. |
| **Safari 18+ / 26+** (macOS / iOS / visionOS) | **WebGPU** (or automatic **WebGL2** on older iOS) | Native Metal WebGPU on modern Apple Silicon/iOS; seamless WebGL2 fallback on older OS builds. |
| **Android / HarmonyOS Mobile Browsers & WebViews** | **WebGPU** (Vulkan 1.1+) or automatic **WebGL2** | Pre-WASM adapter probe skips `.wasm` download when `requestAdapter()` returns `null`. |
| **Firefox** (Desktop & Mobile) | **WebGPU** (141+ / Nightly) or automatic **WebGL2** | Works out of the box everywhere; upgrades to WebGPU automatically as Firefox enables it. |

Prefer strict WebGPU-only mode without fallback? Pass `{ fallback: 'none' }` to `WebGPURenderer.create()` to receive a structured `GpuJsError` (`'WEBGPU_UNAVAILABLE'` or `'ADAPTER_NOT_FOUND'`). See [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility) and [OrbitControls & Error Handling](/tutorials/controls-and-errors) for full details.

## Next Steps

- **New to 3D rendering?** Read the [3D Fundamentals](/fundamentals/3d-math-and-transforms) track first to master every graphics concept and engineering decision behind `gpujs`.
- Follow [Installation & Setup](/guide/installation) to install `@gpujs-org/core` and configure Vite or TypeScript.
- Build your first lit, shadowed PBR scene in [Quick Start (5 Min)](/guide/quick-start).
- Explore the live interactive demos in the [gpujs Playground](https://gpujs.org/playground/?demo=pbr).
