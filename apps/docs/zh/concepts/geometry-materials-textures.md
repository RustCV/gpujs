# 几何体、材质与纹理

本节介绍 `gpujs` 的统一 48 字节交错顶点格式、6 种内置程序化几何体、`BasicMaterial` 与 `PbrMaterial` 全参数说明，以及 `Texture` 色彩空间与 GPU Mipmap 生成规则。

## 几何体（`Geometry`）

### 统一的 48 字节 `VertexPbr` 交错布局

所有几何体在上传到 GPU 时都统一打包为 12 个 `f32`（48 字节/顶点）的紧凑交错结构，并采用 **32 位无符号三角形索引（`Uint32Array`）**，天然突破 65,535 顶点的 16 位索引上限：

| 顶点属性 | WGSL Location | 分量格式 | 字节偏移 | 字节大小 |
| --- | --- | --- | --- | --- |
| `position` | `@location(0)` | `vec3<f32>` | `0` | `12 B` |
| `normal` | `@location(1)` | `vec3<f32>` | `12` | `12 B` |
| `uv` | `@location(2)` | `vec2<f32>` | `24` | `8 B` |
| `tangent` | `@location(3)` | `vec4<f32>`（`xyz` 切线 + `w` 副切线手性 `±1`） | `32` | `16 B` |

### 6 种内置程序化几何体

```ts
import {
  BoxGeometry,
  CylinderGeometry,
  FullScreenQuadGeometry,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
} from '@gpujs-org/core';

const box = BoxGeometry.create(1, 1, 1);                          // width, height, depth
const sphere = SphereGeometry.create(0.5, 32, 24);                // radius, widthSegments, heightSegments
const plane = PlaneGeometry.create(10, 10, 1, 1);                 // width, height, widthSegs, heightSegs（朝向 +Z）
const cylinder = CylinderGeometry.create(0.5, 0.5, 1, 24, false); // radiusTop, radiusBottom, height, radialSegs, openEnded
const torus = TorusGeometry.create(0.6, 0.2, 16, 32);             // radius, tube, radialSegs, tubularSegs
const quad = FullScreenQuadGeometry.create();                     // NDC [-1, 1]² 全屏四边形
```

::: tip 小技巧：构造圆锥体
将 `CylinderGeometry.create(0, 0.6, 1.5, 32)` 的 `radiusTop` 设为 `0`，即可直接生成圆锥体或棱锥体。
:::

### 自定义几何体：`Geometry.fromAttributes()`

从程序化算法、CAD 网格或外部解析器生成自定义网格时，只需提供 `position`（其余属性均可省略）：

```ts
import { Geometry } from '@gpujs-org/core';

const customGeo = Geometry.fromAttributes({
  position: new Float32Array([
    -1, 0, 0,
     1, 0, 0,
     0, 2, 0,
  ]),
  // 以下属性均为可选：
  // - 省略 normal：自动按面积加权平均计算平滑顶点法线
  // - 省略 uv：自动零填充
  // - 省略 tangent：自动采用 Lengyel 方法 + Gram-Schmidt 正交化合成切线与手性 w
  // - 省略 index：按非索引三角形序列自动生成 0..N-1（需满足顶点数为 3 的倍数）
  uv: new Float32Array([0, 1, 1, 1, 0.5, 0]),
  index: new Uint32Array([0, 1, 2]), // 也接受 Uint16Array，上传时自动升级为 Uint32Array
});
```

当缓冲区长度不匹配（如 `position.length % 3 !== 0`）或索引越界时，`Geometry.fromAttributes()` 会立即在 JS 侧抛出 `GpuJsError('BUFFER_LAYOUT_ERROR')` 或 `GpuJsError('OUT_OF_BOUNDS')`，避免将非法数据传入 GPU。

## 材质系统：`BasicMaterial` vs `PbrMaterial`

`gpujs` 提供三种材质类型：`BasicMaterial`（无光照纯色）、`PbrMaterial`（glTF 2.0 Metallic-Roughness 物理材质）和 `CustomShaderMaterial`（双模式自定义 WGSL，详见 [自定义 WGSL 着色器](/zh/tutorials/custom-wgsl)）。

### `BasicMaterial`（无光照材质）

适用于调试辅助几何体、发光指示器、纯色 UI 元素或轻量扁平风格场景：

```ts
import { BasicMaterial } from '@gpujs-org/core';

const unlit = new BasicMaterial({
  color: [0.2, 0.85, 1.0, 1.0], // 线性 RGB 或 RGBA，默认 [1, 1, 1, 1]
  cullMode: 'back',             // 'back' | 'front' | 'none'，默认 'back'
});
```

### `PbrMaterial`（物理 Metallic-Roughness 材质）

遵循 glTF 2.0 物理渲染标准，采用 Cook-Torrance 微表面 BRDF（GGX + Smith-GGX + Fresnel-Schlick），并与 HDR IBL、多光源和 Reverse-Z 软阴影无缝协同。

**所有标量属性与模式属性均为响应式 Setter**：运行时修改参数（如滑块动态调节 `metallic`、`roughness`、`emissive`）只会触发 80 字节的 `UPDATE_PBR_MATERIAL` 指令，**零管线重建、零掉帧**。

