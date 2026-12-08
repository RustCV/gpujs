# 拆解 `gpujs` 从 0 到 1 的完整开发过程与架构取舍

> **本课收获：** 前 5 课已经帮你打通了现代 3D 图形学的全部核心积木。最后一课将揭开 **`gpujs` 整个项目的完整工程蓝图**：为什么要用 Rust + `wgpu` + WASM + 零依赖 TypeScript？每一步架构决策到底在解决什么痛点？项目是如何从一块空白画布一步步演进到 `v0.1.1` 的？读完后你不仅能看懂全部文档，还能直接顺着源码地图读懂甚至参与贡献整个仓库！

## 一句话生活类比：过海关的“整箱集装箱”

前端 JavaScript 调用底层 Rust WebAssembly 时，每一次跨越 **JS ↔ WASM FFI 边界** 都像过一次海关：
- 如果每次 `mesh.position.set()` 都发一次跨界调用，就像让 10,000 辆小电驴挨个排队过海关，直接堵死；
- `gpujs` 的做法是：把一帧内所有常规场景变更装进 **1 个密封的二进制集装箱**（**Command Buffer**，每帧仅过 1 次海关），而 10 万个动态实例直接写入双方共享的**免检保税仓**（**零拷贝 `WebAssembly.Memory`**），跨界开销趋近于零！

## 1. 决定 `gpujs` 形态的五大核心工程取舍（为什么要这么做？）

你在文档和源码里看到的每一个“反传统”设计，背后都有极其硬核的工程原因：

