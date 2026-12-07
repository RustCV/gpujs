# 引擎简介与定位

**gpujs**（npm 包名 `@gpujs-org/core`）是一款面向 WebGPU 与桌面原生双端同构设计的现代 3D 渲染引擎。引擎底层由 **Rust + wgpu** 构建，通过紧凑的二进制命令流与 WASM 线性内存零拷贝桥接向上层提供**零外部运行时依赖**的 TypeScript SDK。

## 为什么选择 gpujs？

传统 WebGL 3D 引擎诞生于十余年前的图形 API 时代，在面对现代大规模数字孪生、工业 CAD 检视、海量动态实例与物理级 HDR 后处理时，常常受限于单线程 JS CPU 瓶颈、逐 DrawCall 状态切换与传统 OpenGL 深度精度衰减。

`gpujs` 从底层架构上针对 WebGPU 时代重新设计：

- **GPU-Driven 优先**：内置零拷贝 `InstancedPool`，默认采用 48 字节紧凑 TRS 布局（10 万实例上传带宽仅 `4.8 MB/帧`，相比传统 64 字节 Mat4 的 `6.4 MB/帧` 降低 25%），由 GPU Compute Shader 并行展开矩阵并执行 6 平面视锥剔除（实测剔除率 `70%`，10 万立方体仅实际绘制 `30,012` 个），单次 `draw_indexed_indirect` 即可完成绘制。
- **每帧仅 1 次 FFI 批处理**：所有节点变换、材质参数、灯光和相机修改都在 TypeScript 侧记录脏标记，在 `renderer.render()` 时统一打包为 4 字节对齐的二进制 Command Buffer，单次提交到 WASM 核心。
- **原生 Reverse-Z 深度系统**：默认使用 `Depth32Float` + Reverse-Z（近平面 `1.0`、远平面 `0.0`），透视相机默认即可覆盖 `0.05 ~ 50,000` 的超宽景深，彻底告别大场景远距 Z-Fighting。
- **Rust 原生资产管线**：`.glb`（glTF 2.0）几何解析、纹理压缩解码、`.hdr` 环境贴图读取以及 4 阶段 GPU Compute IBL 预计算均在 Rust/GPU 侧执行，避免在 JS 堆上创建大量临时对象。
- **开箱即用的 HDR Render Graph**：集成方向光 Reverse-Z PCF 软阴影、可动态切换的 `4× / 1×` MSAA、6 级 Karis Average Mipmap Bloom、ACES / AgX 色调映射以及精确的零双重 Gamma 保护。
- **极致轻量与零依赖**：`@gpujs-org/core` 拥有 `0` 个外部运行时 npm 依赖；经 Rust LTO、WASM SIMD128 与内置 WGSL 源码压缩后，完整核心二进制体积仅 **`328.6 KB` Brotli-11**（`418.3 KB` gzip-9 / `1,053.2 KB` 原始 WASM）。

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

## WebGPU 浏览器兼容性矩阵

`gpujs` 直接运行在标准 WebGPU API（`navigator.gpu`）之上，**不包含 WebGL2 降级垫片**（也正因此保持了极小的 WASM 体积和纯正的现代 GPU 管线性能）。

| 浏览器 / 平台 | 最低推荐版本 | 默认启用状态 | 备注 |
| --- | --- | --- | --- |
| **Chrome / Edge（macOS / Windows / ChromeOS）** | 113+ | ✅ 默认开启 | 完整支持 Metal / Direct3D 12 / Vulkan 后端，推荐使用最新版本 |
| **Chrome（Android）** | 121+ | ✅ 默认开启 | 需 Android 12+ 且设备支持 Vulkan 1.1+ |
| **Chrome / Edge（Linux）** | 121+ | ⚠️ 实验性开关 | 需启用 `--enable-unsafe-webgpu` 或 `chrome://flags/#enable-unsafe-webgpu` |
| **Safari（macOS / iOS / visionOS）** | Safari 26 / Tech Preview | ✅ 原生支持 | 基于 Apple Metal；旧版 Safari 可在实验功能中开启 WebGPU |
| **Firefox（Desktop）** | Nightly / 141+ | ⚠️ 逐步默认开启 | Windows/macOS 持续推进默认启用，可在 `about:config` 开启 `dom.webgpu.enabled` |

::: tip 运行环境安全上下文要求
WebGPU 属于现代安全上下文 API（Secure Context）。除 `http://localhost` 与 `http://127.0.0.1` 外，生产部署必须通过 **HTTPS** 提供服务，否则 `navigator.gpu` 将为 `undefined`。在不支持 WebGPU 的环境中，`WebGPURenderer.create()` 会抛出错误码为 `'WEBGPU_UNAVAILABLE'` 的 `GpuJsError`，详见 [OrbitControls 与错误处理](/zh/tutorials/controls-and-errors)。
:::

## 下一步

- [安装与工程配置](/zh/guide/installation)：了解如何在 Vite、TypeScript 和自定义 CDN 环境下接入 `@gpujs-org/core`。
- [5 分钟快速上手](/zh/guide/quick-start)：从零完成你的第一个带软阴影的交互式 PBR 场景。
- [在线演示台](https://gpujs.org/playground/?demo=&lang=zh)：在浏览器中直接体验全部 6 个官方交互示例。
