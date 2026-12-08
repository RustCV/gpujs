<div align="center">

<img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/logo.svg" alt="gpujs logo" width="96" height="96" />

# gpujs

**A Modern GPU-Driven 3D Rendering Engine Powered by Rust, `wgpu`, and WebGPU**

[![CI](https://github.com/mojing-org/gpujs/actions/workflows/ci.yml/badge.svg)](https://github.com/mojing-org/gpujs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@gpujs-org/core.svg)](https://www.npmjs.com/package/@gpujs-org/core)
[![Rust Core: mojing](https://img.shields.io/crates/v/mojing.svg?label=mojing%20core)](https://crates.io/crates/mojing)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](https://github.com/mojing-org/gpujs/blob/main/LICENSE-MIT)
[![Rust](https://img.shields.io/badge/Rust-2024%20%7C%20wgpu-orange.svg)](https://wgpu.rs/)
[![WebGPU](https://img.shields.io/badge/WebGPU-WASM%20418.7%20KB%20gzip%20%7C%20328.3%20KB%20br-brightgreen.svg)](#footprint--packaging)
[![WebGL2 Fallback](https://img.shields.io/badge/WebGL2%20Fallback-28.2%20KB%20gzip%20Lazy-7c3aed.svg)](#browser-support--isolated-webgl2-fallback)
[![TypeScript](https://img.shields.io/badge/TypeScript-Zero%20Runtime%20Deps-3178c6.svg)](#installation)

**English** | [简体中文](https://github.com/mojing-org/gpujs/blob/main/README.zh-CN.md) | [Rust Core (`mojing`)](https://github.com/mojing-org/mojing) | [Website (`gpujs.org`)](https://gpujs.org) | [Developer Docs](https://gpujs.org/docs/) | [Live Playground](https://gpujs.org/playground/)

</div>

---

<p align="center">
  <img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/pbr-gltf-helmet.png" alt="gpujs PBR, HDR IBL, PCF Soft Shadows, MSAA 4x, Bloom and glTF 2.0 DamagedHelmet" width="960" />
  <br />
  <em>Khronos <code>DamagedHelmet.glb</code> decoded directly in Rust/WASM — Cook-Torrance PBR, Compute HDR IBL, Reverse-Z PCF Soft Shadows, 4× MSAA, 6-level Karis Bloom &amp; ACES Filmic at 60 FPS.</em>
</p>

## Overview

**gpujs** is a next-generation, general-purpose 3D rendering engine combining a familiar Three.js-style TypeScript API (`Scene`, `Camera`, `Mesh`, `Material`, `OrbitControls`) with the standalone [**Mojing (`《墨经》`)**](https://github.com/mojing-org/mojing) **GPU-Driven Rust + `wgpu` core** ([`crates.io/crates/mojing`](https://crates.io/crates/mojing)).

Named after the 4th-century BCE Mohist classic ***Mojing*** (*Mozi*, *Jing Xia*)—humanity's earliest systematic treatise on geometric optics (pinhole projection, umbra/penumbra shadows, and planar/curved mirror reflection)—the `Mojing` core powers both **Native Desktop (Metal / Vulkan / DX12)** via `mojing-org/mojing` and **Browser WebGPU (WASM)** via `gpujs`, featuring Reverse-Z depth precision, Compute Shader frustum culling with indirect drawing, zero-copy WASM linear-memory instancing, a declarative HDR Render Graph, dual-track CPU/GPU picking, and dual-mode custom WGSL shaders.

---

## Key Features

- **GPU-Driven Instancing & Indirect Draw**
  - `InstancedPool` writes compact TRS transforms (`48 B/instance`) directly into `WebAssembly.Memory` with zero per-frame copies and automatic view rebinding across `memory.grow()`.
  - GPU Compute Shader performs 6-plane Reverse-Z frustum culling and writes surviving instance counts for single-call `draw_indexed_indirect`.
- **Physically-Based Rendering & HDR Render Graph**
  - Cook-Torrance GGX Metallic-Roughness PBR with Directional, Point, and Spot lights.
  - GPU Compute HDR IBL pipeline generating Irradiance cubemaps, Prefiltered Specular mip chains, and BRDF LUTs from Radiance `.hdr` environments.
  - Right-handed Y-up coordinates with **Reverse-Z `[1, 0]`** (`Depth32Float`) across `0.05..50,000+` depth ranges without Z-fighting.
  - Declarative multi-pass Render Graph: Texel-snapped Reverse-Z rotated Poisson PCF soft shadows (including culled instanced shadows), 4×/1× MSAA, 6-level Karis-averaged Mipmap Bloom, and selectable **ACES Filmic / AgX / Linear** tone mapping.
- **Rust-Native Asset Pipeline**
  - Binary glTF 2.0 (`.glb`), Radiance `.hdr`, and PNG/JPEG/WebP image decoding executed natively inside Rust/WASM with GPU compute mipmap generation.
- **Dual-Track Picking (CPU SAH BVH + O(1) GPU ID-Buffer)**
  - **CPU Track**: Flat cache-friendly 8-bin SAH BVH built lazily per geometry (`< 0.5 ms` on 50k+ triangles) returning exact world hit points, triangle indices, barycentric normals, and UVs.
  - **GPU Track**: On-demand `Rgba32Uint` offscreen ID + IEEE-754 depth-bit pass supporting O(1) single-pixel `pick(x, y)` (with Reverse-Z world-position reconstruction) and marquee `pickRect(x, y, w, h)` across 100k+ instances.
- **Dual-Mode `CustomShaderMaterial` (Raw WGSL & PBR Hook)**
  - **Raw WGSL (`mode: 'raw'`)**: Full custom vertex/fragment WGSL shaders with automatic camera, object, time, and dynamic uniform bindings.
  - **PBR Hook (`mode: 'pbr-hook'`)**: Inject concise `hook_vertex` / `hook_fragment` functions to displace geometry or override surface attributes while automatically inheriting full PBR lighting, IBL, Bloom, and **matching displaced PCF shadows**.
  - Compiled inside `push_error_scope(Validation)` so malformed user WGSL surfaces structured `GpuJsError('SHADER_COMPILATION_ERROR')` with line numbers without crashing or tainting active pipelines.
- **Isolated Lazy WebGL2 Compatibility Backend (`ADR-011`)**
  - Runs a lightweight **pre-WASM WebGPU probe** before downloading `.wasm`: when WebGPU is unavailable or `requestAdapter()` returns `null` (common on mobile WebViews & older browsers), `gpujs` skips the `~1 MB` `.wasm` download completely and lazy-loads a **`28.2 KB` gzip (`23.8 KB` Brotli)** pure-TypeScript WebGL2 compatibility backend.
  - WebGPU browsers download **`0 KB`** of WebGL2 code; Rust crates remain 100% WebGPU/Native-only. Supports `fallback: 'webgl2' | 'none'`, `backend: 'auto' | 'webgpu' | 'webgl2'`, `renderer.backend`, and optional `vertexGlsl` / `fragmentGlsl` overrides on `CustomShaderMaterial`.
- **Zero-Dependency TypeScript SDK**
  - Batched binary Command Buffer (1 JS→WASM crossing per frame), damped `OrbitControls`, structured `GpuJsError` error codes, and `FinalizationRegistry` leak protection.

---

## Showcase

<table>
  <tr>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/gpu-culling-100k.png" alt="100k GPU Compute Frustum Culling with Freeze-Frustum inspector" />
      <br />
      <strong>100k GPU-Driven Frustum Culling</strong><br />
      <sub>Freeze-Frustum view showing the GPU-culled wedge, 1 indirect draw call, and live <code>reserve(200k)</code> expansion at 60 FPS.</sub>
    </td>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/benchmark-arena-en.png" alt="Cross-Engine Benchmark Arena comparing gpujs, Three.js WebGL, and Three.js WebGPU" />
      <br />
      <strong>Fair Cross-Engine Benchmark Arena</strong><br />
      <sub>Side-by-side comparison of <code>gpujs</code>, Three.js WebGL, and Three.js WebGPU with persistent locked scoreboard and Markdown export.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/dual-picking-100k.png" alt="100k Cube GPU ID-Buffer Single & Marquee Picking + CPU BVH Raycasting" />
      <br />
      <strong>Dual-Track Picking (100k GPU + CPU BVH)</strong><br />
      <sub>O(1) click <code>pick()</code> (gold hit dot), Shift+Drag <code>pickRect()</code> marquee highlight, and <code>0.10 ms</code> CPU BVH surface normal raycasting.</sub>
    </td>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/mojing-org/gpujs/main/docs/assets/custom-wgsl-shaders.png" alt="Raw WGSL Fresnel Hologram and PBR-Hook Animated Wave with Displaced Shadow" />
      <br />
      <strong>Dual-Mode Custom WGSL Materials</strong><br />
      <sub>Raw WGSL Fresnel hologram (left) and PBR-Hook animated metallic wave casting a live displaced PCF soft shadow (right).</sub>
    </td>
  </tr>
</table>

---

## Performance & Footprint

### Cross-Engine Benchmark (100,000 Dynamic PBR Cubes)

Measured in Chrome WebGPU on Apple Silicon (`1675×1072px`, 60 Hz VSync, fair render parity: `1× MSAA`, Bloom off, solid background, identical `0.5³` box geometry, PBR material, deterministic `mulberry32(42)` layout, wave equation, and camera path, 1 s warm-up skipped):

| Engine | Avg FPS | 1% Low FPS | CPU Frame Time (`Update / Submit`) | Drawn Instances (`GPU Culled`) | Upload / Frame | Relative CPU |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`gpujs` (WebGPU + GPU Cull)** | **59.9** | 56.5 | **`3.95 ms`** (`3.5 / 0.4`) | **`30,012` (`70%`)** | **`4.8 MB`** | **Baseline (`1.0×`)** |
| Three.js (`WebGLRenderer`) | 59.9 | **56.8** | `4.85 ms` (`4.4 / 0.4`) | `100,000` (`0%`) | `6.4 MB` | `1.2× slower` |
| Three.js (`WebGPURenderer`) | 59.9 | 56.5 | `4.35 ms` (`3.9 / 0.5`) | `100,000` (`0%`) | `6.4 MB` | `1.1× slower` |

> **Notes on interpreting these numbers:**
> - Under 60 Hz VSync, all three engines complete 100k simple 12-triangle boxes within the `16.67 ms` frame budget and cap at `~60 FPS`.
> - **`70%` GPU frustum culling (`30,012` vs `100,000` drawn instances)** cuts vertex shading work by **3.3×** (`360K` vs `1.2M` triangles). On higher-poly meshes, shadowed scenes, or mobile GPUs, this translates directly into substantially higher FPS and lower thermal/power draw.
> - **Compact TRS upload (`4.8 MB` vs `6.4 MB/frame`)** reduces CPU→GPU transfer bandwidth by **25%** (`288 MB/s` vs `384 MB/s` at 60 FPS).
> - In this CPU-driven wave benchmark, ~`2.6 ms` of the update loop is shared JS `Math.sin`/`Math.cos` math; subtracting shared math, `gpujs`'s zero-copy TRS write is ~`2×` faster than `mat4` composition.

### Footprint & Packaging

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| **Core `.wasm` (raw)** | `1,053.7 KB` | Built with `lto = true`, `opt-level = "z"`, `simd128`, compile-time WGSL minifier & `wasm-opt -Oz --converge` |
| **Core `.wasm` (`gzip -9`)** | **`418.7 KB`** | Ceiling `< 500 KB`; includes PBR, Compute IBL, glTF 2.0, HDR/PNG/JPEG/WebP, Shadows, Bloom, BVH, Picking & Custom WGSL |
| **Core `.wasm` (`Brotli -11`)** | **`328.3 KB`** | Actual wire transfer over modern CDNs (GitHub Pages / Cloudflare / Vercel) |
| **Lazy WebGL2 Chunk (`gzip -9` / `Brotli -11`)** | **`28.2 KB` / `23.8 KB`** | Ceiling `< 60 KB`; **`0 KB` downloaded on WebGPU browsers**; skips `.wasm` download on mobile fallback |
| **TypeScript SDK (`packages/gpujs`)** | `130.0 KB` ESM (`29.4 KB` gzip) | **0 runtime npm dependencies**; verified in CI via `npm run check:budgets` & `npm run publish:check` |
| **CPU SAH BVH Raycast** | `< 0.5 ms` (51,200 tris) | `0.10 ms` average on Playground hero torus |

---

## Quick Start

### Browser Support & Isolated WebGL2 Fallback

`gpujs` runs natively on **WebGPU** wherever available and automatically falls back to its isolated **`28.2 KB` gzip lazy WebGL2 compatibility backend** on mobile devices, embedded WebViews, and browsers without a WebGPU adapter (see the [WebGL2 Compatibility & Mobile Guide](https://gpujs.org/docs/concepts/webgl2-compatibility.html)):

- **WebGPU Primary Path (`0 KB` WebGL2 loaded)**: Chrome / Edge 113+, Safari 18+ / 26+ (macOS/iOS/visionOS), Firefox 141+ / Nightly.
- **Automatic Lazy WebGL2 Fallback (`fallback: 'webgl2'` default)**: Android/HarmonyOS browsers without a WebGPU adapter, older iOS/Safari, Firefox, and in-app WebViews — skips `.wasm` download completely.
- **Strict WebGPU-Only Mode**: Pass `fallback: 'none'` to `WebGPURenderer.create()` to throw structured `GpuJsError('WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND')` instead of falling back, or pass `backend: 'webgl2'` (or `?backend=webgl2` in the Playground) to test compatibility mode on desktop.

### Installation

```bash
npm install @gpujs-org/core
# or: pnpm add @gpujs-org/core / bun add @gpujs-org/core
```

> **Vite Users**: Add `optimizeDeps: { exclude: ['@gpujs-org/core'] }` in `vite.config.ts` so Vite dev server preserves the package's relative `.wasm` URL resolution.

### Minimal Scene (PBR, Soft Shadows, Bloom & OrbitControls)

```ts
import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const renderer = await WebGPURenderer.create(canvas, { autoResize: true });

renderer.setMsaa(4);
renderer.setToneMapping('aces');
renderer.setBloom({ enabled: true, intensity: 0.35 });

const scene = new Scene();
scene.background = { type: 'skybox', blur: 0.3, intensity: 0.9 };

const camera = new PerspectiveCamera(45, canvas.width / canvas.height, 0.05, 50_000);
camera.position.set(0, 2.5, 6);
const controls = new OrbitControls(camera, canvas, { target: [0, 0, 0] });

scene.add(
  new DirectionalLight({
    direction: [0.5, 0.85, 0.4],
    intensity: 2.6,
    castShadow: true,
    shadowMapSize: 2048,
  }),
);

const ground = new Mesh(
  PlaneGeometry.create(20, 20, 1, 1),
  new PbrMaterial({ baseColor: [0.7, 0.72, 0.76, 1], roughness: 0.85, cullMode: 'none' }),
);
ground.position.set(0, -1, 0);
ground.rotation.set(-Math.PI / 2, 0, 0);
ground.castShadow = false;
scene.add(ground);

const cube = new Mesh(
  BoxGeometry.create(1.2, 1.2, 1.2),
  new PbrMaterial({ baseColor: [0.92, 0.72, 0.34, 1], metallic: 0.85, roughness: 0.2 }),
);
scene.add(cube);

renderer.setAnimationLoop((dt, elapsed) => {
  cube.rotation.set(elapsed * 0.5, elapsed * 0.8, 0);
  controls.update(dt);
  renderer.render(scene, camera);
});
```

### Advanced Capabilities

<details>
<summary><strong>100k Zero-Copy GPU-Driven Instancing</strong></summary>

```ts
import { BoxGeometry, DirtyMask, PbrMaterial } from '@gpujs-org/core';

const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.5, 0.5, 0.5),
  material: new PbrMaterial({ metallic: 0.72, roughness: 0.28 }),
  capacity: 100_000,
  transformMode: 'trs',
  gpuCulling: true,
});
pool.setCount(100_000);

// Direct zero-copy write into WASM linear memory (12 floats per instance: pos, quat, scale)
pool.writeTransforms((buf, count, stride) => {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    buf[o] = (i % 316) * 0.92;
    buf[o + 1] = 0;
    buf[o + 2] = Math.floor(i / 316) * 0.92;
    buf[o + 7] = 1; // identity quat w
    buf[o + 8] = buf[o + 9] = buf[o + 10] = 1; // scale
  }
});
pool.markDirtyRange(0, 100_000, DirtyMask.TRANSFORMS);
```

</details>

<details>
<summary><strong>glTF 2.0 &amp; HDR Environment Loading</strong></summary>

```ts
await scene.setEnvironmentHDR('/studio.hdr');
const helmet = await scene.loadGLB('/DamagedHelmet.glb');
```

</details>

<details>
<summary><strong>Dual-Track Picking (GPU ID-Buffer + CPU SAH BVH)</strong></summary>

```ts
// O(1) GPU single-pixel pick with Reverse-Z world-position reconstruction
const hit = await renderer.pick(cssX, cssY, camera);
// -> { nodeId, instanceId, worldPosition: [x, y, z] } | null

// O(1) GPU marquee box pick (deduplicated)
const hits = await renderer.pickRect(x, y, width, height, camera);
// -> Array<{ nodeId, instanceId }>

// Synchronous CPU SAH BVH raycast with interpolated normal & UV
const ray = camera.screenPointToRay(cssX, cssY, cssWidth, cssHeight);
const intersections = scene.raycast(ray, { maxDistance: 500 });
// -> Array<{ nodeId, distance, point, normal, uv, triangleIndex }>
```

</details>

<details>
<summary><strong>Dual-Mode Custom WGSL Material (PBR Hook with Displaced Shadows)</strong></summary>

```ts
import { CustomShaderMaterial, Mesh, PlaneGeometry } from '@gpujs-org/core';

const waveMat = new CustomShaderMaterial({
  mode: 'pbr-hook',
  vertexHookWgsl: `
    fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
      let w = sin(v.position.x * 2.1 + v.time * 2.2) * cos(v.position.y * 2.1 - v.time * 1.6);
      return vec3<f32>(0.0, 0.0, w * custom[0].x);
    }
  `,
  baseColor: [0.22, 0.48, 0.92, 1.0],
  metallic: 0.88,
  roughness: 0.22,
  uniforms: { params: [0.42, 0, 0, 0] },
});

// Validated inside WebGPU error scope; rejects with GpuJsError('SHADER_COMPILATION_ERROR') on syntax error
await renderer.compileCustomMaterial(waveMat);
const waveSheet = new Mesh(PlaneGeometry.create(3.4, 3.4, 56, 56), waveMat);
scene.add(waveSheet);
```

</details>

---

## Architecture

```text
TypeScript SDK (packages/gpujs — 0 runtime deps)
 ├── Scene / Mesh / Material / Light / Camera ──► Binary Command Buffer (1 FFI submit / frame)
 └── InstancedPool (Float32Array views)       ──► Zero-Copy WebAssembly.Memory Linear Views
                                                       │
                                                       ▼
Mojing Rust Core (crates.io/crates/mojing — wgpu + glam + SlotMap)
 ├── Scene Graph (Flat topology + Lazy SAH BVH cache)
 ├── Asset Pipeline (glTF 2.0, Radiance HDR, PNG/JPEG/WebP, Compute IBL & Mipmaps)
 └── Declarative Render Graph:
       ShadowMapPass (Reverse-Z PCF + Culled Instances)
         ──► ComputeCullingPass (6-plane sphere culling -> Indirect Draw Args)
         ──► MainHdrPass (Rgba16Float + 4x/1x MSAA + PBR / Raw & Hook WGSL)
         ──► BloomPass (6-level 13-tap Karis Downsample + 9-tap Tent Upsample)
         ──► ToneMapCompositePass (ACES / AgX / Linear + sRGB Safety)
       On-Demand: GpuPickingPass (Rgba32Uint ID + Reverse-Z Depth Bits)
```

### Repository Structure

```text
gpujs/
├── crates/
│   └── gpujs-wasm/        # wasm-bindgen WebGPU bridge consuming `mojing` from crates.io
├── packages/
│   └── gpujs/             # Zero-dependency TypeScript SDK (@gpujs-org/core) & lazy WebGL2 fallback
├── apps/
│   ├── playground/        # Interactive 6-demo WebGPU Playground (English / Chinese UI)
│   ├── website/           # Landing page (https://gpujs.org/)
│   └── docs/              # Bilingual VitePress developer documentation
├── docs/
│   ├── architecture-adr.md
│   ├── strategy-and-roadmap.md
│   ├── assets/            # Verified Playground screenshots
│   └── briefings/         # Historical milestone technical notes
└── scripts/
    └── build-wasm.mjs     # wasm-pack + wasm-opt -Oz builder with gzip size budget check
```

---

## Building & Testing from Source

### Prerequisites

- **Rust** (stable, edition 2024) with `wasm32-unknown-unknown` target:
  ```bash
  rustup target add wasm32-unknown-unknown
  cargo install wasm-pack
  ```
- **Binaryen `wasm-opt`** (optional but recommended for `-Oz` optimization, e.g., `brew install binaryen`)
- **Node.js 20+** (verified on Node 22 with `npm`, `pnpm`, and `bun`)

### Build & Run

```bash
# 1. Install JS workspace dependencies
npm install

# 2. Build WASM core, TypeScript SDK, and Playground
npm run build:wasm
npm run build:sdk
npm run build:playground

# 3. Launch the interactive WebGPU Playground (6 demos, EN/中文 UI)
npm run dev

# 4. Run the Native desktop demo (Metal / Vulkan / DX12) in the standalone Mojing repo
#    https://github.com/mojing-org/mojing
#    cargo run -p mojing-native --example desktop_demo
```

### Test Suite & CI Quality Gates

```bash
# 1. WASM bridge Rust unit tests (resolving `mojing` directly from crates.io)
cargo test --workspace --lib

# 2. TypeScript strict type checking & ALL JS/tooling test suites (SDK, Playground, Website, Docs, CI/Budgets)
npm run typecheck
npm run test:all

# 3. Constitutional bundle size (< 500 KB WASM gzip, < 60 KB WebGL2 gzip), 0 KB isolation & version parity check
npm run check:budgets

# 4. Real npm tarball pack + isolated TypeScript & Vite 6 consumer smoke build
npm run publish:check
```

> Native Rust core unit tests (52 tests) and all 7 Headless Golden Image regression suites live in [`mojing-org/mojing`](https://github.com/mojing-org/mojing) (`cargo test --workspace`).

---

## Documentation & Community

- **Online Developer Documentation**: [English Docs (`gpujs.org/docs/`)](https://gpujs.org/docs/) · [简体中文文档 (`gpujs.org/docs/zh/`)](https://gpujs.org/docs/zh/)
- **3D Fundamentals**: [English Track](https://gpujs.org/docs/fundamentals/3d-math-and-transforms.html) · [零基础 3D 必修](https://gpujs.org/docs/zh/fundamentals/3d-math-and-transforms.html)
- **WebGL2 Compatibility & Mobile Guide**: [English](https://gpujs.org/docs/concepts/webgl2-compatibility.html) · [简体中文](https://gpujs.org/docs/zh/concepts/webgl2-compatibility.html)
- **Contributing & Security**: [Contributing Guide (`CONTRIBUTING.md`)](https://github.com/mojing-org/gpujs/blob/main/CONTRIBUTING.md) · [Security Policy (`SECURITY.md`)](https://github.com/mojing-org/gpujs/blob/main/SECURITY.md) · [Changelog (`CHANGELOG.md`)](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/CHANGELOG.md)
- [Architecture Decision Records (`docs/architecture-adr.md`)](https://github.com/mojing-org/gpujs/blob/main/docs/architecture-adr.md)
- [Strategy & Roadmap (`docs/strategy-and-roadmap.md`)](https://github.com/mojing-org/gpujs/blob/main/docs/strategy-and-roadmap.md)
- **WebGPU Deep-Dive Briefings** (Online: [English](https://gpujs.org/docs/reference/briefings.html) · [简体中文](https://gpujs.org/docs/zh/reference/briefings.html)):
  - [wgpu Resource Model & Reverse-Z](https://gpujs.org/docs/briefings/wgpu-and-reverse-z.html)
  - [WGSL PBR & Compute HDR IBL](https://gpujs.org/docs/briefings/wgsl-pbr-and-ibl-compute.html)
  - [GPU-Driven Compute Culling & Indirect Draw](https://gpujs.org/docs/briefings/gpu-driven-culling-indirect.html)
  - [Declarative Render Graph, Reverse-Z PCF Shadows & Karis Bloom](https://gpujs.org/docs/briefings/render-graph-shadows-bloom.html)
  - [Dual-Track Picking (SAH BVH + GPU ID-Buffer) & Custom WGSL](https://gpujs.org/docs/briefings/dual-picking-and-custom-wgsl.html)
  - [WASM Size Budgeting & Multi-Package-Manager Distribution](https://gpujs.org/docs/briefings/wasm-perf-and-release.html)

---

## Roadmap

- **v0.1.1 (Current)**: Cook-Torrance PBR, Compute HDR IBL, glTF 2.0, GPU-Driven 100k+ Instancing, Declarative Render Graph, Reverse-Z PCF Soft Shadows, MSAA 4×, Karis Mipmap Bloom, ACES/AgX, Dual-Track Picking, Dual-Mode Custom WGSL, `OrbitControls`, isolated lazy WebGL2 mobile fallback, and 6-demo Playground.
- **v0.2 (Planned)**: First-class public Compute Shader API (zero-copy StorageBuffer ↔ RenderPass interop for GPU particles/simulations), native GPU Radix-Sort 3D Gaussian Splatting (3DGS), million-point cloud rendering, and declarative node-material prototype.
- **v0.3 (Planned)**: Industrial CAD / Digital Twin capabilities — Meshlets & hierarchical LOD, real-time clipping planes, edge/wireframe overlays, optional `OffscreenCanvas` Web Worker rendering, and React/Vue ecosystem adapters.

---

## License

Dual-licensed under either of:

- Apache License, Version 2.0 ([LICENSE-APACHE](https://github.com/mojing-org/gpujs/blob/main/LICENSE-APACHE))
- MIT License ([LICENSE-MIT](https://github.com/mojing-org/gpujs/blob/main/LICENSE-MIT))

at your option.
