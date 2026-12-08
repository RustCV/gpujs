# 光照、HDR IBL 与透明画布

真实感 3D 画面由 **直接光照（Analytic Lights）** 与 **基于图像的间接光照（HDR IBL）** 共同塑造。本节介绍 `gpujs` 的多光源体系、GPU Compute IBL 管线、背景模式以及透明渲染排序规则。

## 分析光源体系

`gpujs` 在单次前向渲染通道（Forward Pass）中原生支持多光源照明，光源数据通过 16 字节对齐的只读 Storage Buffer 传入着色器（最多支持 **4 盏方向光 + 64 盏点光源 / 聚光灯**）。

所有光源都通过 `scene.add(light)` 注册、`scene.remove(light)` 移除，并可通过 `light.enabled = false` 临时开关；所有参数（`color`、`intensity`、`position`、`direction` 等）均支持运行时响应式修改。

### 1. 方向光（`DirectionalLight`）

模拟太阳光等无限远平行光源，支持 Reverse-Z PCF 软阴影（阴影调参详见 [Render Graph、阴影与后处理](/zh/concepts/render-graph-shadows-post)）：

```ts
import { DirectionalLight } from '@gpujs-org/core';

const sun = new DirectionalLight({
  color: [1.0, 0.96, 0.9],      // 线性 RGB，默认 [1, 1, 1]
  intensity: 3.0,               // 默认 2.0
  direction: [0.6, 0.8, 0.5],   // 指向光源的方向向量（会自动归一化）
  castShadow: true,             // 默认 false
  shadowMapSize: 2048,          // 512 | 1024 | 2048 | 4096，默认 2048
  shadowBounds: {
    left: -15,
    right: 15,
    bottom: -15,
    top: 15,
    near: 0.1,
    far: 60,
  },
  depthBias: 0.0005,
  normalBias: 1.5,
});
scene.add(sun);
```

::: info 方向向量约定
`DirectionalLight.direction` 表示**从物体指向光源**的方向向量（例如 `[0, 1, 0]` 表示正午垂直向下的阳光）。而 `SpotLight.direction` 表示**聚光灯灯头照射出去**的方向向量（例如 `[0, -1, 0]` 表示垂直向下照射）。
:::

### 2. 点光源（`PointLight`）

向四周均匀辐射的局部光源，带物理平方反比平滑截断衰减：

```ts
import { PointLight } from '@gpujs-org/core';

const lamp = new PointLight({
  color: [1.0, 0.65, 0.3],
  intensity: 12.0,          // 默认 10.0
  position: [2.0, 3.0, 1.5], // 默认 [0, 3, 0]
  range: 15.0,              // 最大衰减半径（世界单位），默认 20.0
});
scene.add(lamp);
```

### 3. 聚光灯（`SpotLight`）

具有内外锥角平滑过渡与距离衰减的定向锥形光源：

```ts
import { SpotLight } from '@gpujs-org/core';

const spot = new SpotLight({
  color: [0.4, 0.8, 1.0],
  intensity: 20.0,            // 默认 15.0
  position: [0, 6, 4],        // 默认 [0, 5, 5]
  direction: [0, -0.8, -0.6], // 照射方向，默认 [0, -0.7, -0.7]
  range: 25.0,                // 默认 25.0
  innerConeAngleRad: 0.25,    // 全亮内锥半角（弧度），默认 0.3
  outerConeAngleRad: 0.55,    // 衰减至 0 的外锥半角（弧度），默认 0.55
});
scene.add(spot);
```

## HDR 基于图像的照明（IBL）

对于高金属度材质（如汽车车漆、拉丝铝、镀铬件），仅靠几盏点光源和方向光会让表面呈现死黑。加载一张 Radiance `.hdr` 全景环境图即可瞬间获得逼真的全局环境反射与漫反射补光：

```ts
// 支持 URL 字符串、ArrayBuffer 或 Uint8Array
await scene.setEnvironmentHDR('/envs/studio_small.hdr');

// 动态调节环境光强与水平旋转角度（零重新预计算，实时生效）
scene.environmentIntensity = 1.2;
scene.environmentRotation = Math.PI * 0.35;
```

调用 `scene.setEnvironmentHDR()` 时，引擎在底层会自动完成 4 步 GPU Compute Split-Sum 预计算：

1. 将等距圆柱全景 `.hdr` 在 Rust 侧解码并转换为 WebGPU 全平台兼容的 `Rgba16Float`；
2. Compute Shader 投影为 6 面环境立方体贴图（Cubemap）；
3. Compute Shader 卷积生成 `32×32×6` 漫反射辐照度图（Irradiance Cubemap）；
4. Compute Shader 通过 Hammersley 序列 + GGX 重要性采样预滤波生成 5 级粗糙度 Mipmap（Prefiltered Specular Cubemap），配合初始化时一次性预计算的 `256×256` BRDF LUT 在运行期实现单次查找物理环境反射。

## `scene.background`：纯色、HDR 天空盒与透明画布

`scene.background` 支持三种模式，可随时在运行时自由切换：

```ts
// 1. 线性空间纯色背景（RGB 或 RGBA）
scene.background = [0.05, 0.06, 0.1, 1.0];

// 2. HDR 环境天空盒（复用已加载的 Prefiltered Cubemap）
scene.background = {
  type: 'skybox',
  blur: 0.25,       // [0, 1] 采样更高 Mip 级别产生景深虚化效果，默认 0.25
  intensity: 1.0,   // 天空盒背景亮度乘数，默认 1.0
};

// 3. 透明画布（清屏为 RGBA (0, 0, 0, 0)，无缝叠加在 HTML/CSS 网页内容之上）
scene.background = 'transparent';
```

::: tip 透明画布与 Bloom 无黑边合成
在 `scene.background = 'transparent'` 模式下，Render Graph 会保留 HDR 颜色缓冲的 Alpha 通道，并在最终色调映射合成阶段按 `clamp(hdr.a + luma(bloom), 0, 1)` 计算输出透明度。空白背景保持 `alpha = 0` 完全透明，而高光物体的 Bloom 辉光依然可以自然地溢散到下层 HTML DOM 上且不产生脏黑边缘。
:::

## 渲染顺序与透明混合（Alpha Blending）

为了兼顾硬件 Early-Z 性能与多层半透明物体的正确叠加，引擎在 `MainHdrPass` 内部自动按以下严格顺序对场景绘制列表分组排序：

1. **不透明与 Alpha 裁剪队列（`alphaMode: 'opaque' | 'mask'`）**：开启深度写入与 `GreaterEqual` 深度测试，按 `(Pipeline, Material, 相机深度由近到远)` 排序，最大化批处理效率并由硬件 Early-Z 消除被遮挡像素的片元着色开销。
2. **天空盒（Skybox）**：在不透明物体之后绘制，使用无缓冲全屏三角形强行输出 Reverse-Z 最远深度 `z = 0.0`，深度测试为 `GreaterEqual` 且关闭深度写入——**所有被不透明物体挡住的像素均被硬件直接跳过，零 Overdraw**。
3. **半透明混合队列（`alphaMode: 'blend'`）**：关闭深度写入、保留深度测试，每帧自动按物体到相机的视图空间深度**严格从远到近（Back-to-Front）排序**，确保多层玻璃、液面、全息罩从任意视角观察都能获得正确的 Alpha 混合结果。

```ts
const glassMat = new PbrMaterial({
  baseColor: [0.7, 0.9, 1.0, 0.32],
  metallic: 0.0,
  roughness: 0.08,
  alphaMode: 'blend',
  cullMode: 'none', // 玻璃器皿通常需要双面可见
});
```
