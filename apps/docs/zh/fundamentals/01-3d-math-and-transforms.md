# 01 · 3D 空间与变换直觉：坐标系、向量、矩阵与 MVP

> **零前置知识要求。** 只要你写过 HTML/CSS 的 `(x, y)` 坐标，就已经掌握了三分之二。本课用最直白的直觉帮你建立 3D 空间感，读完就能彻底看懂 `ObjectNode`、`PerspectiveCamera`、`Vec3`、`Quat`、`Euler`，以及为什么 `gpujs` 永远不需要手动调用 `updateMatrixWorld()`。

## 一句话生活类比：在电影摄影棚里拍戏

搭建一个 3D 场景，本质上和在摄影棚里摆道具、架摄像机一模一样：
- 每个道具（头盔、汽车、星球）出厂时都以**自己的中心**为原点 `(0, 0, 0)`（**局部空间 Local Space**）。
- 场务把道具摆放到摄影棚的某个位置、转个角度、放大缩小（**模型变换 Model → 世界空间 World Space**）。
- 摄影师把摄像机架在三脚架上对准主角（**视图变换 View → 相机空间 Camera Space**）。
- 摄像机镜头按照“近大远小”的透视规律，把立体世界压成一张平面胶片（**投影变换 Projection → 裁剪/屏幕空间 Clip Space**）。

这四步接力——**局部 → 世界 → 相机 → 裁剪（MVP 流水线）**——就是所有现代 3D 引擎的核心骨架。

---

## 1. 右手 Y-up 坐标系（Right-Handed Y-Up）

在 2D CSS 里，`+X` 向右、`+Y` 向下；进入 3D 后多了一条深度轴 `Z`。不同软件对朝向的约定不同，而 `gpujs` 采用与 **Three.js**、**glTF 2.0** 完全一致的 **右手 Y-up 坐标系**：

```text
                +Y（正上方）
                 │
                 │
                 │
                 └───────────► +X（正右方）
                /
               /
              ▼
            +Z（垂直屏幕朝向你的眼睛）
           -Z（深入屏幕内部，即相机的默认正前方）
```

伸出你的右手验证一下：
- **大拇指**指向右（`+X`）；
- **食指**指向上（`+Y`）；
- **中指**自然弯曲指向你自己（`+Z`）；
- 因此，面向屏幕“向前看”就是沿着 **`-Z`** 方向。

![左手坐标系与右手坐标系对比图示](/images/coordinate-system.jpg)

*左手坐标系（左）与右手坐标系（右）对比 —— **`gpujs` 采用右侧的右手 Y-up 坐标系**：`+X` 向右、`+Y` 向上、`+Z` 朝向屏幕外（观察者方向），相机默认沿 `-Z` 向前看。*

::: tip 为什么 `gpujs` 选择右手 Y-up？
Web 3D 生态中 99% 的 `.glb` / glTF 2.0 模型和 Three.js 教程都基于右手 Y-up。保持完全一致意味着你加载 `DamagedHelmet.glb` 或迁移 Three.js 业务时，永远不需要手动翻转坐标轴或反转面朝向。
:::

---

## 2. 向量（`Vec3`）：位置与方向的通用语言

一个三维向量 `(x, y, z)` 在 3D 开发中扮演两种角色：
1. **点（Position）**：空间里的一个坐标，例如 `cube.position.set(2, 1, -3)`。
2. **方向（Direction）**：一根带朝向的箭头，例如表面法线 `(0, 1, 0)`（垂直向上）或太阳照射方向 `[0.6, 0.85, 0.45]`。

全篇文档里最常出现的两个向量运算其实非常直观：
- **点积（Dot Product，`dot(A, B)`）**：衡量两个单位方向的“贴合程度”——同向为 `1.0`，垂直（`90°`）为 `0.0`，反向为 `-1.0`。光照计算的核心就是 `max(dot(法线, 光源方向), 0.0)`：表面正对太阳时最亮，侧着变暗，背光为 0！
- **叉积（Cross Product，`cross(A, B)`）**：给出同时垂直于 `A` 和 `B` 的第三根方向向量。相机的 `lookAt()` 就是用“前方向”和“上方向”做叉积算出相机的“右方向”。

---

## 3. 旋转为什么同时有欧拉角（`Euler`）和四元数（`Quat`）？

平移（`position`）和缩放（`scale`）只需要 3 个数，但 3D 旋转要微妙得多：

- **欧拉角（`Euler(x, y, z)`，单位弧度）**：最符合人类直觉（“绕 Y 轴转 45°”）。但连续绕三个轴旋转会出现著名的**万向节死锁（Gimbal Lock）**——当俯仰角转到 `±90°` 时两个旋转轴重合，导致丢失一个旋转自由度，插值也会歪斜。
- **四元数（`Quat(x, y, z, w)`）**：用 4 个数表示“绕空间任意一根轴转 θ 度”。它**彻底没有万向节死锁**、连续旋转组合稳定，而且球面插值（Slerp）丝滑均匀。

在 `gpujs` 中，每个 `ObjectNode` 同时提供 `rotation`（欧拉角）和 `quaternion`（四元数）并自动双向同步：
- 写业务代码时，安心用直观的 `cube.rotateY(dt)` 或 `floor.rotation.x = -Math.PI / 2`；
- 引擎底层则统一打包成紧凑的 **TRS**（平移 `T` + 四元数 `R` + 缩放 `S`）提交给 Rust 与 GPU。

