# Changelog

All notable changes to `@gpujs-org/core` are documented in this file.

## [0.1.0] - 2026-12-07

### Added
- **Core Scene Graph & Reverse-Z Renderer**: SlotMap-backed flat scene hierarchy, batched 4-byte-aligned binary Command Buffer (1 JS→WASM crossing/frame), Right-Handed Y-up + Reverse-Z `[1, 0]` (`Depth32Float`), and structured `GpuJsError` diagnostics.
- **Cook-Torrance PBR, Compute HDR IBL & glTF 2.0**: Directional/Point/Spot lighting, GPU Compute IBL prefiltering (Irradiance, Prefiltered Specular, BRDF LUT), native Rust `.glb` / `.hdr` / PNG / JPEG / WebP decoders, GPU compute mipmaps, alpha blending, and transparent canvas support.
- **GPU-Driven 100k+ Instancing**: Zero-copy `InstancedPool` writing compact 48-byte TRS transforms directly into `WebAssembly.Memory` (auto-rebinding across `memory.grow()`), 6-plane Compute frustum culling, and single-call `draw_indexed_indirect`.
- **Declarative 5-Pass HDR Render Graph**: Texel-snapped Reverse-Z rotated Poisson PCF soft shadows (including culled instanced shadows), 4×/1× MSAA, 6-level Karis-averaged Mipmap Bloom, and selectable ACES Filmic / AgX / Linear tone mapping.
- **Dual-Track Picking**: Lazy flat 8-bin SAH BVH CPU raycaster (`< 0.5 ms` on 50k+ triangles) and O(1) `Rgba32Uint` GPU ID-buffer single-pixel `pick()` + deduplicated marquee `pickRect()` with Reverse-Z world-position reconstruction.
- **Dual-Mode `CustomShaderMaterial` & `OrbitControls`**: Raw WGSL and PBR Hook shaders (with matching displaced PCF shadow casting and non-destructive `push_error_scope` validation), plus zero-dependency damped `OrbitControls`.
- **WASM SIMD128 & Size Optimization**: Compile-time WGSL minification, `wasm32` `simd128`, LTO, and `wasm-opt -Oz --converge` delivering a `418.3 KB` gzip-9 (`328.6 KB` brotli-11) `.wasm` core with zero runtime npm dependencies.
