# Changelog

All notable changes to `@gpujs-org/core` are documented in this file.

## [0.1.1] - 2026-12-08

### Added
- **Isolated Lazy-Loaded WebGL2 Compatibility Backend (`ADR-011`)**:
  - Physically isolated, zero-dependency pure-TypeScript WebGL2 + GLSL ES 3.00 compatibility backend (`packages/gpujs/src/backends/webgl2/`) delivering full SDK API parity on mobile WebViews, Android/HarmonyOS devices without a WebGPU adapter, older Safari, and Firefox while keeping Rust crates (`crates/`) 100% WebGPU/Native-only.
  - **Pre-WASM Capability Probe**: `WebGPURenderer.create()` probes `navigator.gpu` and `requestAdapter()` (including automatic `high-performance` → unconstrained retry) *before* downloading `gpujs_wasm_bg.wasm`. Non-WebGPU devices skip the ~1 MB `.wasm` download completely and lazy-load only the `~28 KB` gzip (`~24 KB` Brotli) WebGL2 chunk, while WebGPU-capable browsers incur **`0 KB`** WebGL2 overhead.
  - **New Renderer Options & Runtime Inspection**: Added `fallback?: 'webgl2' | 'none'` (default `'webgl2'`), `backend?: 'auto' | 'webgpu' | 'webgl2'` (default `'auto'`), read-only `renderer.backend` (`'webgpu' | 'webgl2'`), and exported types `RendererBackendKind`, `RendererBackendPreference`, and `RendererFallbackMode`.
  - **Optional WebGL2 Custom Shader Overrides**: Added optional `vertexGlsl` and `fragmentGlsl` (GLSL ES 3.00) fields to `CustomShaderMaterialOptions` with safe automatic PBR approximation fallback when only WGSL is provided.
  - Pure-TS binary `.glb` & Radiance `.hdr` decoders, CPU 6-plane frustum culling + hardware `drawElementsInstanced` for `InstancedPool`, CPU SAH BVH raycasting, and offscreen GPU ID picking inside the lazy WebGL2 chunk.
- **Automated CI Quality Gate & Constitutional Budget Enforcement**:
  - Added `.github/workflows/ci.yml` (Rust unit tests, pinned `wasm-pack v0.15.1` WASM build, SDK build, strict typecheck, full workspace test suites, VitePress + Website + Playground build, budget/isolation checks, and real `.tgz` consumer Vite 6 smoke verification) and tag-triggered `.github/workflows/release.yml`.
  - Added `scripts/verify-budgets.mjs` (`npm run check:budgets`) verifying WASM `< 500 KB` gzip, lazy WebGL2 chunk `< 60 KB` gzip, `0 KB` eager WebGL2 leakage, zero runtime dependencies, and 4-manifest version lockstep.
  - Added open-source community documentation (`CONTRIBUTING.md`, `SECURITY.md`, GitHub Issue & Pull Request templates).
- **Comprehensive Bilingual Developer Documentation & Mobile Playground UX**:
  - Added dedicated English & Simplified Chinese **WebGL2 Compatibility & Mobile Guides** (`concepts/webgl2-compatibility`), synchronized all API/architecture/tutorial pages, and fixed broken Playground demo links in Chinese docs.
  - Added responsive mobile HUD collapse (`<= 768px`) and mobile hamburger navigation across Playground and Website.

## [0.1.0] - 2026-12-07

### Added
- **Core Scene Graph & Reverse-Z Renderer**: SlotMap-backed flat scene hierarchy, batched 4-byte-aligned binary Command Buffer (1 JS→WASM crossing/frame), Right-Handed Y-up + Reverse-Z `[1, 0]` (`Depth32Float`), and structured `GpuJsError` diagnostics.
- **Cook-Torrance PBR, Compute HDR IBL & glTF 2.0**: Directional/Point/Spot lighting, GPU Compute IBL prefiltering (Irradiance, Prefiltered Specular, BRDF LUT), native Rust `.glb` / `.hdr` / PNG / JPEG / WebP decoders, GPU compute mipmaps, alpha blending, and transparent canvas support.
- **GPU-Driven 100k+ Instancing**: Zero-copy `InstancedPool` writing compact 48-byte TRS transforms directly into `WebAssembly.Memory` (auto-rebinding across `memory.grow()`), 6-plane Compute frustum culling, and single-call `draw_indexed_indirect`.
- **Declarative 5-Pass HDR Render Graph**: Texel-snapped Reverse-Z rotated Poisson PCF soft shadows (including culled instanced shadows), 4×/1× MSAA, 6-level Karis-averaged Mipmap Bloom, and selectable ACES Filmic / AgX / Linear tone mapping.
- **Dual-Track Picking**: Lazy flat 8-bin SAH BVH CPU raycaster (`< 0.5 ms` on 50k+ triangles) and O(1) `Rgba32Uint` GPU ID-buffer single-pixel `pick()` + deduplicated marquee `pickRect()` with Reverse-Z world-position reconstruction.
- **Dual-Mode `CustomShaderMaterial` & `OrbitControls`**: Raw WGSL and PBR Hook shaders (with matching displaced PCF shadow casting and non-destructive `push_error_scope` validation), plus zero-dependency damped `OrbitControls`.
- **WASM SIMD128 & Size Optimization**: Compile-time WGSL minification, `wasm32` `simd128`, LTO, and `wasm-opt -Oz --converge` delivering a `418.3 KB` gzip-9 (`328.6 KB` brotli-11) `.wasm` core with zero runtime npm dependencies.