### 决策一：独立 Rust + `wgpu` 内核（`Mojing` / 《墨经》），上层零依赖 TypeScript SDK
- **痛点**：纯 JS 做 `.glb` 二进制解析、`.hdr` 解码、5 万面 SAH BVH 遍历和大规模矩阵更新时，极易产生海量临时对象引发 GC 卡顿；同时浏览器环境很难在 CI 中做稳定的像素级回归测试。
- **解法**：把 100% 平台无关的渲染核心独立为 [**Mojing（《墨经》）**](https://github.com/mojing-org/mojing) Rust 引擎仓库（`mojing`、`mojing-core`、`mojing-native`，致敬公元前 4 世纪最早记载小孔成像、阴影与镜面反射的中国光学典籍《墨经》）。`gpujs` 直接依赖发布在 `crates.io` 上的 `mojing`，经 `crates/gpujs-wasm` 编译为 **WASM SIMD128**，上层提供贴近 Three.js 心智模型、**0 运行时 npm 依赖**的 TypeScript SDK（`packages/gpujs`）。
- **红利**：同一份 Rust 核心直接支撑 **`mojing-native`**（Metal / Vulkan / DX12），驱动无头 **Golden Image** 像素回归测试，画质回退一眼抓出！

### 决策二：双层零开销 JS ↔ WASM 数据通道
```text
  TypeScript SDK（packages/gpujs）
   ├── 常规场景变更（节点、材质、光源、相机、后处理参数）
   │     └──► 4 字节对齐二进制 Command Buffer ──► 每帧仅 1 次 submit_commands()
   ├── 10 万级海量动态实例（InstancedPool）
   │     └──► 直接映射 WebAssembly.Memory 的 Float32Array 视图（零拷贝直写！）
   │          （内置 memory.grow() 缓冲区脱钩自动安全重绑定保护）
   └── 大体积二进制资产（.glb / .hdr / PNG / JPEG / WebP）
         └──► 原始 Uint8Array 直通 Rust 原生解码器（不污染 JS GC 堆）
```

### 决策三：严格工程预算、自动化测试与像素基线（Golden Image）
为什么项目叠加了 PBR、阴影、Bloom、拾取、自定义 WGSL 与 WebGL2 后依然保持极低 Bug 率？
1. **清晰的性能与体积硬指标**：全引擎坚持统一的技术基线——右手 Y-up、Reverse-Z `[1, 0]`、WASM `< 500 KB` gzip、WebGL2 懒加载分包 `< 60 KB` gzip、零运行时 npm 依赖，以及编译期 16 字节 GPU 结构体对齐校验。
2. **先定协议再实现**：每个子系统在编码前都会先明确公开 API 契约、二进制命令协议与显存数据布局，避免各模块彼此耦合或返工重构。
3. **自动化测试 + Golden Image 视觉回归**：所有数学、命令编解码、BVH 与体积门禁均有完整自动化测试覆盖，所有渲染特性均通过无头 Native GPU 渲染参考图做像素级回归比对。

### 决策四：极致 WASM 体积工程（`328.3 KB` Brotli）
很多人担心 Rust/WASM 会动辄几 MB，而 `gpujs` 完整打包了 PBR、Compute IBL、glTF 2.0、HDR/图像解码、软阴影、Bloom、BVH、拾取与自定义 WGSL，实测却只有 **`418.7 KB` gzip-9 / `328.3 KB` Brotli-11**：
- Cargo 极致瘦身配置（`lto = true`、`opt-level = "z"`、`codegen-units = 1`、`panic = "abort"`）
- 编译期 WGSL 注释与空白压缩器（`crates/mojing-core/build.rs`）
- Binaryen `wasm-opt -Oz --enable-simd --strip-debug --converge`
- CI 自动守卫（`npm run check:budgets`），超标立即阻断合并。

### 决策五：面向移动端的物理隔离懒加载 WebGL2 兼容后端
- **痛点**：大量 Android / HarmonyOS 手机浏览器与 App 内置 WebView 未开放 `navigator.gpu` 或 `requestAdapter()` 返回 `null`。如果把 `wgpu` 的 GLES 后端编进 Rust WASM，不仅会让 `.wasm` 体积暴涨，还会把 OpenGL 的历史包袱污染进 Rust 核心。
- **解法**：在下载 `.wasm` **之前**先做一次极轻量的 **Pre-WASM 能力探测**：
  - **支持 WebGPU 的浏览器**：WebGL2 兼容代码下载量为 **`0 KB`**，全速运行 Rust/WASM WebGPU；
  - **不支持 WebGPU 的移动端设备**：**彻底跳过 ~1 MB `.wasm` 下载**，仅按需动态加载 **`28.2 KB` gzip（`23.8 KB` Brotli）** 的纯 TS WebGL2 分包（`packages/gpujs/src/backends/webgl2/`），消费**完全同一套二进制 Command Buffer**！

## 2. `gpujs` 从第 1 天到 `v0.1.1` 的 7 阶段演进路线

看懂下面这张演进图，你就彻底看懂了整个项目是从哪块砖开始砌、如何一层层长大的：

```text
  阶段 1：引擎核心地基
   └─► SlotMap 扁平场景图 · 4B 二进制 Command Buffer · Reverse-Z [1,0] · OrbitControls

  阶段 2：物理渲染与原生资产
   └─► Cook-Torrance PBR · Compute HDR IBL · Rust 原生 .glb/.hdr/图片解码 · 透明画布

  阶段 3：10 万级 GPU-Driven 实例化
   └─► 零拷贝 InstancedPool（48B TRS）· Compute 6 平面视锥剔除 · draw_indexed_indirect

  阶段 4：电影级 HDR Render Graph
   └─► 5-Pass 管线 · 纹素吸附 PCF 软阴影 · 动态 4×/1× MSAA · 6 级 Karis Bloom · ACES/AgX

  阶段 5：双轨交互与着色器扩展
   └─► 8-Bin 扁平 SAH BVH · O(1) GPU Rgba32Uint ID-Buffer · 双模式自定义 WGSL（Raw + PBR-Hook）

  阶段 6：体积瘦身、文档与 npm 分发
   └─► 328.3 KB Brotli WASM · 中英双语 VitePress 文档 · 6 场景 Playground · @gpujs-org/core

  阶段 7（v0.1.1）：全端兼容与自动化 CI 门禁
   └─► Pre-WASM 探测 + 28 KB 懒加载 WebGL2 · 移动端折叠 HUD · GitHub Actions CI & 体积门禁
```

## 3. 全仓库源码地图（读源码、提 PR 指南）

现在你已经知道每个模块**为什么存在**，顺着这份地图可以精准定位仓库里的每一行核心代码：

```text
gpujs/
├── crates/
│   ├── gpujs-core/               # 平台无关的 Rust + wgpu 核心引擎
│   │   ├── src/command/          # 二进制 Command Buffer 解码器
│   │   ├── src/math/             # Reverse-Z 投影、视锥平面、8-bin 扁平 SAH BVH
│   │   ├── src/scene/            # 扁平拓扑场景图与 InstancedPool 脏区间追踪
│   │   ├── src/loader/           # Rust 原生 .glb 与图片解码器
│   │   ├── src/renderer/         # 5-Pass Render Graph、阴影、后处理、GPU 拾取器
│   │   └── src/shader/           # 模块化 WGSL（#import/#ifdef）：pbr/ibl/cull/bloom/tonemap
│   ├── gpujs-wasm/               # 极薄的 wasm-bindgen 浏览器胶水层
│   └── gpujs-native/             # 桌面端运行器与无头 Golden Image 视觉回归套件
├── packages/gpujs/               # 零依赖 TypeScript SDK（@gpujs-org/core）
│   └── src/
│       ├── core/                 # CommandEncoder（打包 4B 二进制指令流）
│       ├── backends/             # Pre-WASM 探测选择器、WasmWebGpuBackend 与懒加载 webgl2/
│       ├── scene/                # Scene、ObjectNode、Mesh、Camera、InstancedPool
│       ├── material/             # BasicMaterial、PbrMaterial、CustomShaderMaterial
│       └── renderer/             # WebGPURenderer 总控与 FinalizationRegistry 自动兜底回收
├── apps/
│   ├── playground/               # 6 大交互式演示台 + 三引擎公平性能对比台
│   ├── website/                  # gpujs.org 官方网站（含 4 场景实时 WebGPU Hero）
│   └── docs/                     # 你正在阅读的中英双语 VitePress 开发者文档站
├── docs/                         # 架构设计记录与深度技术简报
└── scripts/                      # build-wasm、build-site、verify-budgets、verify-npm-package
```

## 恭喜通关！接下来去哪里？

你现在已经完整掌握了现代 3D 图形学的核心脉络，以及 `gpujs` 整套工程的底层设计逻辑：
- 立刻动手写出你的第一个 3D 场景：**[5 分钟快速上手](/zh/guide/quick-start)**
- 深入对照核心文档与架构细节：**[底层架构总览](/zh/reference/architecture)** · **[WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility)** · **[核心 API 速查表](/zh/reference/api)**
- 直接在浏览器里体验 10 万 GPU 剔除、双轨拾取与自定义 WGSL：**[在线演示台](https://gpujs.org/playground/?demo=pbr&lang=zh)**
- 想参与开源贡献？欢迎阅读 **[CONTRIBUTING.md](https://github.com/mojing-org/gpujs/blob/main/CONTRIBUTING.md)**！