| 属性名 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `baseColor` | `[r, g, b]` \| `[r, g, b, a]` | `[1, 1, 1, 1]` | 线性空间反照率（Albedo）与不透明度乘数 |
| `metallic` | `number` | `0.0` | 金属度 `[0, 1]`（`0` 绝缘体，`1` 纯金属） |
| `roughness` | `number` | `0.5` | 感知粗糙度 `[0, 1]`（`0` 镜面，`1` 哑光） |
| `normalScale` | `number` | `1.0` | 切线空间法线贴图 XY 扰动强度 |
| `occlusionStrength` | `number` | `1.0` | 环境光遮蔽贴图强度 `[0, 1]` |
| `emissive` | `[r, g, b]` | `[0, 0, 0]` | 线性自发光辐射亮度（可大于 `1.0` 以触发物理 HDR Bloom） |
| `alphaMode` | `'opaque' \| 'mask' \| 'blend'` | `'opaque'` | 不透明 / Alpha 裁剪 / 半透明混合 |
| `alphaCutoff` | `number` | `0.5` | `alphaMode === 'mask'` 时的丢弃阈值 |
| `cullMode` | `'back' \| 'front' \| 'none'` | `'back'` | 面剔除模式（`'none'` 即双面渲染） |
| `baseColorMap` | `Texture \| null` | `null` | 反照率贴图（**必须使用 `'srgb'`**） |
| `normalMap` | `Texture \| null` | `null` | 切线空间法线贴图（**必须使用 `'linear'`**） |
| `metallicRoughnessMap` | `Texture \| null` | `null` | 遵循 glTF 约定：`G` 通道粗糙度、`B` 通道金属度（**必须使用 `'linear'`**） |
| `occlusionMap` | `Texture \| null` | `null` | 环境光遮蔽贴图，采样 `R` 通道（**必须使用 `'linear'`**） |
| `emissiveMap` | `Texture \| null` | `null` | 自发光贴图（**必须使用 `'srgb'`**） |

```ts
import { PbrMaterial, Texture } from '@gpujs-org/core';

const albedo = await Texture.fromUrl('/textures/metal_albedo.png', { colorSpace: 'srgb' });
const normal = await Texture.fromUrl('/textures/metal_normal.png', { colorSpace: 'linear' });
const mr = await Texture.fromUrl('/textures/metal_mr.png', { colorSpace: 'linear' });

const mat = new PbrMaterial({
  baseColor: [1, 1, 1, 1],
  metallic: 1.0,
  roughness: 1.0,
  baseColorMap: albedo,
  normalMap: normal,
  metallicRoughnessMap: mr,
  emissive: [0.0, 2.5, 4.0], // 高于 Bloom 阈值时自动产生霓虹泛光
});
```

## 纹理（`Texture`）与色彩空间

### 4 种构造方式

`Texture` 支持四种数据源，所有纹理均在首次被某渲染器引用时懒上传到 GPU：

```ts
import { Texture } from '@gpujs-org/core';

// 1. 异步加载 URL（PNG / JPEG / WebP，后台线程 createImageBitmap 解码并自动释放临时位图）
const texUrl = await Texture.fromUrl('/assets/albedo.webp', {
  colorSpace: 'srgb',
  generateMipmaps: true,
});

// 2. 从已有 ImageBitmap 创建
const texBitmap = Texture.fromImageBitmap(bitmap, { colorSpace: 'srgb' });

// 3. 从 HTMLCanvasElement / OffscreenCanvas 抓取当前像素快照（常用于程序化贴图/文字标牌）
const texCanvas = Texture.fromCanvas(canvas2d, { colorSpace: 'srgb' });

// 4. 从紧凑 RGBA8 Uint8Array 创建（byteLength 必须严格等于 width * height * 4）
const pixels = new Uint8Array(256 * 256 * 4);
const texRaw = Texture.fromTypedArray(256, 256, pixels, {
  colorSpace: 'linear',
  generateMipmaps: false,
});
```

### 色彩空间选择铁律（`srgb` vs `linear`）

选错色彩空间是 PBR 材质发灰、法线鼓包或高光失真的头号元凶，请严格遵循下表：

| 贴图用途 | 正确 `colorSpace` | 底层 WebGPU 纹理格式 | 原因 |
| --- | --- | --- | --- |
| `baseColorMap` / `emissiveMap` | `'srgb'`（默认） | `rgba8unorm-srgb` | 颜色图片经 sRGB 伽马编码存储，GPU 采样时自动硬件线性化 |
| `normalMap` / `metallicRoughnessMap` / `occlusionMap` | `'linear'` | `rgba8unorm` | 存储的是向量或物理标量数据，绝不可施加伽马解码 |

### 自动 GPU Mipmap 生成

当 `generateMipmaps: true`（默认）时，引擎在上传 2D 纹理时会自动在 GPU 侧生成完整 Mipmap 金字塔（通过全屏 Blit Pass 完成硬件 sRGB 感知的双线性降采样，天然兼容非 2 的幂次尺寸与各浏览器 WebGPU 校验规则），有效消除远处纹理摩尔纹并提升纹理缓存命中率。