---

## 4. 矩阵（`Mat4`）与 MVP 变换流水线

一个 **`4×4` 矩阵（16 个浮点数）**可以把平移、旋转、缩放全部揉进同一张数表里，让 GPU 用一条硬件指令 `mat4 * vec4` 同时变换数百万个顶点：

```text
   模型局部顶点        Model 矩阵 (M)         View 矩阵 (V)         Projection 矩阵 (P)
  [x, y, z, 1]  ───►   世界空间坐标    ───►   相机空间坐标    ───►      裁剪空间坐标
  （道具自身原点）      （摄影棚地板）        （以相机为原点）        （近大远小视锥体）
                                                                             │
                                                                      透视除法 (/ w)
                                                                             ▼
                                                                   NDC -> 最终屏幕像素
```

- **父子层级（场景图 Scene Graph）**：把月球挂载到地球节点下（`earth.add(moon)`）时，月球的世界矩阵非常简单：
  `WorldMatrix(月球) = WorldMatrix(地球) × LocalMatrix(月球)`
  地球一动，月球就自动跟着公转！
- **法线矩阵（`normal_matrix`）**：如果对一个球体做非等比缩放（比如 `scale(2, 0.5, 1)` 压成椭球），直接拿 `Model` 矩阵去乘表面法线会让法线歪斜、不再垂直于表面，导致高光错乱。因此着色器里必须用 `Model` 左上角 `3×3` 的**逆转置矩阵**来变换法线。

---

## 5. 为什么 `gpujs` 要这样设计场景变换？

| 传统 WebGL / JS 引擎痛点 | `gpujs` 的架构解法 | 带来的真实收益 |
| :--- | :--- | :--- |
| 用对象引用树（如 JS `children` 或 Rust `Rc<RefCell>`）递归遍历，且常需手动调用 `updateMatrixWorld()` | **Rust 端扁平拓扑有序数组 + `SlotMap` 代数句柄**（`crates/gpujs-core/src/scene/`） | 保证父节点永远排在子节点前面，单次连续内存线性循环即可算完所有世界矩阵，CPU 缓存命中率拉满。 |
| 每次修改 `position` 立刻在 JS 主线程重算矩阵 | 响应式 `Vec3`/`Quat`/`Euler` 修改时仅置位 1 个**脏标记**，`renderer.render()` 时合批打包为二进制命令流 | 一帧改 10 次坐标也只提交最终值，且**每帧仅跨越 1 次 JS→WASM 边界**。 |
| 每实例上传 64 字节 `Mat4`（10 万实例需 `6.4 MB/帧`） | 仅上传 **48 字节紧凑 TRS**（位移+四元数+缩放），交给 GPU Compute 并行展开 | CPU→GPU 传输带宽直接降低 **25%**（`4.8 MB` vs `6.4 MB`）。 |

---

## 6. 最小示例与仓库源码落点

```ts
import { BoxGeometry, Mesh, ObjectNode, PbrMaterial, PerspectiveCamera, Scene } from '@gpujs-org/core';

const scene = new Scene();
const pivot = new ObjectNode(); // 位于 (0, 0, 0) 的不可见父节点
const satellite = new Mesh(BoxGeometry.create(0.5, 0.5, 0.5), new PbrMaterial());

// 在父节点局部空间中偏移 3 个单位
satellite.position.set(3, 0, 0);
pivot.add(satellite);
scene.add(pivot);

// 旋转父节点，子节点自动在世界空间公转 —— 无需手动调用 updateMatrixWorld()
pivot.rotateY(0.02);

// 透视相机自动生成 View（位置+朝向）与 Projection（视场角、宽高比、近/远平面）
const camera = new PerspectiveCamera(50, 16 / 9, 0.05, 50_000);
camera.position.set(0, 4, 8);
camera.lookAt([0, 0, 0]);
```

- **对应源码位置**：
  - TypeScript 响应式数学基元：`packages/gpujs/src/math/index.ts`
  - Rust SIMD 矩阵与相机投影：`crates/gpujs-core/src/math/mod.rs`
  - 扁平拓扑场景图求值：`crates/gpujs-core/src/scene/mod.rs`

---

## 本节速查词汇表

| 术语 | 大白话解释 |
| :--- | :--- |
| **局部 / 世界空间** | 以物体自己为原点的坐标 vs 以整个场景中心为原点的坐标。 |
| **MVP（`M`, `V`, `P`）** | 模型、视图、投影三大 `4×4` 矩阵，把 3D 顶点一路变成 2D 屏幕位置。 |
| **四元数（`Quat`）** | 永不万向节死锁的 4 分量旋转表示，用于精准稳定的 3D 朝向计算。 |
| **TRS** | 平移（3）+ 四元数（4）+ 缩放（3）+ 对齐填充组成的 48 字节紧凑变换包。 |
| **视锥体（Frustum）** | 相机镜头能看到的空间范围，形状像一个切掉尖头的四棱锥。 |

## 学完本课可直接继续阅读
- 下一课：**[02 · 一个像素的诞生：网格、光栅化与 Reverse-Z](/zh/fundamentals/02-gpu-pipeline-and-depth)**
- 已解锁的进阶文档：[坐标系与 Reverse-Z 深度](/zh/concepts/coordinates-reverse-z) · [场景图、渲染循环与资源释放](/zh/concepts/scene-and-lifecycle) · [OrbitControls 与错误处理](/zh/tutorials/controls-and-errors)
