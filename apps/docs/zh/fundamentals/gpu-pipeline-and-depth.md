# 一个像素的诞生：网格、光栅化与 Reverse-Z 深度系统

> **本课收获：** 读完后你将彻底搞懂 48 字节交错顶点、索引缓冲区、背面剔除、GPU 如何把 `Mesh` 变成屏幕像素、为什么远处物体会闪烁穿模（**Z-Fighting**），以及为什么 `gpujs` 原生坚持采用 **Reverse-Z `[1, 0]`（`Depth32Float`）**。

## 一句话生活类比：用无数平三角形折纸

为什么所有 3D 模型（人物、头盔、地形）最终都拆成**三角形**？
因为 3D 空间中任意 3 个点**永远共面**，绝不会像四边形那样扭曲成“薯片”，GPU 硬件因此能用极其高效的并行电路把三角形填满像素。

## 1. 拆解一个几何体（`Geometry`）

在 `gpujs` 中，每个 `Geometry` 上传到显存里都有两张表：

1. **顶点缓冲（Vertex Buffer）**：每个顶点紧凑打包为 **48 字节（12 个 `f32`）的交错布局**：
   - `position`（`vec3<f32>`，12 B）：顶点在局部空间的坐标。
   - `normal`（`vec3<f32>`，12 B）：表面朝向（法线），决定光照亮暗。
   - `uv`（`vec2<f32>`，8 B）：`[0, 1]` 贴图坐标，决定把 PNG 图片的哪一块贴到这个顶点上。
   - `tangent`（`vec4<f32>`，16 B）：切线与副切线手性符号（`w = ±1`），用于法线贴图（Normal Map）还原精细凹凸。
2. **索引缓冲（Index Buffer，`Uint32Array`）**：相邻三角形共享顶点时，不必重复存多份顶点数据，只需存 3 个整数下标（例如 `[0, 1, 2,  0, 2, 3]`），大幅节省显存与顶点着色计算。

```text
  gpujs 统一 48 字节交错顶点布局（packages/gpujs + crates/mojing-core）
  ┌──────────────────┬──────────────────┬──────────────┬──────────────────────┐
  │ position (12 B)  │  normal (12 B)   │   uv (8 B)   │    tangent (16 B)    │
  │   f32 × 3        │     f32 × 3      │   f32 × 2    │       f32 × 4        │
  └──────────────────┴──────────────────┴──────────────┴──────────────────────┘
  偏移量: 0           12                 24             32                    48 字节
```

::: tip 为什么要“交错打包（Interleaved）”而不是拆成 4 个数组？
当顶点着色器读取第 1024 号顶点时，GPU 只需读取**连续的一条 64 字节缓存行**即可一次拿到 position/normal/uv/tangent，避免在显存里跳来跳去导致缓存未命中。
:::

## 2. 硬件图形渲染管线（从三角形到屏幕像素）

每次调用 `renderer.render(scene, camera)`，GPU 都会让数据沿着这条并行流水线飞驰：

```text
  显存中的顶点缓冲 & 索引缓冲
               │
               ▼
  [1. 顶点着色器 Vertex Shader]   对每个顶点并行执行：乘以 MVP 矩阵 -> 算出裁剪空间坐标
               │
               ▼
  [2. 裁剪与背面剔除]             丢弃视锥外的三角形；丢弃背对相机的三角形（cullMode: 'back'）
               │
               ▼
  [3. 光栅化 Rasterizer]          找出三角形覆盖了哪些屏幕像素，并平滑插值出每个像素的法线/UV/深度
               │
               ▼
  [4. 片元着色器 Fragment Shader] 对每个覆盖像素并行执行：采样贴图、算 PBR 光照 -> 输出 RGBA 颜色
               │
               ▼
  [5. 深度测试 & 透明混合]        对比深度缓冲（Z-Buffer）只保留离相机最近的表面（或混合半透明玻璃）
               │
               ▼
          最终画面帧
```

### 背面剔除（`cullMode`）
对于封闭的立方体或头盔，你永远看不到它的“内壁”。在屏幕上按 **逆时针（CCW）** 顺序排列的三角形视为正面，顺时针视为背面。默认 `cullMode: 'back'` 会直接丢弃所有背面三角形，白白省下约 50% 的片元计算！只有薄片/树叶/地面等双面可见物体才需要设 `cullMode: 'none'`。

## 3. 深度缓冲、Z-Fighting 与为什么 `gpujs` 强制使用 Reverse-Z `[1, 0]`

当水杯挡在墙壁前面时，即便代码先画了水杯、后画了墙壁，GPU 怎么保证墙壁不会盖住水杯？
答案是**深度缓冲（Depth Buffer / Z-Buffer）**：一张和屏幕同分辨率的隐形图层，记录每个像素当前“离相机最近的深度值”。

