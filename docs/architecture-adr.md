# gpujs 架构决策记录（ADR）

> 本文档固化前 5 轮需求对齐中锁定的所有核心架构决策。后续任何破坏以下决策的重大变更，必须先更新对应 ADR 再修改代码。

---

## ADR-001：双端同构渲染核（WebGPU 优先 + Native 复用）
- **状态**：已锁定（v1.2 补充 ADR-011：允许 TS 侧物理独立懒加载 WebGL2 兼容后端）
- **决策**：核心引擎 `gpujs-core` 基于 Rust `wgpu` 编写，保持平台无关；通过 `gpujs-wasm` 编译为浏览器 WebGPU + WASM（核心目标产物），同时通过 `gpujs-native` 编译为桌面/无头原生程序（Metal / Vulkan / DX12）。Rust 核心内**严禁**引入任何 WebGL/GL 后端代码。
- **理由**：
  1. Rust 内核零历史包袱拥抱 WebGPU，全力释放 Compute Shader 与 Indirect Draw 特性，守住 `< 500 KB` gzip WASM 体积红线。
  2. Native 端提供 1~2 秒编译迭代、Xcode Metal / RenderDoc 抓帧调试，以及无头 CI 视觉回归测试能力，同时保留未来赋能 `RustCV` 原生生态的复利价值。
  3. 面向不支持 WebGPU 的移动端/旧浏览器兼容诉求，通过 ADR-011 定义的纯 TypeScript 独立懒加载 WebGL2 兼容后端解决，与 Rust 主系统完全物理隔离。

---

## ADR-002：数据导向内核与 Handle 模式（彻底放弃 OOP 场景树）
- **状态**：已锁定
- **决策**：
  - 所有 GPU 与场景资源（`Node`, `Mesh`, `Material`, `Texture`, `Light`, `Camera`）统一托管在 `SlotMap` 资源池中，对外仅暴露轻量 `Copy` 句柄（`u64` / `u32`）。
  - 场景层级关系按树深度维护在扁平连续数组中，每帧通过脏标记（Dirty Flag）做线性拓扑更新。
  - 几何顶点与索引逐步收口至统一 **Mega-Buffer** 池中，减少 `set_vertex_buffer` / `set_index_buffer` 状态切换。
- **理由**：彻底规避 Rust 树形结构的 `Rc<RefCell<T>>` 开销，最大化 CPU 缓存命中率，且句柄天然可作为数值 ID 零开销跨 WASM 边界传递。

---

## ADR-003：右手 Y-up 坐标系 + Reverse-Z 浮点深度缓冲
- **状态**：已锁定
- **决策**：
  - 世界坐标系采用 **右手 Y-up**（+X 右、+Y 上、-Z 前），与 Three.js 和 glTF 2.0 完全一致。
  - 内部深度缓冲采用 **Reverse-Z**（`Depth32Float`，近平面映射到 `1.0`，远平面映射到 `0.0`，深度比较函数为 `CompareFunction::GreaterEqual`，清屏值 `0.0`），透视矩阵使用 `glam::Mat4::perspective_infinite_reverse_rh`（或有限远平面 Reverse-Z 变体）。
- **理由**：IEEE 754 浮点数在接近 `0.0` 处精度极高，与透视除法 `1/z` 非线性分布完美抵消，彻底消除大场景、数字孪生、CAD 与远距离阴影中的 Z-Fighting。

---

## ADR-004：GPU-Driven 渲染管线与 BindGroup 频率分层
- **状态**：已锁定
- **决策**：
  - **BindGroup 绑定频率严格分层**（减少每帧管线切换开销）：
    - `Group 0`（Per-Frame）：Camera View/Proj/InvProj 矩阵、视锥 6 平面、全局光照参数、IBL 纹理、阴影图与时间。
    - `Group 1`（Per-Material）：PBR 材质参数、Albedo / Normal / MetallicRoughness / Emissive / AO 纹理与采样器。
    - `Group 2`（Per-Batch / GPU-Driven）：物体世界矩阵 StorageBuffer、包围球数组、可见实例索引重定向表（Visible Instance Index Buffer）。
  - **GPU-Driven Culling**：海量实例物体经 Compute Shader 执行视锥剔除（Frustum Culling），原子更新 `DrawIndexedIndirectArgs.instance_count` 并写入可见实例索引，主渲染 Pass 调用 `draw_indexed_indirect` 一次性绘制。

