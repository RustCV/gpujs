# Render Graph、阴影与后处理

`gpujs` 内置一套声明式 **5-Pass HDR Render Graph**，将阴影贴图、GPU 视锥剔除、浮点 HDR 主场景渲染（含动态 4×/1× MSAA）、物理 Mipmap Bloom 与影视级色调映射统一编排在单个渲染管线中，开发者无需手动拼装第三方后处理插件。

## 声明式 5-Pass HDR Render Graph

每一帧的渲染按明确的依赖拓扑自动执行，未启用的可选通道（如无阴影方向光时的 `ShadowMapPass`、关闭 Bloom 时的 `BloomPass`）会自动短路跳过，实现零冗余 GPU 开销：

```text
1. ShadowMapPass (按需执行)
   └─ 方向光 Reverse-Z Depth32Float 阴影贴图（同步支持 InstancedPool 与 PBR-Hook 顶点位移）
        │
        ▼
2. ComputeCullingPass (按需执行)
   └─ 10 万级 InstancedPool 6 平面视锥剔除 + 原子压缩 + Indirect Draw 参数生成
        │
        ▼
3. MainHdrPass (Rgba16Float 浮点 HDR + Depth32Float Reverse-Z + 4×/1× MSAA)
   └─ 不透明/裁剪队列（近→远） → Skybox（零 Overdraw） → 半透明队列（远→近） → 硬件 MSAA Resolve
        │
        ▼
4. BloomPass (按需执行)
   └─ 6 级 13-tap Karis Average 降采样（防萤火虫闪烁）+ 9-tap Tent 硬件加法升采样
        │
        ▼
5. ToneMapCompositePass
   └─ 线性曝光 × Bloom 叠加 → ACES / AgX / None 色调映射 → 智能 sRGB 防双重 Gamma 输出
```

所有离屏瞬态纹理（HDR MSAA、HDR Resolve、Depth32Float、Bloom Mip 链）均由 Render Graph 统一托管。无论是窗口拖曳缩放，还是运行时动态切换 `msaa`、`bloom`、`toneMapping`，瞬态资源都会原子化重建并安全销毁旧附件，绝不产生 WebGPU 尺寸不匹配校验错误或显存泄漏。

## Reverse-Z PCF 软阴影与参数调优

当场景中存在启用了 `castShadow: true` 的 `DirectionalLight` 时，`ShadowMapPass` 会自动激活，采用硬件比较采样器执行百分比渐近滤波（PCF）软阴影，并内置 **Texel Snapping（纹素吸附）** 防止相机或光源移动时阴影边缘锯齿爬行。

```ts
import { DirectionalLight } from '@gpujs-org/core';

const sun = new DirectionalLight({
  direction: [6, 10, 5],
  intensity: 3.0,
  castShadow: true,
  shadowMapSize: 2048, // 支持 512 | 1024 | 2048 | 4096
  shadowBounds: {
    left: -12,
    right: 12,
    bottom: -12,
    top: 12,
    near: 0.5,
    far: 45,
  },
  depthBias: 0.0005, // Reverse-Z 常量深度偏置
  normalBias: 1.5,   // 沿几何法线外推的阴影纹素偏置
});
```

### 阴影常见瑕疵调参指南

| 视觉现象 | 原因 | 推荐调整方向 |
| --- | --- | --- |
| **表面出现波浪状自阴影条纹（Shadow Acne）** | 深度精度或斜坡采样落回自身表面 | 适当增大 `normalBias`（如 `1.5 → 2.5`）或微调 `depthBias`（如 `0.0005 → 0.001`） |
| **物体阴影脱离底座悬空（Peter-Panning）** | 偏置过大或物体过薄 | 减小 `depthBias` 与 `normalBias`；尽量收紧 `shadowBounds` 提高单位纹素精度 |
| **阴影边缘呈明显锯齿状** | 阴影正交包围盒过大导致单纹素覆盖面积太大 | 将 `shadowBounds` 紧贴核心受影区域，或将 `shadowMapSize` 提升至 `2048` / `4096` |
| **场景远处或高处物体突然没有阴影** | 超出正交投影的 `left/right/bottom/top/near/far` | 按实际场景包围范围放宽 `shadowBounds`，并确认 `mesh.castShadow = true` |

