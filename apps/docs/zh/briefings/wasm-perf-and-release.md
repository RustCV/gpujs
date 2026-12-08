# WASM 体积预算优化、SIMD128 与多包管理器分发

> **主题模块**：WASM 体积极致优化、SIMD128 加速与多包管理器分发实践
> **面向读者**：需要在严苛体积预算与多包管理器生态下交付生产级 WebGPU 引擎的工程师。

## 1. WASM 与 WebGL2 体积审计（`v0.1.1` 实测）

在包含完整 **Cook-Torrance PBR、GPU Compute IBL 生成、Rust 原生 glTF 2.0/HDR/PNG/JPEG/WebP 解码、100k GPU-Driven Instancing、Declarative Render Graph、Reverse-Z PCF 软阴影、6 级 Mipmap Bloom、ACES/AgX、SAH BVH 光线求交、GPU ID-Buffer 拾取、双模式 Custom WGSL** 全套能力后，经 `npm run check:budgets` 自动校验的 `v0.1.1` 产物实测体积远低于目标上限：

| 产物指标 | 实测大小 | 目标体积上限 | 余量 |
| --- | --- | --- | --- |
| **核心 `.wasm`（原始）** | `1,053.7 KB` | — | — |
| **核心 `.wasm`（gzip-9）** | **`418.7 KB`** | `500.0 KB` | **`81.3 KB` (16.3%)** |
| **核心 `.wasm`（Brotli-11）** | **`328.3 KB`** | — | — |
| **SDK ESM 入口（gzip-9）** | **`29.8 KB`**（`0 KB` 预加载 WebGL2） | — | — |
| **懒加载 WebGL2 分包（gzip-9）** | **`28.2 KB`**（`23.8 KB` Brotli-11） | `60.0 KB` | **`31.8 KB` (53.0%)** |

### 核心瘦身策略

1. **Cargo Release Profile（[Cargo.toml](https://github.com/mojing-org/gpujs/blob/main/Cargo.toml)）**：
   - `lto = true`（全图跨 crate 死代码消除，大幅裁剪 `wgpu` / `glam` / `gltf` / `image` 未使用路径）
   - `opt-level = "z"`（优先最小代码体积）
   - `codegen-units = 1`（最大化 LLVM 内联与合并优化机会）
   - `panic = "abort"`（彻底移除 WASM unwinding 栈展开表）
2. **依赖最小特性集（Minimal Feature Flags）**：
   - `wgpu = { features = ["webgpu"] }`：在 WASM 侧仅启用原生 WebGPU 后端，不引入沉重的 Rust WebGL2 垫片（省下 `> 300 KB`）；移动端兼容方案完全隔离在按需懒加载的 `28.2 KB` gzip 纯 TypeScript 分包中，WebGPU 浏览器零下载开销。
   - `image = { default-features = false, features = ["png", "jpeg", "webp"] }`：精准启用 glTF 常见纹理格式，剔除 TIFF/GIF/BMP/EXR/AVIF 解码器。
   - `gltf = { default-features = false, features = ["import", "utils", "names"] }`：关闭 JSON 扩展序列化与多余特性。
3. **编译期 WGSL 压缩与 Binaryen `wasm-opt -Oz`（[crates/gpujs-wasm/Cargo.toml](https://github.com/mojing-org/gpujs/blob/main/crates/gpujs-wasm/Cargo.toml)）**：
   - 编译期自动剥离内嵌 WGSL 注释与多余空白，在不改变任何着色器语义的前提下进一步压缩二进制体积。
   - `[package.metadata.wasm-pack.profile.release]` 开启 SIMD128 与 `wasm-opt -Oz`（含 bulk-memory 与 non-trapping-float-to-int 优化）。
   - [scripts/build-wasm.mjs](https://github.com/mojing-org/gpujs/blob/main/scripts/build-wasm.mjs) 每次构建自动输出 raw / gzip / Brotli 体积报告并校验 `500.0 KB` gzip 上限。

## 2. 多包管理器与打包器兼容矩阵（踩坑实录）

在发布打包验证阶段，执行 `npm pack --dry-run` 暴露了一个极易被忽视的 `wasm-pack` 打包陷阱：

- **问题根因**：`wasm-pack build` 默认在输出目录 `packages/gpujs/wasm/` 内生成一份内容为 `*` 的 `.gitignore`。即使 `packages/gpujs/package.json` 的 `"files"` 字段明确列出了 `"wasm"`，`npm pack` 仍会遵循子目录 `.gitignore` 将整个 `.wasm` 和粘合 `.js` 静默忽略，导致发布后的 tarball 里完全丢失 WASM 二进制！
- **根治修复**：
  1. 在 [scripts/build-wasm.mjs](https://github.com/mojing-org/gpujs/blob/main/scripts/build-wasm.mjs) 构建结束后自动删除 `packages/gpujs/wasm/.gitignore` 与 `packages/gpujs/wasm/package.json`（Git 仓库依然由根目录 `.gitignore` 忽略 `packages/gpujs/wasm/`）。
  2. 在 [packages/gpujs/package.json](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/package.json) 中导出 `"./wasm/*": "./wasm/*"`，同时保持 `packages/gpujs` **零运行时 npm 依赖**。
- **实测消费端构建矩阵（真实发布包 `gpujs-org-core-0.1.1.tgz` + Vite）**：
  - `npm install` + `vite build`：通过（自动分离 `gpujs_wasm_bg.wasm` 与懒加载 `webgl2-*.js` 分包）
  - `pnpm install` + `vite build`：通过
  - `bun install` + `vite build`：通过

## 3. 发布架构收敛总览与质量验证清单

每个 `@gpujs-org/core` 版本发布前均通过 Rust、TypeScript 与无头 GPU 自动化矩阵校验：

- **零外部运行时依赖的 TypeScript SDK (`packages/gpujs`)**：
  - `WebGPURenderer`、批处理二进制 Command Buffer（每帧仅 1 次 JS → WASM 跨界）、`InstancedPool` 线性内存零拷贝写入、`OrbitControls`、`CustomShaderMaterial`、结构化 `GpuJsError`、`FinalizationRegistry` 兜底回收以及 Pre-WASM 隔离式懒加载 WebGL2 兼容层。
- **双端验证闭环（Headless Native GPU + Chrome WebGPU）**：
  - `mojing-core` 单元测试：**52 / 52 通过**（含数学矩阵、Reverse-Z、Command Buffer 编解码、8-bin SAH BVH 50k 面 `< 0.5 ms`、Render Graph 拓扑、Shadow Texel Snapping、Picking 对齐与反投影、Custom WGSL 拼接与行号解析）。
  - `mojing-native` Headless GPU & Golden Image 集成测试：**7 / 7 通过**（Hierarchy、PBR & IBL、100k Instancing、Alpha Blend 排序、Shadows & HDR Post-Processing、GPU Picking + BVH + Broken WGSL 恢复、Raw + PBR-Hook Custom WGSL）。
  - 交互式 Playground（**6 个完整 Demo**：Demo 0 ~ Demo 5）在 Chrome WebGPU 实测锁定 **60.0 FPS**、**0 WebGPU Validation Warnings**。
- **中英文双语完整文档体系**：
  - 6 篇零基础 3D 必修 + 6 篇 WebGPU 深度技术简报（中英双语 1:1 对应），配套全仓库 Rustdoc / WGSL / TSDoc 注释（`cargo doc --no-deps` 0 警告）。
