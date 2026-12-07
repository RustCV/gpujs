# Introduction

**`gpujs`** (`@gpujs-org/core`) is a modern, GPU-driven 3D rendering engine for WebGPU and Native targets. It pairs a high-performance **Rust + `wgpu`** rendering core compiled to WebAssembly (SIMD128) with a lightweight, **zero-dependency TypeScript SDK**.

Instead of porting legacy WebGL state machines forward, `gpujs` is designed from the ground up around WebGPU's architecture: batched binary command submission, compute-driven frustum culling and indirect drawing, Reverse-Z floating-point depth buffers, and a declarative HDR Render Graph.

## Key Capabilities

- **Compact, Zero-Dependency Distribution**: The entire engine ships as a single `@gpujs-org/core` package with **`0` runtime npm dependencies** and a **`328.6 KB` Brotli-11** (`418.3 KB` gzip-9 / `1,053.2 KB` raw) SIMD128 WASM binary with minified WGSL shaders.
- **Batched Binary Command Buffer**: Reactive scene mutations (`position`, `rotation`, `scale`, materials, lights, cameras) are encoded into a 4-byte-aligned binary stream and flushed in **one JS→WASM FFI call per frame**.
- **Zero-Copy 100k+ Instancing**: `InstancedPool` writes transforms, linear RGBA colors, custom `userData`, and flags directly into `WebAssembly.Memory` without per-frame copies. Compact **48-byte TRS** packing reduces bandwidth to `4.8 MB/frame` (compared to `6.4 MB/frame` for 64-byte `Mat4`), while GPU compute culling trims off-screen instances before rasterization (`70%` culled on 100k cubes — `30,012` drawn vs `100,000`).
- **Physically-Based HDR Pipeline**: Full glTF 2.0 Metallic-Roughness PBR, GPU Compute HDR IBL (irradiance, GGX prefiltered specular, BRDF LUT), Reverse-Z PCF soft shadows, runtime `4×` / `1×` MSAA switching, 6-level Karis Mipmap Bloom, and ACES / AgX tone mapping.
- **Dual-Track Picking**: Exact synchronous CPU **SAH BVH** raycasting (`< 0.5 ms` on 50k triangles) alongside O(1) on-demand **GPU ID-Buffer** single-pixel and marquee rectangle selection.
- **Dual-Mode Custom WGSL**: Author complete `'raw'` WGSL shaders or inject lightweight `'pbr-hook'` vertex and fragment functions directly into the engine's PBR, IBL, and shadow passes with non-destructive validation.
- **Native & Web Isomorphism**: The exact same Rust core powers both browser WebGPU (`gpujs-wasm`) and desktop Vulkan / Metal / DX12 (`gpujs-native`) for deterministic headless Golden Image verification.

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

## Browser & WebGPU Support

`gpujs` targets browsers with WebGPU (`navigator.gpu`) enabled:

| Browser | Minimum Version | Notes |
| --- | --- | --- |
| **Chrome / Edge** | 113+ | Full WebGPU + WASM SIMD128 support on Windows (DX12), macOS (Metal), and ChromeOS. |
| **Safari** | 18+ (macOS / iOS) | WebGPU supported on Apple Silicon and modern iOS devices. |
| **Firefox** | 141+ (Windows) / Nightly (macOS & Linux) | Rolling out across desktop platforms. |

When `navigator.gpu` is unavailable (for example, in older browsers or insecure non-HTTPS origins other than `localhost`), `WebGPURenderer.create()` throws a structured `GpuJsError` with code `'WEBGPU_UNAVAILABLE'` so your application can display a clean fallback UI. See [OrbitControls & Error Handling](/tutorials/controls-and-errors) for details.

## Next Steps

- Follow [Installation & Setup](/guide/installation) to install `@gpujs-org/core` and configure Vite or TypeScript.
- Build your first lit, shadowed PBR scene in [Quick Start (5 Min)](/guide/quick-start).
- Explore the live interactive demos in the [gpujs Playground](https://gpujs.org/playground/?demo=pbr).