### 经典灾难：远景 Z-Fighting（闪烁穿模）
由于透视投影包含 `1 / z`，深度值并不是均匀分布的——**绝大部分数值精度都挤在相机眼前（`near` 附近）**，远处的精度极度稀疏。
在传统 OpenGL / WebGL 的正向深度（`near → 0.0`，`far → 1.0`）中：
- IEEE-754 浮点数本身在 **`0.0` 附近极其密集**、在 `1.0` 附近极其稀疏；
- 正向深度把“本身就密的 `near`”放到了 `0.0`，把“本身就稀的 `far`”放到了 `1.0`——**富者越富、穷者越穷**！
结果 99% 的深度精度浪费在眼皮底下，500 米外的两面墙在深度缓冲里四舍五入成了同一个浮点数，镜头一动就剧烈闪烁撕裂（**Z-Fighting**）。

### 现代神技：Reverse-Z（`[1, 0]` + `Depth32Float`）

解法极其优雅——**把深度倒过来映射**：让 **`near → 1.0`**、**`far → 0.0`**，每帧清屏为 `0.0`，深度测试改为保留**更大**的值（`GreaterEqual`）：

```text
  传统正向 Z [0 -> 1]（精度失衡）              gpujs Reverse-Z [1 -> 0]（精度完美互补）
  近平面 = 0.0（浮点极密 × 1/z 极密）          近平面 = 1.0（浮点较疏 抵消 1/z 极密）
  远平面 = 1.0（浮点极疏 × 1/z 极疏）          远平面 = 0.0（浮点极密 拯救 1/z 极疏！）
  ==> 远处严重闪烁穿模！                       ==> 从 0.05 到 50,000+ 全程几乎均匀高精度！
```

浮点数在 `0.0` 附近的指数级高密度，刚好与透视投影 `1 / z` 在远处的压缩完美抵消！配合 32 位浮点深度 `Depth32Float`，`gpujs` 默认的 `PerspectiveCamera(50, aspect, 0.05, 50_000)` 拥有 **100 万倍景深比**，大场景数字孪生依然稳如磐石。

::: warning 为什么 WebGL2 没法直接照搬 Reverse-Z？
传统 WebGL2 默认裁剪空间深度是 OpenGL 的 `[-1, 1]`，`0.0` 卡在中间而不是远平面。因此 `gpujs` 在内核设计上始终保持 `mojing-core` 纯净的 WebGPU Reverse-Z `[1, 0]` 管线，仅把 OpenGL `[-1, 1]` 投影矩阵完全隔离在独立兼容层 `packages/gpujs/src/backends/webgl2/math.ts` 中。
:::

## 4. 最小示例与仓库源码落点

```ts
import { Geometry, Mesh, PbrMaterial } from '@gpujs-org/core';

// 直接用类型数组构造自定义三角形，引擎自动打包成 48 字节交错顶点并生成默认法线
const tri = Geometry.fromAttributes({
  position: new Float32Array([
    0, 1, 0,   // 顶点
    -1, 0, 0,  // 左下（逆时针绕序 = 朝向 +Z 正面）
    1, 0, 0,   // 右下
  ]),
  index: new Uint16Array([0, 1, 2]),
});

const mesh = new Mesh(tri, new PbrMaterial({ cullMode: 'none' }));
```

- **对应源码位置**：
  - 48 字节交错几何构造器：`packages/gpujs/src/geometry/index.ts` 与 `crates/mojing-core/src/geometry/mod.rs`
  - Reverse-Z 投影矩阵：`crates/mojing-core/src/math/mod.rs`
  - 隔离的 WebGL2 `[-1, 1]` 投影：`packages/gpujs/src/backends/webgl2/math.ts`

## 本节速查词汇表

| 术语 | 大白话解释 |
| :--- | :--- |
| **交错顶点（Interleaved）** | 把同一顶点的坐标、法线、UV、切线紧挨着存放，让 GPU 一次缓存读取搞定。 |
| **光栅化（Rasterization）** | GPU 硬件把三角形轮廓转成屏幕像素网格并插值属性的过程。 |
| **背面剔除（CullMode）** | 跳过背对相机的三角形，为封闭模型免费省去约一半片元着色开销。 |
| **Z-Fighting** | 两个重合或相距很近的表面因深度精度不足在画面上剧烈闪烁穿模的现象。 |
| **Reverse-Z `[1, 0]`** | 把近平面映射到 `1.0`、远平面映射到 `0.0` 的现代深度系统，彻底解决远景精度灾难。 |

## 学完本课可直接继续阅读
- 下一课：**[光影、物理材质与 HDR 后处理管线](/zh/fundamentals/lighting-pbr-and-hdr)**
- 已解锁的进阶文档：[几何体、材质与纹理](/zh/concepts/geometry-materials-textures) · [坐标系与 Reverse-Z 深度](/zh/concepts/coordinates-reverse-z) · [wgpu 资源模型与 Reverse-Z 简报](/zh/briefings/wgpu-and-reverse-z)