---

## ADR-005：阶梯式着色器与材质架构
- **状态**：已锁定
- **决策**：
  - **v0.1**：内置标准 PBR Metallic-Roughness 着色器体系 + 模块化 WGSL 预处理器（支持 `#import` 与条件编译，基于 `naga_oil` 或轻量自研模块拼装）+ `RenderPipeline` 哈希缓存 + 开放原生自定义 WGSL 材质接口。
  - **v0.2**：在稳定 WGSL 基础设施上，构建面向前端的声明式节点材质系统（类 Three.js TSL，将 TS/Rust 表达式图编译为 WGSL）。
- **理由**：避免 v0.1 陷入“先造编译器导致引擎延期”的泥潭，先用干净的 WGSL 架构跑通画质与性能双闭环。

---

## ADR-006：双轨制物体拾取（CPU BVH + GPU ID-Buffer）
- **状态**：已锁定
- **决策**：
  - **轨道 1（CPU BVH Raycaster）**：面向中小规模精细网格，提供精确的三维世界交点、法线、UV、面片索引，心智完全对齐 Three.js `Raycaster`。
  - **轨道 2（GPU ID-Buffer Pixel Picking）**：面向 10 万+ 动态实例、点云与 CAD 复杂装配体，在点击/悬停按需触发一次轻量离屏 `R32Uint` 渲染（写入 `object_id` 与 `instance_id`），通过 `1x1`（或小区域）Staging Buffer 异步回读，实现与物体数量无关的 **O(1)** 拾取。

---

## ADR-007：混合双层 TS <-> WASM 零开销桥接协议
- **状态**：已锁定
- **决策**：
  - **常规层（类 Three.js 易用 API）**：提供 `Scene`、`Node`、`Mesh`、`PerspectiveCamera` 等 TS 类；属性修改（如 `mesh.position.set(x, y, z)`）不直接触发 WASM FFI，而是记录脏标记并在 `renderer.render()` 时编码进紧凑的**二进制 Command Buffer**，每帧仅 1 次批量提交给 Rust 解码执行。
  - **极限性能层（`InstancedPool` 零拷贝）**：面向数万/数十万动态物体，直接在 WASM 线性内存中预分配连续矩阵/变换缓冲区，向 JS 暴露带 detached 自动重绑定的 `Float32Array` 视图（或直接由 GPU Compute Shader 驱动更新），彻底消灭跨边界拷贝与序列化成本。

---

## ADR-008：线程模型（主线程默认 + 协议兼容 Worker）
- **状态**：已锁定
- **决策**：v0.1 默认在浏览器主线程运行 WebGPU（无需站点配置 `COOP/COEP` HTTP 响应头，支持所有静态托管与在线沙盒开箱即用）。但所有 TS -> Rust 的状态变更严格通过**可序列化的二进制 Command Buffer**（ADR-007）流动，不暴露任何依赖主线程同步指针的隐式状态，确保未来可平滑切换至 `OffscreenCanvas` Web Worker 模式。

---

