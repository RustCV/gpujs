# 05 · 3D 交互与拾取原理：射线反投影、SAH BVH 与 GPU ID-Buffer

> **本课收获：** 读完后你将彻底理解“在 2D 屏幕上点一下鼠标，引擎是怎么知道点了哪个 3D 物体”的两种核心方案：为什么 5 万面模型必须靠 **SAH BVH 空间加速树** 做到 `< 0.5 ms`，以及为什么面对 10 万个动态实例与框选时，必须引入 `gpujs` 的第二轨道——**O(1) GPU `Rgba32Uint` ID-Buffer 拾取**。

## 一句话生活类比：查图书馆索引卡 vs 查“数字填色地图”

想知道用户鼠标点中了 3D 世界里的谁，业界有两条完全不同的路线——`gpujs` 把**两条路线原生合二为一**：
1. **CPU 轨道（射线检测 + SAH BVH）** = **图书馆分层索引**：从相机穿过鼠标位置射出一道隐形激光。不去逐个检查 5 万本书（三角形），而是沿着层层嵌套的房间包围盒（**BVH**）二分定位，最终只需检查大约 20 个三角形！
2. **GPU 轨道（ID-Buffer 离屏拾取）** = **数字填色画**：让显卡偷偷把当前画面画到一张离屏图上，但像素里不存光照颜色，而是直接写入整数 `(nodeId, instanceId, 深度位)`。点击 `(x, y)` 或拉一个矩形框，直接读出这几个整数，**无论场景有 100 个还是 10 万个运动物体都是 O(1) 常数耗时**！

---

## 1. 从 2D 鼠标点击生成 3D 射线（`screenPointToRay`）

第 01 课我们用 `Projection × View` 把 3D 物体投影到了 2D 屏幕。拾取正好是把这套数学**倒着算回去（反投影 Unprojection）**：
1. 把画布上的鼠标 CSS 坐标 `(x, y)` 换算成标准化设备坐标 `ndcX ∈ [-1, 1]`、`ndcY ∈ [-1, 1]`；
2. 取裁剪空间里的近平面点与远平面点，分别乘以相机**视图投影逆矩阵（`invViewProj`）**；
3. 两点相减并归一化 → 得到一条从相机发出、精准穿过鼠标像素的 3D **射线（`origin` + `direction`）**！

---

## 2. 轨道一：CPU 精确射线求交与 8-Bin SAH BVH

拿到射线后，用经典的 **Möller–Trumbore 算法** 测试射线与单个三角形是否相交，不仅能算出精确交点距离 `t`，还能得到**重心坐标 `(u, v)`**，顺带插值出该点精确的表面法线与贴图 UV。

### 为什么不能暴力遍历？BVH 如何加速 1000 倍？
如果一个圆环有 51,200 个三角形，暴力逐个求交需要算 5 万多次（在 JS 里可能卡顿十几毫秒）。
因此，`gpujs` 在首次对几何体调用 `scene.raycast()` 时，会在 Rust 侧按需懒构建一棵 **BVH（层次包围盒树）**：

```text
                [ 根节点 AABB：包住整个 5 万面圆环 ]
                        /                    \
               [ 左半边包围盒 ]           [ 右半边包围盒 ]
               /            \            （射线没碰着？瞬间直接
         [ 四分之一盒 ]     [ ... ]       跳过整整 25,000 个三角形！）
              │
       最终仅精确检测约 18 个三角形！ ==> 全程 < 0.5 ms（实测平均 0.10 ms）
```

- **AABB（轴对齐包围盒）**：仅用 6 个数（`minX..maxZ`）定义的方盒子，射线与 AABB 求交只需几条极快的 SIMD 比较指令。
- **8-Bin SAH（表面积启发式划分）**：建树时不机械地对半切，而是在每个轴上评估 8 个候选切面，选出让“子盒表面积 × 三角形数”期望代价最小的切分方案，查询效率远超普通中点切分。
- **扁平连续数组存储**：Rust 把整棵 BVH 树铺平在一个连续的 `Vec<BvhNode>` 里（零指针跳转），CPU 缓存极度友好。

---

## 3. 轨道二：O(1) GPU ID-Buffer 拾取（`pick` 与 `pickRect`）

CPU BVH 对静态高精度模型无懈可击——**但是**如果场景里有 `InstancedPool` 的 **10 万个实时舞动立方体**、带自定义 WGSL 顶点形变的波浪，或者用户按住 **Shift + 拖拽框选** 了屏幕上 4,000 个物体怎么办？
每帧给 10 万个动态实例重建 CPU BVH 会瞬间把帧率拖垮！

