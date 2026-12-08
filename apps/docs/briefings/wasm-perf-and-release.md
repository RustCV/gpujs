# WASM Size Budgeting, SIMD128 & Multi-Package-Manager Distribution

> **Topic**: WASM binary optimization, SIMD128 acceleration, and cross-bundler release engineering
> **Audience**: Engineers shipping production WebGPU/WASM libraries under strict download-size budgets and modern JS package-manager ecosystems.

## 1. WASM & WebGL2 Binary Size Audit (Verified `v0.1.1`)

With the full feature set enabled—**Cook-Torrance PBR, GPU Compute HDR IBL, Rust-native glTF 2.0 / HDR / PNG / JPEG / WebP decoding, 100k GPU-driven instancing, declarative 5-pass HDR Render Graph, Reverse-Z PCF soft shadows, 6-level Karis Mipmap Bloom, ACES/AgX tone mapping, SAH BVH raycasting, GPU ID-Buffer picking, and dual-mode Custom WGSL**—the verified `v0.1.1` artifacts stay comfortably inside every download budget (`npm run check:budgets`):

| Artifact | Measured Size | Size Ceiling | Headroom |
| --- | --- | --- | --- |
| **Core `.wasm` (Raw)** | `1,053.7 KB` | — | — |
| **Core `.wasm` (gzip-9)** | **`418.7 KB`** | `500.0 KB` | **`81.3 KB` (16.3%)** |
| **Core `.wasm` (Brotli-11)** | **`328.3 KB`** | — | — |
| **SDK ESM Entry (gzip-9)** | **`29.8 KB`** (`0 KB` eager WebGL2) | — | — |
| **Lazy WebGL2 Chunk (gzip-9)** | **`28.2 KB`** (`23.8 KB` Brotli-11) | `60.0 KB` | **`31.8 KB` (53.0%)** |

### Core Size-Reduction Techniques

1. **Cargo Release Profile ([Cargo.toml](https://github.com/mojing-org/gpujs/blob/main/Cargo.toml))**:
   - `lto = true` (whole-program cross-crate dead-code elimination across `wgpu`, `glam`, `gltf`, and `image`)
   - `opt-level = "z"` (optimize aggressively for binary size)
   - `codegen-units = 1` (maximize LLVM inlining and duplicate-code merging)
   - `panic = "abort"` (strip WASM stack-unwinding tables completely)
2. **Minimal Dependency Feature Flags**:
   - `wgpu = { features = ["webgpu"] }`: Compiles only the native browser WebGPU backend into WASM without bundling a heavy Rust-side WebGL2 shim (saving `> 300 KB`). Mobile fallback lives in an isolated, lazy-loaded TypeScript chunk (`28.2 KB` gzip) that WebGPU browsers never download.
   - `image = { default-features = false, features = ["png", "jpeg", "webp"] }`: Ships only real-world glTF texture formats, omitting TIFF/GIF/BMP/EXR/AVIF decoders.
   - `gltf = { default-features = false, features = ["import", "utils", "names"] }`: Strips unused JSON serialization features.
3. **Compile-Time WGSL Minification & Binaryen `wasm-opt -Oz` ([crates/gpujs-wasm/Cargo.toml](https://github.com/mojing-org/gpujs/blob/main/crates/gpujs-wasm/Cargo.toml))**:
   - Build-time WGSL comment/whitespace stripping trims embedded shader strings without altering runtime semantics.
   - `[package.metadata.wasm-pack.profile.release]` enables SIMD128 and runs `wasm-opt -Oz` with bulk-memory and non-trapping float-to-int instructions.
   - [scripts/build-wasm.mjs](https://github.com/mojing-org/gpujs/blob/main/scripts/build-wasm.mjs) prints raw/gzip/Brotli reports on every build and fails automatically if the `500.0 KB` gzip ceiling is exceeded.

## 2. Multi-Package-Manager & Bundler Compatibility Matrix

Running `npm pack --dry-run` during release verification uncovered a subtle `wasm-pack` packaging trap:

- **Root cause**: `wasm-pack build` writes a `.gitignore` containing `*` inside `packages/gpujs/wasm/`. Even when `packages/gpujs/package.json` explicitly lists `"wasm"` in `"files"`, `npm pack` honors that nested `.gitignore` and silently omits the `.wasm` binary and glue `.js` from the published tarball.
- **Permanent fix**:
  1. [scripts/build-wasm.mjs](https://github.com/mojing-org/gpujs/blob/main/scripts/build-wasm.mjs) deletes `packages/gpujs/wasm/.gitignore` and `packages/gpujs/wasm/package.json` right after compilation (the repository root `.gitignore` still keeps generated artifacts out of Git).
  2. [packages/gpujs/package.json](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/package.json) exports `"./wasm/*": "./wasm/*"` while keeping **`0` external runtime npm dependencies**.
- **Verified consumer build matrix (real tarball `gpujs-org-core-0.1.1.tgz` + Vite)**:
  - `npm install` + `vite build`: Passes (emits `gpujs_wasm_bg.wasm` and isolated lazy `webgl2-*.js` chunk)
  - `pnpm install` + `vite build`: Passes
  - `bun install` + `vite build`: Passes

## 3. Release Quality Verification Checklist

Every `@gpujs-org/core` release is gated by automated dual-target verification across Rust, TypeScript, and headless GPUs:

- **Zero-dependency TypeScript SDK (`packages/gpujs`)**:
  - `WebGPURenderer`, 4-byte-aligned binary Command Buffer (1 JS → WASM call per frame), zero-copy `InstancedPool` linear-memory views, `OrbitControls`, `CustomShaderMaterial`, structured `GpuJsError`, `FinalizationRegistry` cleanup, and Pre-WASM isolated lazy WebGL2 fallback.
- **Dual-target automated testing (Headless Native GPU + Browser WebGPU)**:
  - `mojing-core` Rust unit tests: **52 / 52 passing** (math matrices, Reverse-Z, Command Buffer codecs, 8-bin SAH BVH `< 0.5 ms` on 50k triangles, Render Graph topology, shadow texel snapping, picking alignment/unprojection, custom WGSL composition and error line parsing).
  - `mojing-native` headless GPU & Golden Image integration tests: **7 / 7 passing** (Hierarchy, PBR & IBL, 100k Instancing, Alpha Blend sorting, Shadows & HDR Post-Processing, GPU Picking + BVH + Broken WGSL recovery, Raw + PBR-Hook Custom WGSL).
  - Interactive Playground (**6 live demos**: Demo 0 through Demo 5) verified at **60.0 FPS** with **0 WebGPU validation warnings**.
- **Comprehensive Bilingual Documentation**:
  - 6 beginner-friendly 3D Fundamentals lessons + 6 deep-dive WebGPU engineering briefings in both English and Simplified Chinese, paired with full Rustdoc, WGSL, and TSDoc coverage (`cargo doc --no-deps` with 0 warnings).
