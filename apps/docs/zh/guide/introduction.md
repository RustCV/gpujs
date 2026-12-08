# 引擎简介与定位

**gpujs**（npm 包名 `@gpujs-org/core`）是一款面向 WebGPU 与桌面原生双端同构设计的现代 3D 渲染引擎。引擎底层由独立开源的 [**Mojing（《墨经》）**](https://github.com/mojing-org/mojing) **Rust + wgpu** 内核（[`crates.io/crates/mojing`](https://crates.io/crates/mojing)）驱动，通过紧凑的二进制命令流与 WASM 线性内存零拷贝桥接向上层提供**零外部运行时依赖**的 TypeScript SDK。

## 底层内核：Mojing（《墨经》）

`gpujs` 的核心渲染引擎作为独立的纯 Rust 3D 渲染库托管于 [`mojing-org/mojing`](https://github.com/mojing-org/mojing)，取名自公元前 4 世纪战国时期的 **《墨经·经下》**——人类历史上最早系统记载“光沿直线传播、小孔成像、本影与半影、平面镜与球面镜反射”的光学几何典籍。两千多年前的光学洞见与今日现代 GPU 渲染管线形成跨越时空的呼应：小孔透视与 Reverse-Z 深度、软阴影 PCF、Cook-Torrance PBR 镜面反射与 SAH BVH 光线求交。Rust 开发者可直接通过 `cargo add mojing` 在桌面原生或无头环境使用，Web 开发者则通过 `@gpujs-org/core` 零门槛驾驭同一套核心。

## 为什么选择 gpujs？

传统 WebGL 3D 引擎诞生于十余年前的图形 API 时代，在面对现代大规模数字孪生、工业 CAD 检视、海量动态实例与物理级 HDR 后处理时，常常受限于单线程 JS CPU 瓶颈、逐 DrawCall 状态切换与传统 OpenGL 深度精度衰减。

`gpujs` 从底层架构上针对 WebGPU 时代重新设计：

- **GPU-Driven 优先**：内置零拷贝 `InstancedPool`，默认采用 48 字节紧凑 TRS 布局（10 万实例上传带宽仅 `4.8 MB/帧`，相比传统 64 字节 Mat4 的 `6.4 MB/帧` 降低 25%），由 GPU Compute Shader 并行展开矩阵并执行 6 平面视锥剔除（实测剔除率 `70%`，10 万立方体仅实际绘制 `30,012` 个），单次 `draw_indexed_indirect` 即可完成绘制。
- **每帧仅 1 次 FFI 批处理**：所有节点变换、材质参数、灯光和相机修改都在 TypeScript 侧记录脏标记，在 `renderer.render()` 时统一打包为 4 字节对齐的二进制 Command Buffer，单次提交到 WASM 核心。
- **原生 Reverse-Z 深度系统**：默认使用 `Depth32Float` + Reverse-Z（近平面 `1.0`、远平面 `0.0`），透视相机默认即可覆盖 `0.05 ~ 50,000` 的超宽景深，彻底告别大场景远距 Z-Fighting。
- **Rust 原生资产管线**：`.glb`（glTF 2.0）几何解析、纹理压缩解码、`.hdr` 环境贴图读取以及 4 阶段 GPU Compute IBL 预计算均在 Rust/GPU 侧执行，避免在 JS 堆上创建大量临时对象。
- **开箱即用的 HDR Render Graph**：集成方向光 Reverse-Z PCF 软阴影、可动态切换的 `4× / 1×` MSAA、6 级 Karis Average Mipmap Bloom、ACES / AgX 色调映射以及精确的零双重 Gamma 保护。
- **极致轻量与零依赖**：`@gpujs-org/core` 拥有 `0` 个外部运行时 npm 依赖；经 Rust LTO、WASM SIMD128 与内置 WGSL 源码压缩后，完整 WebGPU 核心体积仅 **`328.3 KB` Brotli-11**（`418.7 KB` gzip-9 / `1,053.7 KB` 原始 WASM）。
- **面向移动端的隔离式 WebGL2 兼容后端**：在不支持 WebGPU 或无法获取适配器的手机浏览器、内置 WebView 与旧版浏览器上，`WebGPURenderer.create()` 会在下载 `.wasm` 前先执行预探测——不可用时直接跳过 1 MB WASM 下载，按需懒加载 **`28.2 KB` gzip（`23.8 KB` Brotli）** 的纯 TS WebGL2 兼容后端；而 WebGPU 浏览器完全零开销（`0 KB` WebGL2 下载）。

## 与 Three.js 核心概念对照表

如果你熟悉 Three.js，下面这张对照表可以帮助你在几分钟内快速切换思维：

| 概念 / 能力 | Three.js 常见写法 | gpujs (`@gpujs-org/core`) |
| --- | --- | --- |
| **渲染器初始化** | `new THREE.WebGLRenderer({ canvas })`（同步） | `await WebGPURenderer.create(canvas, options)`（异步获取 WebGPU 设备） |
| **渲染循环** | `renderer.setAnimationLoop(cb)` | `renderer.setAnimationLoop((dt, elapsed) => ...)`（自动钳制 `dt <= 0.1s`） |
| **场景与节点** | `THREE.Scene` / `THREE.Group` / `THREE.Mesh` | `Scene` / `ObjectNode` / `Mesh` |
| **数学基元** | `Vector3` / `Quaternion` / `Euler` | 响应式 `Vec3` / `Quat` / `Euler`（修改即自动标脏，无需 `updateMatrix()`） |
| **几何体构造** | `new THREE.BoxGeometry(1, 1, 1)` | `BoxGeometry.create(1, 1, 1)`、`Geometry.fromAttributes(...)`（统一 48B 交错布局） |
| **材质** | `MeshBasicMaterial` / `MeshStandardMaterial` | `BasicMaterial` / `PbrMaterial` / `CustomShaderMaterial` |
| **自定义着色器** | `ShaderMaterial` / `onBeforeCompile` | `CustomShaderMaterial` 原生双模式：`'raw'` 与 `'pbr-hook'`（同步阴影位移） |
| **大规模实例化** | `THREE.InstancedMesh`（CPU 组装 64B 矩阵） | `scene.createInstancedPool(...)`（零拷贝 48B TRS + GPU Compute 视锥剔除） |
| **glTF / HDR 加载** | 外部 `GLTFLoader` + `RGBELoader` + `PMREMGenerator` | 原生内置 `await scene.loadGLB(src)` 与 `await scene.setEnvironmentHDR(src)` |
| **相机控制器** | `three/examples/jsm/controls/OrbitControls` | 内置零依赖 `OrbitControls` |
| **拾取** | `THREE.Raycaster`（纯 CPU） | 双轨拾取：`scene.raycast()`（Rust SAH BVH）+ `renderer.pick()` / `pickRect()`（GPU ID-Buffer） |
| **后处理** | 外部 `EffectComposer` + 多个 Pass 插件 | 内置 5-Pass HDR 管线：`setMsaa()`、`setBloom()`、`setToneMapping()`、`setExposure()` |
| **资源销毁** | 手动逐个 `dispose()` | 显式 `dispose()` 为主 + `FinalizationRegistry` 自动兜底回收 GPU 句柄 |

## 浏览器与移动端兼容性矩阵

从 **v0.1.1** 起，`gpujs` 在支持 WebGPU 的环境默认运行完整 **Rust/WASM WebGPU 核心**，并在不支持 WebGPU 或无法获取适配器的设备上**自动降级至物理隔离的 `28.2 KB` gzip 懒加载 WebGL2 兼容后端**（默认 `fallback: 'webgl2'`）：

| 浏览器 / 平台 | 默认运行后端 | 备注 |
| --- | --- | --- |
| **Chrome / Edge 113+（macOS / Windows / ChromeOS）** | **WebGPU（`gpujs-wasm`）** | 完整 Metal / D3D12 / Vulkan 性能，WebGL2 下载量为 `0 KB` |
| **Safari 18+ / 26+（macOS / iOS / visionOS）** | **WebGPU**（旧系统自动 **WebGL2**） | 现代 Apple 设备原生 Metal WebGPU，旧版 iOS 自动无缝降级 |
| **Android / HarmonyOS 手机浏览器与 App WebView** | **WebGPU**（Vulkan 1.1+）或自动 **WebGL2** | Pre-WASM 探测到无适配器时跳过 `.wasm` 下载，秒开 28 KB 兼容分包 |
| **Firefox（桌面端与移动端）** | **WebGPU**（141+ / Nightly）或自动 **WebGL2** | 全版本开箱即用，浏览器正式开启 WebGPU 后自动无感升级 |

::: tip 严格纯 WebGPU 模式与安全上下文
WebGPU 属于安全上下文 API（需 HTTPS 或 `http://localhost`）。若业务要求**禁止降级**，可在 `WebGPURenderer.create(canvas, { fallback: 'none' })` 中显式关闭兼容后端，不可用时将抛出结构化 `GpuJsError('WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND')`。完整说明见 [WebGL2 兼容与移动端适配](/zh/concepts/webgl2-compatibility) 与 [OrbitControls 与错误处理](/zh/tutorials/controls-and-errors)。
:::

## 下一步

- **[零基础 3D 必修](/zh/fundamentals/3d-math-and-transforms)**：没有 3D 图形学基础？先用 6 节图文课程打通坐标、Reverse-Z、PBR/HDR、GPU-Driven、拾取与 `gpujs` 从 0 到 1 的设计全貌。
- [安装与工程配置](/zh/guide/installation)：了解如何在 Vite、TypeScript 和自定义 CDN 环境下接入 `@gpujs-org/core`。
- [5 分钟快速上手](/zh/guide/quick-start)：从零完成你的第一个带软阴影的交互式 PBR 场景。
- [在线演示台](https://gpujs.org/playground/?demo=pbr&lang=zh)：在浏览器中直接体验全部 6 个官方交互示例。