这就是 `gpujs` 设计按需 **GPU ID-Buffer 通道** 的原因：

```text
  用户点击 (x, y) 或 Shift+拖拽框选 (x, y, w, h)
               │
               ▼
  [GpuPickingPass]（仅在调用 pick() / pickRect() 时按需执行，平时 0 开销！）
   把场景画到离屏 Rgba32Uint 整数纹理（每像素 16 字节）：
     • R = nodeId (u32)
     • G = instanceId (u32)
     • B = bitcast<u32>(Reverse-Z 深度 f32)   <-- 原封不动打包 32 位 IEEE-754 深度位！
     • A = 1u（命中标志）
               │
               ▼
  仅把点击的 1×1 像素（或框选的 w×h 矩形）拷贝到小块暂存缓冲并异步回读
               │
               ▼
  把读回的 Reverse-Z 深度位还原成 f32，乘以 invViewProj 精准反投影出 3D 世界坐标！
```

### 实战怎么选？一眼对照表

| 业务需求 | 推荐轨道 | 原因 |
| :--- | :--- | :--- |
| 需要精确三角面索引、插值法线或 UV（如贴花、CAD 测距） | **`scene.raycast(ray)`**（CPU SAH BVH） | 同步返回、5 万面 `< 0.5 ms`，给出精确重心 `normal`、`uv`、`triangleIndex`。 |
| 在 10 万个动态实例（`InstancedPool`）中点击拾取 | **`await renderer.pick(x, y)`**（GPU ID-Buffer） | O(1) 耗时不受实例数影响，天然兼容 GPU 剔除与顶点形变！ |
| 矩形框选 / 批量多选（`Shift+拖拽`） | **`await renderer.pickRect(x, y, w, h)`**（GPU ID-Buffer） | 一次离屏渲染读回整个选区，并在 Rust 内高速去重返回 `(nodeId, instanceId)` 列表。 |

---

## 4. 最小示例与仓库源码落点

```ts
// 轨道一：同步 CPU SAH BVH 射线求交（拿精确三角形与法线）
const ray = camera.screenPointToRay(cssX, cssY, canvas.clientWidth, canvas.clientHeight);
const cpuHits = scene.raycast(ray, { maxDistance: 500 });
if (cpuHits.length > 0) {
  console.log('命中三角形:', cpuHits[0].triangleIndex, '表面法线:', cpuHits[0].normal);
}

// 轨道二：O(1) GPU ID-Buffer 单点拾取与矩形框选（支持 10 万+ 实例）
const gpuHit = await renderer.pick(cssX, cssY, camera);
if (gpuHit) {
  console.log('节点:', gpuHit.nodeId, '实例:', gpuHit.instanceId, '世界坐标:', gpuHit.worldPosition);
}
const selected = await renderer.pickRect(rectX, rectY, rectW, rectH, camera);
```

- **对应源码位置**：
  - Rust 8-bin 扁平 SAH BVH：`crates/gpujs-core/src/math/bvh.rs` 与 `crates/gpujs-core/src/scene/raycast.rs`
  - GPU `Rgba32Uint` ID-Buffer 拾取：`crates/gpujs-core/src/renderer/picking.rs` 与 `shader/picking.wgsl`
  - WebGL2 兼容后端纯 TS BVH 与离屏拾取：`packages/gpujs/src/backends/webgl2/bvh.ts` 与 `webgl2-backend.ts`

---

## 本节速查词汇表

| 术语 | 大白话解释 |
| :--- | :--- |
| **反投影（Unprojection）** | 用相机逆矩阵把 2D 屏幕点反向还原成 3D 射线或世界坐标的过程。 |
| **AABB** | 轴对齐包围盒，用极少计算快速过滤掉射线根本碰不到的物体。 |
| **SAH BVH** | 按表面积启发式划分的层次包围盒二叉树，把 5 万面射线检测加速上千倍。 |
| **ID-Buffer** | 离屏整数纹理，每个像素直接存物体与实例 ID，实现 O(1) GPU 点击与框选。 |

## 学完本课可直接继续阅读
- 下一课：**[06 · 拆解 `gpujs` 从 0 到 1 的完整开发过程与架构取舍](/zh/fundamentals/06-how-gpujs-was-built)**
- 已解锁的进阶文档：[双轨拾取（SAH BVH + GPU）](/zh/tutorials/dual-picking) · [技术简报 05](/zh/briefings/05-dual-picking-and-custom-wgsl)
