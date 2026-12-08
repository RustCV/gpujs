# Cook-Torrance PBR、Compute HDR IBL 与 WebGPU 纹理格式实战

> **主题模块**：Cook-Torrance PBR、glTF 2.0 原生加载与 Compute HDR IBL
> **核心代码**：`crates/mojing-core/src/shaders/common/brdf.wgsl`、`pbr.wgsl`、`renderer/ibl.rs`、`resource/texture.rs`

## 1. Cook-Torrance 微表面 PBR 的三个本质项（读懂 `brdf.wgsl`）

物理渲染（Metallic-Roughness 工作流）把表面反射拆成 **漫反射（Diffuse）+ 镜面反射（Specular）**，并严格遵守能量守恒（`kD = (1 - F) * (1 - metallic)`——纯金属几乎没有漫反射）：
- **`D`（GGX 法线分布函数）**：决定高光光斑有多集中；`roughness` 越小越接近镜面针尖高光。
- **`G`（Smith-GGX 几何遮蔽项）**：模拟微观凹凸之间的自遮挡与自阴影，防止掠射角能量爆炸。
- **`F`（Fresnel-Schlick 菲涅尔项）**：掠射角下任何材质反射率都会趋近 100%；绝缘体基础反射率 `F0 = 0.04`，金属 `F0 = baseColor`。

## 2. 为什么 IBL 要用 4 个 Compute Shader（Split-Sum 近似）？

在实时渲染里，无法对每个像素在片元着色器里对环境球面做上千次蒙特卡洛积分。现代引擎（Unreal / Bevy / `gpujs`）统一用 **Split-Sum 近似**，把昂贵的球面积分在加载 `.hdr` 时用 **Compute Shader 一次性预计算**：
1. **`ibl_equirect_to_cube.wgsl`**：把 2D 等距圆柱全景 `.hdr` 映射到 6 面 `Cubemap`（`256×256×6`）。
2. **`ibl_irradiance.wgsl`**：对每个法线方向的半球做余弦加权卷积 -> `32×32×6` 漫反射辐照度图（运行期 1 次 `textureSample` 搞定环境漫反射）。
3. **`ibl_prefilter.wgsl`**：用 **Hammersley 低差异序列 + GGX 重要性采样** 预滤波 5 级 Mipmap（Mip 0 = `roughness 0.0` 镜面，Mip 4 = `roughness 1.0` 全模糊）。
4. **`ibl_brdf_lut.wgsl`**：与具体环境贴图无关的 2D 积分查找表（`256×256`），设备初始化时算 1 次永久复用。

## 3. WebGPU 核心规范里两个最容易踩爆的纹理格式陷阱

### 陷阱 A：`Rgba32Float` 与 `Rg16Float` 的能力限制
- `Rgba32Float` 在 WebGPU 核心规范里**默认不可线性滤波（non-filterable）**，除非设备支持扩展 `float32-filterable`。
- `Rg16Float` 在 WebGPU 核心规范里**默认不支持 `STORAGE_BINDING`**，不能在 Compute Shader 里用 `textureStore` 直接写入。
- **`gpujs` 解法**（见 `renderer/hdr.rs` & `renderer/ibl.rs`）：解码 `.hdr` 时直接将线性 `f32` 转成 IEEE 754 `f16`（钳位 `65504.0` 防 NaN/Inf），全部 IBL 纹理统一使用 **`Rgba16Float`**——它在 WebGPU 核心规范里**同时支持线性滤波与 Compute `STORAGE_BINDING`**，跨 Chrome / Safari / Metal 零校验报错！

### 陷阱 B：`Rgba8UnormSrgb` 不能与 `STORAGE_BINDING` 混用生成 Mipmap
- Chrome Dawn 严格校验：`STORAGE_BINDING` 纹理派生的默认视图不能转换为 `Rgba8UnormSrgb`。
- **`gpujs` 生产级最优解法**（见 `resource/texture.rs` & `shaders/mipmap_blit.wgsl`）：对 2D 纹理使用 `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_DST` + 全屏三角形 Mipmap Blit Pass：硬件自动完成 sRGB->线性解码、NPOT 双线性降采样与线性->sRGB 编码，零 `STORAGE_BINDING` 冲突，跨浏览器与桌面端 100% 兼容！

### 陷阱 C：Chrome Tint WGSL 严格一致性分析（Uniformity Analysis）
- 原生 `naga`（Metal/Vulkan）对非统一分支内的导数/隐式采样相对宽松，但 Chrome 的 **Tint WGSL 编译器** 严格遵循 WebGPU 规范：凡依赖片元插值（如 `if (length(in.tangent) > 1e-4)`）或位于 `discard` 之后的控制流均被视为**非统一控制流**，禁止调用 `dpdx`/`dpdy` 或隐式 `textureSample`。
- **`gpujs` 铁律**（见 `pbr.wgsl`）：在 `fs_main` 最顶部统一控制流内一次性完成所有 2D `textureSample` 与 `dpdx`/`dpdy` 计算；IBL 立方体贴图与 BRDF LUT 统一使用显式 `textureSampleLevel(..., lod)`。

## 4. Reverse-Z 天空盒与透明渲染顺序

- **天空盒零 Overdraw 技巧**（见 `skybox.wgsl`）：不画立方体，只用 3 个无缓冲顶点画全屏三角形，强制输出深度 `z = 0.0`（Reverse-Z 最远面），深度测试 `GreaterEqual` 且 `depth_write = false`。**它在不透明物体之后绘制，GPU 硬件 Early-Z 会直接跳过所有被物体遮挡的像素！**
- **正确渲染顺序**：
  1. `Opaque / AlphaMask`：按 `(Pipeline, Material, view_z 降序近->远)` 排序（最小化状态切换与 Overdraw）。
  2. `Skybox`：填满剩余 `z = 0.0` 背景像素。
  3. `AlphaBlend`：按 `view_z` 严格 **升序（远->近）** 排序，关深度写入、开深度测试，确保从 360° 任意角度观察多层半透明玻璃都混合正确。

## 5. 延伸阅读

继续阅读 [GPU-Driven 剔除与间接绘制](/zh/briefings/gpu-driven-culling-indirect)，了解如何通过单次 `draw_indexed_indirect` 绘制 10 万+ 动态实例。
