# 双轨拾取（SAH BVH + GPU ID-Buffer）、自定义 WGSL 与 OrbitControls

> **主题模块**：双轨拾取（CPU SAH BVH + GPU ID-Buffer）、双模式自定义 WGSL 与 OrbitControls
> **面向读者**：希望构建高精度 3D 交互拾取与安全用户自定义 WGSL 着色器管线的开发者。

## 1. 为什么需要"双轨拾取"架构（CPU SAH BVH vs. GPU ID-Buffer）？

在 3D 引擎中，没有单一的拾取算法能同时满足"高精度几何查询"与"十万级动态实例化框选"两个极端场景：

| 维度 | CPU 轨道 (`Scene::raycast` + SAH BVH) | GPU 轨道 (`renderer.pick` / `pickRect`) |
| --- | --- | --- |
| **复杂度** | `O(log N)` 局部空间包围盒剪枝 | `O(1)` 像素读回（与实例化数量无关） |
| **返回信息** | 精确三角面索引、重心插值法线与 UV、世界交点 | `(nodeId, instanceId)` + Reverse-Z 还原 `worldPosition` |
| **同步 / 异步** | 完全同步（`< 0.5 ms` on 50k triangles） | 异步 Promise（内置 FIFO 队列防 Staging Buffer 冲突） |
| **最佳场景** | CAD 吸附、法线贴花、悬停精确定位、单网格碰撞 | 100k `InstancedPool` 点选、Shift+拖拽矩形框选 |

## 2. CPU 轨道：Flat SAH BVH 与懒构建缓存

在 [bvh.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/math/bvh.rs) 与 [raycast.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/scene/raycast.rs) 中：

1. **缓存友好的 32 字节扁平节点 (`BvhNode`)**：
   - 不使用指针树（`Box<Node>`），所有节点连续排布在 `Vec<BvhNode>` 中，每个节点仅占 32 字节（`min: [f32; 3]`, `left_or_first: u32`, `max: [f32; 3]`, `tri_count: u32`），一条缓存行即可容纳 2 个节点。
2. **8-Bin Surface Area Heuristic (SAH)**：
   - 相比中点切分，8-bin SAH 沿最长轴计算最优分裂面代价 `C = A_L · N_L + A_R · N_R`，在非均匀网格（如建筑、工业 CAD、glTF 地形）上可减少 2~4 倍求交次数。
   - 遍历时采用 **近子节点优先（Near-Child-First）** 栈顺序并实时更新 `t_max`，命中近面后立即剪枝所有更远分支。
3. **懒构建（Lazy Per-Geometry Cache）**：
   - 普通几何体渲染时不消耗构建 BVH 的 CPU 与内存；仅在首次调用 `scene.raycast()` 且射线通过该节点世界 AABB 粗筛后，才在局部空间构建并按 `GeometryId` 缓存 BVH（同几何体被多个 `Mesh` 复用时共享同一棵 BVH）。
   - 世界法线变换严格使用局部模型矩阵的逆转置矩阵（`inverse().transpose()`），确保非等比缩放（Non-Uniform Scale）下法线依然正交于表面。

## 3. GPU 轨道：`Rgba32Uint` 深度位打包与零冲突异步读回

在 [picking.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/picking.wgsl) 与 [picking.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/picking.rs) 中，我们解决了一个 WebGPU 规范中非常隐蔽的跨端陷阱：

1. **绕过 Chrome Dawn 对 `Depth32Float` 拷贝的限制**：
   - WebGPU 核心规范禁止直接对 `Depth32Float` 纹理执行 `copy_texture_to_buffer`。
   - 我们的解法是把 ID 缓冲格式设计为单张 **`Rgba32Uint`**（每像素 16 字节）：
     - `.r = node_id`（对于 `InstancedPool` 为 `pool_id`）
     - `.g = instance_id`（普通 `Mesh` 为 `0`，`InstancedPool` 为经过 GPU 剔除后映射回原槽位的逻辑 `instance_id`）
     - `.b = bitcast<u32>(in.clip_position.z)`（直接把片元精确 Reverse-Z 深度按 IEEE-754 位模式写入无符号整型通道！）
     - `.a = 0u`
   - 这样既 100% 符合 Chrome Dawn 校验，又把 `ID + 深度` 合并进**一次** `copy_texture_to_buffer` 读回！