## ADR-009：前端构建、打包与命名策略
- **状态**：已锁定
- **决策**：
  - **基础兼容性**：以标准 `npm` 为基础规范，确保在 `npm`、`pnpm`、`bun` 及 `Vite` / `esbuild` / `webpack` 等现代构建工具下均可无缝安装与运行。
  - **零运行时依赖 ESM 包**：核心前端包输出标准 ESM + TypeScript `.d.ts` 类型声明，支持 Tree-Shaking，异步加载独立 `.wasm` 资产。
  - **包体积目标**：通过 `lto = true`、`opt-level = "z"`、`codegen-units = 1` 与 `wasm-opt -Oz`，控制核心 `.wasm` gzip 体积 **< 500KB**。
  - **命名策略**：开发期暂用内部占位包名（如 `gpujs` / `gpujs-core`），正式发布 npm Registry 前再最终锁定对外名称与 Scope。

---

## ADR-010：开源许可与质量门禁
- **状态**：已锁定
- **决策**：
  - **开源协议**：采用 Rust 生态标准双许可 **`MIT OR Apache-2.0`**。
  - **测试门禁（严格 TDD 驱动）**：
    0. **TDD 先行红线**：所有功能与原子任务在编写任何实现代码之前，必须先写清全部测试用例（正常路径、边界条件、错误语义、WGSL 布局断言与视觉回归测试）；只有当 100% 测试用例通过时，任务才视为达标。
    1. Rust 单元测试（数学库、Reverse-Z 矩阵、Frustum 平面提取、Command Buffer 编解码、BVH 求交）。
    2. **Native 无头离屏截图回归测试（Golden Image Test）**：在 CI / 本地通过 `gpujs-native` 无头模式渲染核心测试场景（PBR 球、阴影、10 万实例 Culling、Bloom），自动比对基线 PNG 像素误差，防止着色器或管线重构引入视觉退化。
    3. WASM 编译与体积门禁检查（每次里程碑验证 `wasm-pack` 构建与 `.wasm` gzip 体积）及 Chrome WebGPU 零警告实测。

---

## ADR-011：物理独立、按需懒加载的纯 TypeScript WebGL2 兼容后端（宪法 v1.2 修订）
- **状态**：已锁定（已落地，Spec 006）
- **背景**：在真实移动端测试中（尤其是国产 Android 机型、华为/鸿蒙系统、内置 WebView 及旧版 iOS 浏览器），`navigator.gpu` 缺失或 `requestAdapter()` 返回 `null` 仍是普遍现状。若完全拒绝渲染，移动访客在 Playground 与业务应用中将直接遭遇报错死胡同；但若在 `wgpu` 内开启 `GL` 后端，会导致核心 WASM 体积暴涨至 800 KB–1.2 MB+ 并破坏 Compute 管线。
- **决策**：
  1. **双系统物理隔离**：在 `packages/gpujs/src/backends/` 中抽出统一 `RenderBackend` 抽象层。主系统保持现有 `WasmWebGpuBackend`（Rust `gpujs-core` + `wgpu`，零改动）；新增独立、零外部依赖的纯 TypeScript `WebGl2Backend`（`packages/gpujs/src/backends/webgl2/`），通过动态 `import()` 按需加载。
  2. **零首屏税与零 WASM 浪费**：WebGPU 可用浏览器永不下载 WebGL2 chunk（`0 KB` 额外体积）；无 WebGPU 浏览器在预探测阶段跳过 `gpujs_wasm_bg.wasm`（省去 328.6 KB Brotli 下载与 WASM 编译），仅拉取 `< 60 KB` gzip 的纯 TS WebGL2 兼容模块。
  3. **显式可控与诚实降级**：`WebGPURenderer.create(canvas, { fallback?: 'webgl2' | 'none' })` 默认 `fallback: 'webgl2'`，并暴露只读 `renderer.backend: 'webgpu' | 'webgl2'`；官网首页 Hero 显式传 `fallback: 'none'` 以保留高清录屏降级，Playground 默认走 WebGL2 兼容渲染并展示后端状态徽章。
  4. **严格边界**：OpenGL `[-1, 1]` 投影矩阵与 GLSL ES 3.00 着色器严格隔离在 `backends/webgl2/` 目录内，严禁渗入 `crates/` 或 WebGPU 路径。
