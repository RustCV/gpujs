# 深度技术简报索引（01–06）

除了面向业务开发者的入门指南、核心概念与实战教程之外，`gpujs` 还配套沉淀了 **6 篇 WebGPU / Rust 底层工程简报**，系统拆解 `wgpu` 资源布局、WGSL PBR 数学、GPU-Driven 剔除、Render Graph 管线、双轨拾取以及 WASM 体积优化。

所有 6 篇简报均已直接集成到本文档站中，可在左侧边栏或下表直接在线阅读。

## 简报目录

| 编号 | 主题与核心内容 | 在线阅读 | GitHub 源码 |
| --- | --- | --- | --- |
| **01** | **wgpu 资源模型与 Reverse-Z 深度精度** — 三级 BindGroup 分层（`@group(0)/(1)/(2)`）、16 字节 `#[repr(C)]` `bytemuck` 对齐铁律，以及 Reverse-Z `[1, 0]` `Depth32Float` 的 IEEE-754 浮点精度分析。 | [01 · wgpu 资源模型与 Reverse-Z](/zh/briefings/01-wgpu-and-reverse-z) | [01-wgpu-and-reverse-z.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/01-wgpu-and-reverse-z.md) |
| **02** | **WGSL 金属度-粗糙度 PBR 与 Compute IBL** — Cook-Torrance GGX / Smith-Schlick / Fresnel BRDF 实现、WebGPU 一致性分析（Uniformity Analysis）规则，以及基于 Compute Shader 的漫反射辐照度、GGX 预过滤高光与 BRDF LUT 离线/运行时生成。 | [02 · WGSL PBR 与 Compute IBL](/zh/briefings/02-wgsl-pbr-and-ibl-compute) | [02-wgsl-pbr-and-ibl-compute.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/02-wgsl-pbr-and-ibl-compute.md) |
| **03** | **GPU-Driven 视锥剔除与间接绘制** — 48 字节 TRS 与 64 字节 `Mat4` 带宽对比（每帧 `4.8 MB` vs `6.4 MB`）、Compute 包围球剔除（10 万立方体基准剔除 `70%`）、原子流压缩与 `drawIndexedIndirect` 单次合批绘制。 | [03 · GPU-Driven 剔除与间接绘制](/zh/briefings/03-gpu-driven-culling-indirect) | [03-gpu-driven-culling-indirect.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/03-gpu-driven-culling-indirect.md) |
| **04** | **声明式 Render Graph、阴影与 Mipmap Bloom** — 5-Pass HDR Render Graph 编排、Reverse-Z 正交 PCF 软阴影偏移调优、动态 `4×` / `1×` MSAA 资源生命周期、6 级 Karis Bloom 及 ACES vs AgX 色调映射。 | [04 · Render Graph、阴影与 Bloom](/zh/briefings/04-render-graph-shadows-bloom) | [04-render-graph-shadows-bloom.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/04-render-graph-shadows-bloom.md) |
| **05** | **双轨拾取（SAH BVH + GPU ID-Buffer）与自定义 WGSL** — 按需懒构建 Rust SAH BVH（5 万三角形 `< 0.5 ms`）、异步 FIFO GPU ID-Buffer 单像素与框选回读，以及 Raw + PBR-Hook 双模式 WGSL 非破坏性编译管线。 | [05 · 双轨拾取与自定义 WGSL](/zh/briefings/05-dual-picking-and-custom-wgsl) | [05-dual-picking-and-custom-wgsl.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/05-dual-picking-and-custom-wgsl.md) |
| **06** | **WASM 体积优化、SIMD128 与发布工程** — `opt-level = "z"`、LTO、`wasm-opt`、编译期 WGSL 压缩、实测体积审计（`328.6 KB` Brotli-11 / `418.3 KB` gzip-9 / `1,053.2 KB` 原始）以及零依赖 `@gpujs-org/core` 分发验证。 | [06 · WASM 体积审计与分发](/zh/briefings/06-wasm-perf-and-release) | [06-wasm-perf-and-release.md](https://github.com/gpujs-org/gpujs/blob/main/docs/briefings/06-wasm-perf-and-release.md) |

## 相关参考资料

- [底层架构总览](/zh/reference/architecture) — 双层 JS↔WASM 桥接、Rust Workspace 模块划分与 5-Pass Render Graph 概览。
- [核心 API 速查表](/zh/reference/api) — `@gpujs-org/core` 全部公开 TypeScript API 参考。
- [在线交互演示台](https://gpujs.org/playground/?demo=pbr&lang=zh) — 直接在浏览器中体验 PBR、10 万级 GPU 实例化、双轨拾取与自定义 WGSL。
