# 03 · 光影、物理材质（PBR）与 HDR 后处理管线

> **本课收获：** 读完后你将彻底理解为什么 `baseColorMap` 要设 `'srgb'` 而 `normalMap` 必须设 `'linear'`、为什么 PBR 仅凭 `metallic` 和 `roughness` 就能逼真还原金属/塑料/陶瓷、`.hdr` 与 Compute IBL 到底在算什么、阴影为何会闪烁锯齿，以及为什么 `gpujs` 要构建 **5-Pass HDR Render Graph**。

## 一句话生活类比：用专业电影摄影机拍真实影棚

在真实世界里，正午太阳的亮度可能是阴影角落的 **10,000 倍**，但你的显示器只能显示 `0.0`（纯黑）到 `1.0`（纯白）。
现代 3D 渲染管线的本质，就是模拟一台电影摄影机：
1. 所有光照物理运算全部在**无上限的线性 HDR 能量空间**（`0.0 ~ 100.0+`，存在 16 位浮点纹理 `Rgba16Float`）中进行；
2. 只让真正超过高亮阈值的区域（`> 1.0`）产生柔和的镜头泛光（**Bloom**）；
3. 最后通过电影胶片曲线（**色调映射 Tone Mapping**：ACES / AgX）与 **sRGB Gamma** 优雅压缩到显示器上！

---

## 1. 色彩空间：sRGB 与线性空间（避开“双倍 Gamma”大坑）

人眼对暗部层次极其敏感、对亮部相对迟钝。所以 PNG/JPEG 图片和 CSS 颜色都做了 **Gamma 编码（`sRGB`）**，近似为 `存储值 = 线性亮度^(1/2.2)`。

但光照物理是**严格线性**的（1 盏灯 + 1 盏灯 = 2 倍亮度）：
- **颜色类贴图**（`baseColorMap`、`emissiveMap`）：美术软件按 sRGB 导出 → 必须用 `colorSpace: 'srgb'` 加载，GPU 采样时自动解码回线性值。
- **数据类贴图**（`normalMap`、`metallicRoughnessMap`、`occlusionMap`）：里面存的是法线角度和粗糙度数值，不是肉眼颜色 → **必须**用 `colorSpace: 'linear'` 加载，绝不能做 Gamma 解码！
- **零双倍 Gamma 保护**：现代 WebGPU 交换链使用 `sRGB` 格式，输出时硬件会自动执行线性→sRGB 编码；如果着色器里又手写一次 `pow(color, 1/2.2)`，画面就会惨白发灰。`gpujs` 会自动探测交换链格式并防止双倍 Gamma。

---

## 2. 物理渲染：Cook-Torrance GGX PBR

早期 3D 引擎靠经验参数调“高光强度”，换个光照场景就塑料感十足。**PBR（Physically-Based Rendering）**遵循物理**能量守恒**（物体反射的光不可能超过照到它身上的光），采用 glTF 2.0 标准的**金属度-粗糙度（Metallic-Roughness）**工作流：

- **`baseColor`**：线性反照率（非金属的漫反射颜色，或金属的镜面反射染色）。
- **`metallic`（`0.0` → `1.0`）**：区分**绝缘体**（塑料、木头、石材、车漆：`0.0`）与**金属**（黄金、铬、铜：`1.0`）。金属几乎没有漫反射，高光会带上金属自身颜色。
- **`roughness`（`0.04` → `1.0`）**：微观表面粗糙度。`0.05` 像镜子般锐利；`0.9` 像粉笔般柔和漫散。

底层每个像素都在计算 **Cook-Torrance 微表面模型（BRDF）**：
- **`D`（GGX 法线分布）**：有多少微观小镜面刚好朝向眼睛反射光线；
- **`F`（菲涅尔效应 Fresnel）**：几乎所有物体在极斜的掠射角下都会像镜子一样反光（试试斜着贴近桌面看木桌！）；
- **`G`（几何遮蔽 Smith）**：微观凹凸彼此遮挡，防止粗糙表面边缘异常发亮。

---

## 3. HDR 环境光照（IBL）与 GPU Compute 预计算

如果场景里只有一盏方向光，金属球除了那一个高光点以外全都是死黑——因为现实中金属反射的是**四周整个房间和天空**。

调用 `await scene.setEnvironmentHDR('/studio.hdr')` 后，`gpujs` 在 Rust 端解码高动态范围全景图，并在初始化时跑一遍 **GPU Compute Shader** 预计算 **Split-Sum IBL**：
1. **漫反射 Irradiance 立方体贴图**：对整个环境做大范围模糊积分，提供柔和的环境漫反射光；
2. **镜面预滤波 Mip 链（Prefiltered Specular）**：第 0 级 Mip 清晰如镜（对应 `roughness = 0`），越高级越模糊（对应 `roughness → 1`）；
3. **BRDF LUT 二维查找表**：把复杂的菲涅尔与粗糙度积分提前烘成一张 2D 小图，运行时每像素仅需 1 次采样！

最终效果：每像素仅 3 次纹理采样，即可在 **60 FPS** 下获得电影级金属环境反射。

---

## 4. 阴影、抗锯齿、Bloom 与色调映射（5-Pass HDR Render Graph）

为了避免各个特效互相污染状态，`gpujs` 把每一帧组织为清晰的 **声明式 5-Pass HDR Render Graph**：

