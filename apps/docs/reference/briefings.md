# Engineering Briefings

Alongside this developer documentation, `gpujs` ships **six deep-dive technical briefings** covering the Rust/`wgpu` internals, WGSL math, GPU-driven culling algorithms, Render Graph design, dual-track picking, and WASM binary size auditing.

All six briefings are integrated directly into this documentation site in both **English** and **Simplified Chinese**—open them from the left sidebar or the index below.

## Briefing Index

| Topic & Summary | Read Online | GitHub Markdown Source |
| --- | --- | --- |
| **wgpu Resource Model & Reverse-Z Precision** — Bind group layout hierarchy (`@group(0)/(1)/(2)`), 16-byte `#[repr(C)]` `bytemuck` alignment invariants, and IEEE-754 floating-point precision analysis of Reverse-Z `[1, 0]` `Depth32Float`. | [wgpu Resource Model & Reverse-Z](/briefings/wgpu-and-reverse-z) | [wgpu-and-reverse-z.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/wgpu-and-reverse-z.md) |
| **WGSL Metallic-Roughness PBR & Compute IBL** — Cook-Torrance GGX / Smith-Schlick / Fresnel BRDF implementation, WebGPU uniformity analysis rules, and GPU compute shaders for diffuse irradiance, GGX prefiltered specular cubemaps, and BRDF LUT generation. | [WGSL PBR & Compute IBL](/briefings/wgsl-pbr-and-ibl-compute) | [wgsl-pbr-and-ibl-compute.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/wgsl-pbr-and-ibl-compute.md) |
| **GPU-Driven Frustum Culling & Indirect Drawing** — 48-byte TRS vs 64-byte `Mat4` bandwidth trade-offs (`4.8 MB/frame` vs `6.4 MB/frame`), compute bounding-sphere culling (`70%` culled on 100k cubes), atomic stream compaction, and `drawIndexedIndirect` submission. | [GPU-Driven Culling & Indirect Draw](/briefings/gpu-driven-culling-indirect) | [gpu-driven-culling-indirect.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/gpu-driven-culling-indirect.md) |
| **Declarative Render Graph, Shadows & Mipmap Bloom** — 5-pass HDR Render Graph orchestration, Reverse-Z orthographic PCF shadow bias tuning, dynamic `4×` / `1×` MSAA resource lifecycle, 6-level Karis Bloom, and ACES vs AgX tone mapping. | [Render Graph, Shadows & Bloom](/briefings/render-graph-shadows-bloom) | [render-graph-shadows-bloom.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/render-graph-shadows-bloom.md) |
| **Dual-Track Picking (SAH BVH + GPU ID-Buffer) & Custom WGSL** — Lazy per-geometry Rust SAH BVH construction (`< 0.5 ms` on 50k triangles), async FIFO GPU ID-Buffer readbacks (`pick` / `pickRect`), and dual-mode Raw + PBR-Hook WGSL compilation with non-destructive error scopes. | [Dual Picking & Custom WGSL](/briefings/dual-picking-and-custom-wgsl) | [dual-picking-and-custom-wgsl.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/dual-picking-and-custom-wgsl.md) |
| **WASM Size Optimization, SIMD128 & Release Engineering** — `opt-level = "z"`, LTO, `wasm-opt`, build-time WGSL minification, verified size audit (`328.3 KB` Brotli-11 / `418.7 KB` gzip-9 / `1,053.7 KB` raw), and zero-dependency `@gpujs-org/core` packaging. | [WASM Budgeting & Distribution](/briefings/wasm-perf-and-release) | [wasm-perf-and-release.md](https://github.com/mojing-org/gpujs/blob/main/apps/docs/briefings/wasm-perf-and-release.md) |

## Additional Architectural Resources

- [Engine Architecture Overview](/reference/architecture) — High-level summary of the two-tier JS↔WASM bridge, Rust workspace crates, and 5-pass Render Graph.
- [API Reference](/reference/api) — Complete TypeScript API reference for `@gpujs-org/core`.
- [Live Playground](https://gpujs.org/playground/?demo=pbr) — Interactive browser demos showcasing PBR, 100k GPU-driven instancing, dual-track picking, and custom WGSL shaders.
