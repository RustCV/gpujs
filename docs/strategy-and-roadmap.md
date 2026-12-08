# gpujs 战略蓝图与个性化 90 天落地路线图（已对齐定稿）

> **文档状态**：已通过 5 轮需求深度对齐定稿（v1.0）
> **关联文档**：
> - 架构决策记录：[architecture-adr.md](./architecture-adr.md)
> - v0.1 详细需求与周级执行规格：[v0.1-prd.md](./v0.1-prd.md)

---

## 一、战略定调与核心护城河

### 1. 终极定位
**`gpujs` 是面向开源社区的下一代通用现代 3D 渲染引擎**：
- **开发者体验**：心智模型对齐 Three.js（保留 `Scene / Camera / Mesh / Material` 等直观概念），但采用现代异步、Handle 与批处理/Compute 范式重构，零历史包袱。
- **性能代差**：内核彻底转向 **GPU-Driven Rendering**（Compute Shader 视锥剔除 + `draw_indexed_indirect` + StorageBuffer 零拷贝实例化），在海量动态物体、通用 GPU 计算、点云/3DGS 等现代场景下对 Three.js 形成降维打击。
- **双仓双品牌协同（宪法 v1.3，ADR-012，`mojing-org`）**：底层纯 Rust + `wgpu` 3D 渲染内核独立为 **`mojing-org/mojing`** 仓库与 **`Mojing`（《墨经》）** 品牌（`mojing` 顶层伞包 + `mojing-core` + `mojing-native`，自 `v0.1.0` 独立演进），正式发布至 `crates.io` 服务桌面原生（macOS Metal / Vulkan / DX12）与 Rust 生态；Web 端位于 **`mojing-org/gpujs`** 仓库，继续沿用 **`@gpujs-org/core`** npm 包，通过 `crates/gpujs-wasm` 直接依赖 `crates.io` 上的 `mojing` 版本并配套隔离式懒加载 WebGL2 兼容后端。
- **全端可达（独立 WebGL2 兼容通道，宪法 v1.2）**：在保持 Rust + `wgpu` 主内核 100% 纯粹零包袱的前提下，TypeScript SDK 提供一套物理独立、零依赖、动态懒加载的 **纯 TS WebGL2 兼容后端（`< 60 KB` gzip）**；仅当移动端或旧浏览器无可用 WebGPU 适配器时跳过 WASM 按需启用，确保开箱全端可渲染（详见 ADR-011）。

### 2. 团队画像与执行模式（个性化定制）
- **核心优势**：项目负责人为 **Rust 老手**（熟练泛型、生命周期、`unsafe` 与 WASM 生态），每周 **40h+ 全职冲刺**。
- **唯一增量知识区**：现代 WebGPU / WGSL / Compute Shader 与 GPU-Driven 渲染管线。
- **协作模式**：**AI 全速交付模式**——由 AI 主导编写生产级 Rust/WGSL/TS 代码、测试与文档；负责人把控架构决策、逐里程碑运行验收与迭代方向。
- **同步知识内化机制**：每个里程碑交付代码的同时，附带一份浓缩的《WebGPU & 现代图形学原理简报》，以“真实生产代码 + 抓帧剖析”的方式完成跨领域知识整合，拒绝空洞理论。

---

## 二、三波次产品路线图（架构全兼容，交付严分波次）

底层架构（Render Graph + StorageBuffer + Compute + Indirect Draw + Reverse-Z）从 Day 1 即原生兼容全部 5 大目标场景，按以下三波次逐个引爆开源社区：

| 波次 | 周期（40h+/周全速节奏） | 核心主打卖点 | 关键能力与交付物 |
| :--- | :--- | :--- | :--- |
| **v0.1（破圈首秀）** | **Week 1 – Week 6** | **旗舰 PBR/glTF + 10万动态实例 GPU Culling 双王炸** | 完整 PBR（HDR IBL Compute 预滤波 + PCF 软阴影 + Reverse-Z + ACES + MSAA 4x + 可选 Bloom）、glTF 2.0 加载、GPU-Driven Indirect Draw、双轨拾取（CPU BVH + GPU ID-Buffer）、双层零开销 TS API、5 大交互式 Playground Demo（含 Three.js 同场景 FPS 对比）、Native 离屏截图回归测试 |
| **v0.2（代差拉大）** | **Week 7 – Week 12** | **一等公民 Compute 生态 + 3DGS / 百万级点云** | 开放前端 Compute Shader API（StorageBuffer 与 Render Pass 零拷贝互通，支持粒子物理/CV 实时滤镜）、3D Gaussian Splatting (3DGS) 原生 GPU Radix Sort 渲染器、百万级点云渲染、类 TSL 的声明式节点材质系统原型 |
| **v0.3（工业纵深）** | **Month 4+** | **CAD / 工业数字孪生大场景** | 大场景 Meshlet / 层次 LOD、实时剖切平面（Clipping Planes）、高质量线框与边缘轮廓渲染（Edge Overlay）、可选 OffscreenCanvas Web Worker 多线程模式、上层生态包（React/Vue 适配） |

---

## 三、Three.js 核心骨架解剖与 `gpujs` 现代化映射

