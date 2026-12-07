# Technical Briefing 06 — WASM Size Budgeting, Packaging Matrix & v0.1 Release Hardening

> **Milestone**: v0.1 / Week 6 (Release Hardening & Convergence)
> **Audience**: Rust/WASM engineers shipping production WebGPU libraries under strict bundle-size budgets and multi-package-manager ecosystems.

---

## 1. WASM 二进制体积审计（严格守住 `< 500 KB gzip` 宪法红线）

在包含完整 **Cook-Torrance PBR、GPU Compute IBL 生成、Rust 原生 glTF 2.0/HDR/PNG/JPEG/WebP 解码、100k GPU-Driven Instancing、Declarative Render Graph、Reverse-Z PCF 软阴影、6 级 Mipmap Bloom、ACES/AgX、SAH BVH 光线求交、GPU ID-Buffer 拾取、双模式 Custom WGSL** 全套能力后，我们的最终 `.wasm` 产物实测体积为：

| 指标 | 实测大小 | 宪法预算上限 (`specs/constitution.md`) | 余量 |
| --- | --- | --- | --- |
| **Raw `.wasm`** | `1,129.0 KB` (`1,156,120 B`) | — | — |
| **Gzip (level 9)** | **`443.9 KB`** | `500.0 KB` | **`56.1 KB` (11.2%)** |
| **Vite Prod Gzip (level 6)** | **`454.98 KB`** | `500.0 KB` | **`45.0 KB` (9.0%)** |

### 核心瘦身策略

1. **Cargo Release Profile（[Cargo.toml](https://github.com/gpujs-org/gpujs/blob/main/)）**：
   - `lto = true`（全图跨 crate 死代码消除，大幅裁剪 `wgpu` / `glam` / `gltf` / `image` 未使用路径）
   - `opt-level = "z"`（优先最小代码体积）
   - `codegen-units = 1`（最大化 LLVM 内联与合并优化机会）
   - `panic = "abort"`（彻底移除 WASM unwinding 栈展开表）
2. **依赖最小特性集（Minimal Feature Flags）**：
   - `wgpu = { features = ["webgpu"] }`：在 WASM 侧仅启用原生 WebGPU 后端，不引入 WebGL2 兼容垫片（省下 > 300 KB）。
   - `image = { default-features = false, features = ["png", "jpeg", "webp"] }`：精准启用 glTF 常见纹理格式，剔除 TIFF/GIF/BMP/EXR/AVIF 解码器。
   - `gltf = { default-features = false, features = ["import", "utils", "names"] }`：关闭 JSON 扩展序列化与多余特性。
3. **Binaryen `wasm-opt -Oz` 后处理（[crates/gpujs-wasm/Cargo.toml](https://github.com/gpujs-org/gpujs/blob/main/)）**：
   - `[package.metadata.wasm-pack.profile.release]` 显式配置 `wasm-opt = ["-Oz", "--enable-bulk-memory", "--enable-nontrapping-float-to-int"]`。
   - [scripts/build-wasm.mjs](https://github.com/gpujs-org/gpujs/blob/main/) 每次构建自动输出 `raw` / `gzip` 体积报告并校验 `500.0 KB` 宪法阈值。

---

## 2. 多包管理器与打包器兼容矩阵（踩坑实录）

在 Week 6 发布加固期间，执行 `npm pack --dry-run` 暴露了一个极易被忽视的 `wasm-pack` 打包陷阱：

- **问题根因**：`wasm-pack build` 默认在输出目录 `packages/gpujs/wasm/` 内生成一份内容为 `*` 的 `.gitignore`。即使 `packages/gpujs/package.json` 的 `"files"` 字段明确列出了 `"wasm"`，`npm pack` 仍会遵循子目录 `.gitignore` 将整个 `.wasm` 和粘合 `.js` 静默忽略，导致发布后的 tarball 里完全丢失 WASM 二进制！
- **根治修复**：
  1. 在 [scripts/build-wasm.mjs](https://github.com/gpujs-org/gpujs/blob/main/) 构建结束后自动删除 `packages/gpujs/wasm/.gitignore` 与 `packages/gpujs/wasm/package.json`（Git 仓库依然由根目录 `.gitignore` 忽略 `packages/gpujs/wasm/`）。
  2. 在 [packages/gpujs/package.json](https://github.com/gpujs-org/gpujs/blob/main/) 中导出 `"./wasm/*": "./wasm/*"`，同时保持 `packages/gpujs` **零运行时 npm 依赖**。
- **实测消费端构建矩阵（独立消费端打包 `gpujs-0.1.0.tgz` + Vite 6）**：
  - `npm install` + `vite build`：通过（自动将 `gpujs_wasm_bg.wasm` 打包进 `dist/assets/`）
  - `pnpm install` + `vite build`：通过
  - `bun install` + `vite build`：通过

---

## 3. v0.1 架构收敛总览与 Definition of Done 核对

历经 5 份完整 SDD 规范（`001` ~ `005`）与严格 TDD（Red → Green → Refactor），`gpujs v0.1` 全部验收指标达成：

- **零外部运行时依赖的 TypeScript SDK (`packages/gpujs`)**：
  - `WebGPURenderer`、批处理二进制 Command Buffer（每帧仅 1 次 JS → WASM 跨界）、`InstancedPool` 线性内存零拷贝写入、`OrbitControls`、`CustomShaderMaterial`、结构化 `GpuJsError`、`FinalizationRegistry` 兜底回收。
- **双端验证闭环（Headless Native GPU + Chrome WebGPU）**：
  - `gpujs-core` 单元测试：**51 / 51 通过**（含数学矩阵、Reverse-Z、Command Buffer 编解码、8-bin SAH BVH 50k 面 `< 0.5 ms`、Render Graph 拓扑、Shadow Texel Snapping、Picking 对齐与反投影、Custom WGSL 拼接与行号解析）。
  - `gpujs-native` Headless GPU & Golden Image 集成测试：**7 / 7 通过**（Hierarchy、PBR & IBL、100k Instancing、Alpha Blend 排序、Shadows & HDR Post-Processing、GPU Picking + BVH + Broken WGSL 恢复、Raw + PBR-Hook Custom WGSL）。
  - 交互式 Playground（**6 个完整 Demo**：Demo 0 ~ Demo 5）在 Chrome WebGPU 实测锁定 **60.0 FPS**、**0 WebGPU Validation Warnings**。
- **面向 Rust/WebGPU 学习者的系统文档**：
  - 6 篇深度技术简报（`docs/briefings/01` ~ `06`）+ 全仓库 Rustdoc / WGSL / TSDoc 注释（`cargo doc --no-deps` 0 警告）。