```text
  [Pass 1: ShadowMapPass]
   从太阳视角把场景画到 Reverse-Z Depth32Float 阴影深度图
   （纹素吸附防止镜头移动时阴影抖动；旋转 Poisson PCF 软化锯齿边缘）
               │
               ▼
  [Pass 2: ComputeCullingPass]
   GPU Compute 对 10 万+ 实例执行 6 平面视锥剔除，输出单次间接绘制缓冲
               │
               ▼
  [Pass 3: MainHdrPass]  ──► Rgba16Float（HDR + 动态 4×/1× MSAA）+ Depth32Float
   绘制 HDR 天空盒 -> 不透明 PBR / 自定义 WGSL -> 间接实例池 -> 深度排序透明物体
               │
               ▼
  [Pass 4: BloomPass]    ──► 6 级 Mipmap 降采样（13-tap Karis Average 防闪烁）
   提取超过 threshold 的 HDR 强光区，再通过 9-tap Tent 升采样金字塔重建自然光晕
               │
               ▼
  [Pass 5: ToneMapCompositePass] ──► 显示器交换链
   乘以 exposure 曝光、叠加 Bloom、套用 ACES Filmic / AgX / Linear 曲线 -> 屏幕输出！
```

### 为什么需要这些“听起来很高级”的细节？
- **方向光阴影纹素吸附（Texel Snapping）**：相机平移时如果阴影正交投影矩阵连续移动亚像素，地面阴影边缘就会像爬虫一样闪烁。把投影中心对齐到阴影贴图的整数纹素网格，阴影就纹丝不动。
- **Karis Average 防闪烁 Bloom**：如果细边上出现一个亮度 `50.0` 的微小高光噪点（Firefly），普通降采样会让整片光晕剧烈闪烁。按亮度倒数加权的 Karis 滤波能彻底消除闪烁。
- **ACES Filmic vs AgX**：直接把超过 `1.0` 的 HDR 亮度粗暴截断成 `1.0` 会产生难看的死白色块。**ACES** 提供电影感对比度，**AgX**（现代 Blender 默认）能在极亮红蓝高光下平滑去饱和而绝不偏色。

---

## 5. 最小示例与仓库源码落点

```ts
import { DirectionalLight, PbrMaterial, Scene, Texture, WebGPURenderer } from '@gpujs-org/core';

const renderer = await WebGPURenderer.create(canvas, {
  msaa: 4,
  toneMapping: 'agx', // 'aces' | 'agx' | 'none'
  exposure: 1.0,
  bloom: { enabled: true, threshold: 1.0, knee: 0.5, intensity: 0.35 },
});

const scene = new Scene();
await scene.setEnvironmentHDR('/studio.hdr');
scene.background = { type: 'skybox', blur: 0.25, intensity: 0.9 };

const albedo = await Texture.fromUrl('/albedo.png', { colorSpace: 'srgb' });
const normal = await Texture.fromUrl('/normal.png', { colorSpace: 'linear' });
const mat = new PbrMaterial({ baseColorMap: albedo, normalMap: normal, metallic: 0.8, roughness: 0.25 });

scene.add(new DirectionalLight({ direction: [4, 7, 5], intensity: 3.0, castShadow: true, shadowMapSize: 2048 }));
```

- **对应源码位置**：
  - PBR 与 Compute IBL WGSL 着色器：`crates/gpujs-core/src/shader/pbr.wgsl`、`ibl.wgsl`
  - 5-Pass Render Graph、阴影与后处理：`crates/gpujs-core/src/renderer/{graph,shadow,postprocess}.rs`

---

## 本节速查词汇表

| 术语 | 大白话解释 |
| :--- | :--- |
| **sRGB vs Linear** | 显示器存储编码空间（`srgb`）vs 光照物理计算空间（`linear`）。 |
| **PBR（Cook-Torrance）** | 基于能量守恒与微表面物理的材质模型，核心参数为 `baseColor`、`metallic`、`roughness`。 |
| **HDR 与 IBL** | 亮度不封顶的高动态范围渲染，以及从 `360°` `.hdr` 全景图预计算出的真实环境反射光。 |
| **PCF 软阴影** | 在阴影深度图周围多点采样取平均，把锯齿硬阴影柔化为自然软影。 |
| **Render Graph** | 显式声明各个渲染 Pass 的依赖顺序与中间纹理，避免状态互相污染。 |
| **色调映射（Tone Mapping）** | 将无上限 HDR 亮度优雅压进 `[0, 1]` 显示器范围的电影曲线（ACES / AgX）。 |

## 学完本课可直接继续阅读
- 下一课：**[04 · 现代 GPU 与 GPU-Driven 革命：WebGPU、WGSL 与间接绘制](/zh/fundamentals/04-webgpu-wgsl-and-gpu-driven)**
- 已解锁的进阶文档：[光照、HDR IBL 与透明画布](/zh/concepts/lighting-ibl-transparency) · [Render Graph、阴影与后处理](/zh/concepts/render-graph-shadows-post) · [加载 glTF 2.0 与 HDR 环境](/zh/tutorials/gltf-and-hdr) · [技术简报 02](/zh/briefings/02-wgsl-pbr-and-ibl-compute) · [技术简报 04](/zh/briefings/04-render-graph-shadows-bloom)