| 核心子系统 | Three.js 痛点与包袱 | `gpujs` (Rust + wgpu) 现代化重构 |
| :--- | :--- | :--- |
| **数学与坐标** | JS 堆对象分配、无 SIMD；OpenGL NDC `[-1, 1]` 远距离易 Z-Fighting | **`glam`**（SIMD）+ **`bytemuck`**；**右手 Y-up + Reverse-Z `[1, 0]`** 彻底消灭大场景深度精度问题 |
| **场景图** | `Object3D` 指针树递归遍历，CPU 缓存缺失与 GC 抖动 | **`SlotMap` Handle + 按深度拓扑排序的扁平数组**；海量实例直接驻留 GPU StorageBuffer |
| **几何存储** | 散落 VBO，频繁切换顶点绑定 | **Mega-Buffer（统一顶点/索引池）** + `DrawIndexedIndirectArgs` |
| **材质与着色器** | 历史 GLSL 宏拼接导致 Pipeline 卡顿 | v0.1：**模块化 WGSL 预处理器（支持 `#import/#ifdef`）+ `RenderPipeline` 哈希缓存 + 自定义 WGSL 钩子**；v0.2：声明式节点图 |
| **渲染器** | 数千行上帝类、CPU 排序、逐物体 DrawCall | **声明式 Render Graph**（自动管理 Compute Culling -> Shadow -> Main PBR -> Picking -> Bloom -> ToneMap 的依赖与屏障） |
| **拾取交互** | 纯 CPU 射线遍历，上万物体卡顿 | **双轨拾取**：中小场景 CPU BVH 精确 Raycaster + 海量物体/点云/CAD 的 **GPU ID-Buffer O(1) 像素拾取** |
| **JS/WASM 桥接** | 原生 JS 无跨界，但受单线程与 GC 限制 | **双层零开销桥接**：普通 OOP 写法自动合批进二进制 Command Buffer（每帧 1 次提交）；海量实例通过 `InstancedPool` 直接读写 WASM 线性内存 `Float32Array` |

---

## 四、针对 Rust 老手的 WebGPU 极速知识压缩路径

鉴于已具备深厚 Rust 功底，跳过所有 Rust 基础学习，将精力 100% 集中在以下 5 个现代 GPU 核心认知跃迁（随 v0.1 各周交付同步掌握）：

1. **Week 1（wgpu 资源模型与 Reverse-Z）**：吃透 `Device / Queue / Surface / RenderPipeline / BindGroup` 生命周期；理解为何现代引擎必用 Reverse-Z `[1, 0]` 与 `GreaterEqual` 深度测试。
2. **Week 2（WGSL 内存布局与 PBR 物理光照）**：掌握 `std140/std430` 对齐规则（`encase` 自动化方案）、Cook-Torrance BRDF、以及用 Compute Shader 预计算 HDR IBL（Irradiance Map + Prefiltered Specular Map + BRDF LUT）。
3. **Week 3（GPU-Driven 架构精髓）**：彻底理解如何把 CPU 渲染循环反转到 GPU——Compute Shader 提取 6 个视锥平面剔除包围球、原子累加 `instance_count`、驱动 `draw_indexed_indirect`。
4. **Week 4（Render Graph、阴影与后处理）**：掌握 PCF 软阴影（Reverse-Z 深度偏置技巧）、HDR 离屏浮点帧缓冲（`Rgba16Float`）、Mipmap Bloom 降采样/升采样、ACES Filmic Tone Mapping 与 sRGB 颜色空间转换。
5. **Week 5（GPU ID-Buffer 拾取与 WASM 零拷桥接）**：理解离屏 `R32Uint` ID 渲染目标与 `Buffer::map_async` 异步回读，以及 JS `Float32Array` 视图跨 WASM 内存页增长时的安全重建机制。

---

## 五、核心排雷与质量红线

1. **WGSL 对齐红线**：所有 Uniform/Storage 结构体强制由 `encase::ShaderType` 或严格 16 字节对齐（`#[repr(C)]` + 静态断言）生成，禁止手算 `vec3` padding。
2. **WASM 内存视图失效红线**：WASM 线性内存扩容（`memory.grow`）会使 JS 侧持有的 `Float32Array` 视图 detached，TS 侧 `InstancedPool` 必须封装安全访问器，在 buffer detached 时自动重绑定。
3. **包体积红线**：`Cargo.toml` 从 Day 1 开启 `lto = true`、`opt-level = "z"`、`codegen-units = 1` + `wasm-opt -Oz`，严格盯死核心 `.wasm` gzip 体积 `< 500KB`。
4. **画质防回归红线**：利用 `mojing-native` 的无头离屏渲染（Headless Rendering）建立 **Golden Image 截图回归测试**，每次修改 Shader 或 Render Graph 自动校验像素误差（PSNR/SSIM）。
5. **macOS 高效调试闭环**：日常开发在 Native Metal 后端运行（1~2 秒编译），遇到黑屏或渲染异常直接使用 **Xcode Metal Frame Capture** 抓帧检查 Buffer 字节与着色器输出。
6. **严格 TDD 测试驱动红线**：后续每个功能任务开工前必须先编写完备的测试用例（Red），再实现代码直至 100% 用例通过（Green），严禁跳过或弱化失败测试。
