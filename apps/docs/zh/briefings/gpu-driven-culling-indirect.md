# GPU-Driven Rendering、Compute 视锥剔除与 WASM 零拷桥接

> **主题模块**：10 万级 GPU-Driven 实例化、Compute 视锥剔除与零拷贝内存桥接
> **核心代码**：`crates/mojing-core/src/scene/instanced_pool.rs`、`shaders/compute/cull_instances.wgsl`、`renderer/culling.rs`、`packages/gpujs/src/scene/instanced-pool.ts`

## 1. 为什么传统 `InstancedMesh` 在 10 万动态物体下依然卡顿？

即便是 Three.js 里的优化写法 `InstancedMesh`，在 10 万动态物体场景下依然面临 **3 道物理墙**：
1. **CPU 矩阵组装墙**：JS 每帧要为 10 万个物体调用 `Matrix4.compose(pos, quat, scale)`（64 字节/实例 = **6.4 MB/帧** 带宽），消耗大量单线程 CPU 时间。
2. **无逐实例视锥剔除**：Three.js 的 `InstancedMesh` 要么整批不剔除（`frustumCulled = false`），导致视锥外 70% 的不可见物体依然跑完整个顶点着色器管线；要么在 JS 侧手写剔除，CPU 直接打满。
3. **跨边界拷贝开销**：普通 WASM 绑定如果逐物体调用 FFI 或反复拷贝 `Float32Array`，内存带宽会被直接吃干。

## 2. `gpujs` 的 GPU-Driven 反转管线（1 次 Indirect Draw 画出 10 万物体）

在 `cull_instances.wgsl` + `renderer/culling.rs` 中，我们把渲染循环彻底反转让 GPU 自己做主：
1. **紧凑 TRS 上传（节省 25% 带宽 + 省去 CPU 矩阵乘法）**：
   - JS 只直接写 12 个 `f32`（`pos + quat + scale` = 48 字节，3 个天然 16 字节对齐的 `vec4`），不算任何 `4×4` 矩阵。
   - **法线矩阵零求逆绝招**：对 TRS 变换，数学上 `(R · S)^(-T) = R · diag(1/sx, 1/sy, 1/sz)`，Compute Shader 只花 12 次 ALU 即可精确算出抗非均匀缩放与负缩放（镜像）的法线矩阵！
2. **GPU 并行 6 平面视锥剔除**：
   - `workgroup_size(64, 1, 1)`，10 万实例只需 `1,563` 个工作组，Apple Silicon GPU 耗时不到 **0.1 ms**。
   - 包围球半径按 `max(|sx|, |sy|, |sz|)` 保守缩放，绝不会在屏幕边缘误剔除拉伸物体。
3. **原子压缩 + `draw_indexed_indirect`**：
   - 存活实例通过 `let slot = atomicAdd(&indirect_args.instance_count, 1u);` 紧致写入 `visible_indices[slot] = idx;`。
   - 主渲染 Pass 不需要 CPU 知道到底有几个物体可见，直接调用 `pass.draw_indexed_indirect(&pool.indirect_args_buf, 0)`——**GPU 自己读自己算出来的 `instance_count`，1 次 DrawCall 精准画出全部可见物体！**

## 3. WASM 线性内存零拷视图与 `memory.grow()` 防 Detached 陷阱

这是 Rust + WASM 前端引擎最隐蔽的线上崩溃点之一：
- `packages/gpujs` 通过 `loadWasmModule()` 拿到 `WebAssembly.Memory`，直接用 `new Float32Array(wasmMemory.buffer, ptr, len)` 让 JS 写进 Rust `Vec<f32>` 的原地内存（**0 拷贝、0 GC 分配**）。
- **致命坑**：一旦 Rust 侧发生堆扩容（例如调用 `pool.reserve(200_000)` 触发 `WebAssembly.Memory.grow()`），旧的 `ArrayBuffer` 会瞬间变为 **detached（`byteLength === 0`）**，任何缓存的 `Float32Array` 都会直接抛 `TypeError`！
- **`gpujs` 防护机制**（见 `webgpu-renderer.ts::createPoolBridge`）：每次 `writeTransforms` / `writeColors` 前检查 `cached.buffer === wasmMemory.buffer && cached.buffer.byteLength > 0 && cached.byteOffset === ptr`，一旦内存增长或重分配即无感毫秒级重绑，彻底杜绝 detached 崩溃。

## 4. 非阻塞双缓冲 GPU 统计回读（零管线停顿）

为了在 HUD 上实时显示 `Visible Instances` 和 `Culled Ratio`，**绝对不能在每帧同步 `await mapAsync`**（那会强制 CPU 等 GPU 冲刷完整个队列，帧率腰斩！）。
- `InstancedPoolRecord` 配备 2 块 4 字节 `MAP_READ` Staging Buffer（Ping-Pong 双缓冲）与 `Arc<AtomicU8>` 状态机。
- 第 `N` 帧异步拷贝 `indirect_args.instance_count` 到槽位 `0` 并触发 `map_async`；第 `N+1` 帧非阻塞轮询已完成的槽位读出可见数并 `unmap`——**Native Metal 与 WebGPU 浏览器零停顿通用！**

## 5. 延伸阅读

继续阅读 [Render Graph、阴影与 Bloom](/zh/briefings/render-graph-shadows-bloom)，深入 5-Pass HDR 渲染图、Reverse-Z 软阴影与 Karis 防闪烁泛光。