你也可以按需在运行时修改这些属性（`sun.shadowMapSize = 4096`、`sun.shadowBounds = { left: -20, right: 20 }`），下一帧即刻生效。

## 动态 MSAA 抗锯齿：`setMsaa(4 | 1)`

`MainHdrPass` 默认启用 **4× MSAA**（并在硬件上直接 Resolve 到单采样 `Rgba16Float`，对 MSAA 附件使用 `StoreOp::Discard` 以在 Apple Silicon 等 TBDR GPU 上节省海量片外带宽）。

在移动端或追求极限帧率时，可在创建时或运行时随时无感切换 `4×` 与 `1×`（关闭）：

```ts
// 初始化配置
const renderer = await WebGPURenderer.create(canvas, { msaa: 4 });

// 运行时一键切换，无需重新加载场景或重建材质
renderer.setMsaa(1); // 关闭 MSAA
renderer.setMsaa(4); // 重新开启 4× MSAA
```

## 6 级 Karis 物理 Mipmap Bloom：`setBloom()`

`gpujs` 实现了基于物理的 6 级双向 Mipmap Bloom：

- **降采样阶段**：13-tap 采样核 + 软膝盖阈值（`threshold` & `knee`），并在 Mip 0 应用 **Karis Average** 亮度加权，彻底消除高金属度表面亚像素高光产生的"萤火虫闪烁（Fireflies）"。
- **升采样阶段**：9-tap Tent 滤波配合硬件加法混合，获得平滑宽广、无块状带纹的自然光晕。

```ts
renderer.setBloom({
  enabled: true,    // 默认 true
  threshold: 1.0,   // HDR 线性亮度提取阈值，默认 1.0
  knee: 0.5,        // 阈值附近的二次软过渡宽度，默认 0.5
  intensity: 0.35,  // 最终叠加到主画面的泛光强度，默认 0.35
  radius: 1.0,      // 9-tap Tent 滤波半径（有效范围 0..4），默认 1.0
});
```

::: tip 让指定物体"发光"的正确姿势
得益于全链路 `Rgba16Float` HDR 缓冲，只需把 `PbrMaterial.emissive` 设为高于 `threshold` 的线性值（例如 `[0.2, 2.8, 5.0]`），即可让指定部件精准触发 Bloom，而普通的白色漫反射墙面（亮度 `<= 1.0`）则保持纯净不泛白。
:::

## 色调映射与曝光：`setToneMapping()` & `setExposure()`

HDR 场景亮度范围是 `[0, +∞)`，需要通过曝光调节与色调映射曲线压缩到显示器 `[0, 1]` 动态范围内：

```ts
// 曝光乘数（在线性 HDR 空间施加于色调映射之前，默认 1.0）
renderer.setExposure(1.15);

// 切换色调映射算子：'aces'（默认） | 'agx' | 'none'
renderer.setToneMapping('agx');

// 读取当前完整的后处理配置快照（只读拷贝）
const cfg = renderer.getRenderConfig();
console.log(cfg.msaa, cfg.toneMapping, cfg.exposure, cfg.bloom);
```

三种模式对比：

- **`'aces'`**（默认）：经典电影感高对比度曲线，暗部扎实、高光柔和收尾，适合大多数通用 3D 展示。
- **`'agx'`**：现代色彩科学映射方案，通过 Inset/Outset 色度矩阵让超高亮度纯色（如强红激光、蓝紫霓虹）自然向白色去饱和，有效避免传统 ACES 下强红偏黄、强蓝偏青的色相偏移。
- **`'none'`**：直接线性输出（仅执行必要的 sRGB 编码保护），适合科学可视化、色彩校准或精确数据渲染。

底层着色器还会自动检测浏览器 Swapchain 表面格式：对于硬件 sRGB 表面直接输出线性结果，对于非 sRGB 表面自动启用精确 IEC 61966-2-1 分段编码，彻底杜绝"双重 Gamma 过亮"或"缺少 Gamma 发暗"问题。
