# wgpu 资源模型与 Reverse-Z 深度系统

> **主题模块**：核心场景图、渲染器底座与 Reverse-Z 深度系统
> **面向读者**：Rust 老手视角——跳过基础语法，直击现代 GPU 渲染架构核心差异与本仓库真实代码映射。

## 1. 为什么现代引擎必须用 Reverse-Z（而不是 OpenGL `[-1, 1]`）？

在传统 WebGL / Three.js（OpenGL NDC）里，深度缓冲把近平面映射到 `-1.0`（写入深度缓冲 `0.0`），远平面映射到 `+1.0`（写入 `1.0`）。这会引发一个经典硬件数学灾难：
- 透视投影后的深度分布与 `1 / z` 成正比：**几乎所有远距离物体都挤在 `[0.99, 1.0]` 之间**。
- 而 IEEE 754 `f32` 浮点数的尾数精度恰好在 **`1.0` 附近最粗糙**，在 **`0.0` 附近指数级密集**！两个非线性叠加导致远距离大场景（CAD、数字孪生、户外地形）必然出现严重的 Z-Fighting 闪烁。

**Reverse-Z 的绝妙反转**（见 `crates/mojing-core/src/math/mod.rs`）：
- 将近平面映射到 `1.0`，远平面映射到 `0.0`（支持 `far = f32::INFINITY` 无限远平面！）。
- `1 / z` 的远距离压缩效应，恰好落在了 `f32` 接近 `0.0` 的超高指数精度区——**两者互相抵消，全深度范围精度近乎均匀！**
- 配套渲染状态改变（见 `crates/mojing-core/src/renderer/mod.rs`）：
  1. 深度缓冲格式：`wgpu::TextureFormat::Depth32Float`（绝不用 `Depth24Plus` 整型，整数没有接近 0 的指数精度优势）。
  2. 深度比较函数：`CompareFunction::GreaterEqual`（离相机越近，深度值越**大**）。
  3. 每帧清屏深度值：`LoadOp::Clear(0.0)`（最远背景深度为 `0.0`）。

## 2. `wgpu` 核心对象模型（用 Rust 所有权思维秒懂）

| wgpu 对象 | 职责与代价 | 最佳实践（`gpujs` 落地方式） |
| :--- | :--- | :--- |
| **`Instance / Adapter`** | 枚举物理 GPU（Metal / Vulkan / DX12 / 浏览器 WebGPU） | 启动时异步获取一次 |
| **`Device`** | 逻辑 GPU 工厂：创建 Buffer、Texture、Pipeline、BindGroup | 线程安全（内部 `Arc`），`device.poll(PollType::wait_indefinitely())` 驱动异步回读 |
| **`Queue`** | 命令提交与数据上传通道（`write_buffer`、`submit`、`present`） | 统一使用 `queue.present(surface_texture)` 呈现窗口帧 |
| **`RenderPipeline`** | **极重对象**（编译 WGSL -> MSL/SPIR-V/DXIL + 固化混合/剔除/深度状态） | 绝不能每帧创建！必须按 `PipelineKey` 放进 `HashMap` 复用（见 `Engine::pipeline_cache`） |
| **`BindGroup`** | 把具体 Buffer/Texture 绑定到 WGSL `@group(N) @binding(M)` 槽位 | 按**更新频率**严格分层，避免每物体重绑 |

### 本仓库的 3 级 BindGroup 频率分层
```wgsl
@group(0) @binding(0) var<uniform> frame: FrameUniform;          // 每帧更新 1 次（相机/视锥/时间）
// @group(1) 专用于 Per-Material（挂载 PBR 纹理与材质参数）
@group(2) @binding(0) var<storage, read> objects: array<ObjectGpuData>; // 连续对象池
@group(2) @binding(1) var<storage, read> visible_indices: array<u32>;   // 可见索引重定向表
```
**架构深意**：哪怕最初只画几个立方体，`basic.wgsl` 从第一天起就采用 `objects[visible_indices[in.instance_index]]` 间接寻址——这意味着后续接入 **Compute Shader 视锥剔除 + `draw_indexed_indirect`** 时，主渲染着色器的寻址模型**一行都不用重构**！

## 3. WGSL 内存对齐的血泪实战（本轮刚踩并立刻解决的真实案例）

WGSL 对 `uniform` 缓冲区的 `std140` 对齐要求极严：
- `vec3<f32>` 对齐是 **16 字节**（不是 12 字节）。
- `array<T, N>` 在 `uniform` 中元素步长必须是 **16 字节的倍数**（这就是为何在测试中 `encase` 立刻拦下了把 `[f32; 4]` 视为 4 个 stride=4 元素的数组！）。

**`gpujs` 采用的生产级零开销解法**（见 `crates/mojing-core/src/renderer/mod.rs`）：
- 所有 GPU 结构体统一采用 16 字节天然对齐类型（`[[f32; 4]; 4]`、`[f32; 4]`、`[u32; 4]`），杜绝任何 `vec3`。
- 配合 `#[repr(C)]` + `bytemuck::Pod` + Rust 2024 编译期 `const _: () = { assert!(size_of::<...>() == ...); assert!(offset_of!(...) == ...); };`：
  - **0 堆内存分配**：每帧直接 `bytemuck::bytes_of(&frame_uniform)` 零拷贝写入 GPU；
  - **编译期防错**：任何字段偏移一旦破坏 16 字节对齐直接编译失败，绝不黑屏。

## 4. JS <-> WASM 零往返批处理设计

在 `packages/gpujs/src/renderer/webgpu-renderer.ts` 中：
- 执行 `new Mesh()`、`node.position.set(x, y, z)`、`node.add(child)` 时，**发生了 0 次 WASM FFI 调用**。
- TS 侧同步分配单调递增的 `u32` client ID，并在 `renderer.render()` 时将所有脏节点序列化进紧凑的 4 字节对齐二进制 `CommandEncoder`，**每帧只跨 WASM 边界 1 次**（`wasm.submit_commands(bytes)`）。
- 同时用 `FinalizationRegistry` + 显式 `dispose()` 双保险自动向命令队列写入 `DESTROY_*`，兼顾可控释放与防 OOM 兜底。

## 5. 延伸阅读：PBR 与 Compute HDR IBL

继续阅读 [WGSL PBR 与 Compute HDR IBL](/zh/briefings/wgsl-pbr-and-ibl-compute)，深入 `@group(1)` 材质绑定层、Cook-Torrance GGX 数学、WebGPU 纹理格式避坑以及纯 GPU Compute Shader 预滤波 HDR 环境贴图。
