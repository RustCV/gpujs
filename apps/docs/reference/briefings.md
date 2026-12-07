# Engineering Briefings

Alongside this developer documentation, the `gpujs` repository includes **six deep-dive technical briefings** covering the Rust/`wgpu` internals, WGSL math, GPU-driven culling algorithms, Render Graph design, dual-track picking, and WASM binary size auditing.

::: info Language Note
The six engineering briefings are currently authored in **Simplified Chinese (`zh-CN`)** and published directly inside the Chinese section of this documentation site as well as in the GitHub repository.
:::

## Briefing Index

| # | Topic & Summary | Read Online (Chinese) | GitHub Markdown Source |
| --- | --- | --- | --- |
| **01** | **wgpu Resource Model & Reverse-Z Precision** — Bind group layout hierarchy (`@group(0)/(1)/(2)`), 16-byte `#[repr(C)]` `bytemuck` alignment invariants, and IEEE-754 floating-point precision analysis of Reverse-Z `[1, 0]` `Depth32Float`. | [01 · wgpu 资源模型与 Reverse-Z](/zh/briefings/01-wgpu-and-reverse-z) | [01-wgpu-and-reverse-z.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/01-wgpu-and-reverse-z.md) |
| **02** | **WGSL Metallic-Roughness PBR & Compute IBL** — Cook-Torrance GGX / Smith-Schlick / Fresnel BRDF implementation, WebGPU uniformity analysis rules, and GPU compute shaders for diffuse irradiance, GGX prefiltered specular cubemaps, and BRDF LUT generation. | [02 · WGSL PBR 与 Compute IBL](/zh/briefings/02-wgsl-pbr-and-ibl-compute) | [02-wgsl-pbr-and-ibl-compute.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/02-wgsl-pbr-and-ibl-compute.md) |
| **03** | **GPU-Driven Frustum Culling & Indirect Drawing** — 48-byte TRS vs 64-byte `Mat4` bandwidth trade-offs (`4.8 MB/frame` vs `6.4 MB/frame`), compute bounding-sphere culling (`70%` culled on 100k cubes), atomic stream compaction, and `drawIndexedIndirect` submission. | [03 · GPU-Driven 剔除与间接绘制](/zh/briefings/03-gpu-driven-culling-indirect) | [03-gpu-driven-culling-indirect.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/03-gpu-driven-culling-indirect.md) |
| **04** | **Declarative Render Graph, Shadows & Mipmap Bloom** — 5-pass HDR Render Graph orchestration, Reverse-Z orthographic PCF shadow bias tuning, dynamic `4×` / `1×` MSAA resource lifecycle, 6-level Karis Bloom, and ACES vs AgX tone mapping. | [04 · Render Graph、阴影与 Bloom](/zh/briefings/04-render-graph-shadows-bloom) | [04-render-graph-shadows-bloom.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/04-render-graph-shadows-bloom.md) |
| **05** | **Dual-Track Picking (SAH BVH + GPU ID-Buffer) & Custom WGSL** — Lazy per-geometry Rust SAH BVH construction (`< 0.5 ms` on 50k triangles), async FIFO GPU ID-Buffer readbacks (`pick` / `pickRect`), and dual-mode Raw + PBR-Hook WGSL compilation with non-destructive error scopes. | [05 · 双轨拾取与自定义 WGSL](/zh/briefings/05-dual-picking-and-custom-wgsl) | [05-dual-picking-and-custom-wgsl.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/05-dual-picking-and-custom-wgsl.md) |
| **06** | **WASM Size Optimization, SIMD128 & Release Engineering** — `opt-level = "z"`, LTO, `wasm-opt`, build-time WGSL minification, verified size audit (`328.6 KB` Brotli-11 / `418.3 KB` gzip-9 / `1,053.2 KB` raw), and zero-dependency `@gpujs-org/core` packaging. | [06 · WASM 体积审计与分发](/zh/briefings/06-wasm-perf-and-release) | [06-wasm-perf-and-release.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/06-wasm-perf-and-release.md) |

## Additional Architectural Resources

- [Engine Architecture Overview](/reference/architecture) — High-level summary of the two-tier JS↔WASM bridge, Rust workspace crates, and 5-pass Render Graph.
- [API Reference](/reference/api) — Complete TypeScript API reference for `@gpujs-org/core`.
- [Live Playground](https://gpujs.org/playground/?demo=pbr) — Interactive browser demos showcasing PBR, 100k GPU-driven instancing, dual-track picking, and custom WGSL shaders.