2. **256 字节行对齐与框选去重**：
   - WebGPU 要求 `bytes_per_row` 必须对齐到 `256` 字节（`wgpu::COPY_BYTES_PER_ROW_ALIGNMENT`）。单像素 `1×1` 与矩形框选 `w×h` 均由 `aligned_bytes_per_row(w * 16)` 统一计算，读回后按 `HashSet<(u32, u32)>` 去重并过滤背景 `(0, 0)`。
3. **无 Borrow 冲突的 WASM 异步读回**：
   - 在 `wasm-bindgen` 中，如果 `pub async fn pick_async(&mut self, ...)` 跨越 `await` 持有 `&mut self`，同时 `requestAnimationFrame` 调用 `wasm.render()` 就会触发致命的 `recursive use of an object detected`！
   - 我们在 [crates/gpujs-wasm/src/lib.rs](https://github.com/mojing-org/gpujs/blob/main/crates/gpujs-wasm/src/lib.rs) 中将 `pick_async` / `pick_rect_async` 设计为**同步返回 `js_sys::Promise`**：先同步编码并提交 Picking Pass，立即释放 `&mut self`，仅把拥有所有权的 `staging: wgpu::Buffer` move 进 `wasm_bindgen_futures::future_to_promise(...)` 完成异步 `map_async`，彻底根除并发借用崩溃。

## 4. 双模式 `CustomShaderMaterial` 与非破坏性 WGSL 编译保护

在 [custom_material.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/resource/custom_material.rs) 中，开发者可按需在两种模式之间自由选择：

1. **Raw WGSL 模式 (`mode: 'raw'`)**：
   - 引擎自动注入内置 `FrameUniforms` (`@group(0)`)、`ObjectUniforms` + `visible_indices` (`@group(1)`) 与 `array<vec4<f32>, 16>` 的 `custom` 动态 Uniform 块 (`@group(2)`)。
   - 用户只需专注编写 `vs_main` 与 `fs_main`（例如全息 Fresnel 能量球），直接融入主 HDR Render Graph（支持 4× MSAA、Bloom 与 ACES/AgX）。
2. **PBR Hook 模式 (`mode: 'pbr-hook'`)**：
   - 无需重写 Cook-Torrance BRDF、IBL 采样或 PCF 阴影，仅需提供两个短函数：
     - `fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32>`：返回局部空间顶点位移向量（如动态波浪、风吹植被）。
     - `fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput`：修改 `base_color`、`metallic`、`roughness`、`emissive` 等 PBR 材质参数。
   - **关键亮点 — 阴影同步位移**：引擎在编译 `pbr-hook` 材质时，同步使用同一份 `hook_vertex` 源码编译专属的阴影深度管线（`compose_pbr_hook_shadow_wgsl`），让波浪形变的物体在地面上投射出实时随形变摆动的软阴影！
3. **非破坏性错误隔离 (`push_error_scope`)**：
   - 编译用户 WGSL 前调用 `device.push_error_scope(wgpu::ErrorFilter::Validation)`，随后异步 `.pop().await` 捕获全部着色器语法/类型错误，解析出精确行号并转化为结构化 `GpuJsError('SHADER_COMPILATION_ERROR')`。
   - 即使传入完全损坏的 WGSL，也不会产生任何未捕获的浏览器控制台警告，更不会破坏正在 60 FPS 运行的现有场景管线。

## 5. 零依赖阻尼 `OrbitControls`

[orbit-controls.ts](https://github.com/mojing-org/gpujs/blob/main/packages/gpujs/src/controls/orbit-controls.ts) 采用纯 TypeScript 球面坐标（`radius`, `theta`, `phi`）实现：

- 左键旋转（极角钳制在 `[0.01, π - 0.01]` 杜绝万向锁）、右键/Shift+左键屏幕空间平移、滚轮对数平滑缩放、双指触摸缩放/平移。
- 指数衰减阻尼（`1 - exp(-dampingFactor * 60 * dt)`）确保在 60Hz / 120Hz / 144Hz 显示器上手感一致。
- 完整实现 `dispose()`，精准移除全部 `canvas` 与 `window` 监听器，杜绝 SPA 路由切换时的事件泄漏。

## 6. 延伸阅读

继续阅读 [WASM 体积审计与分发](/zh/briefings/wasm-perf-and-release)，查看 `v0.1.1` 完整体积审计、SIMD128 与多包管理器发布实践。
