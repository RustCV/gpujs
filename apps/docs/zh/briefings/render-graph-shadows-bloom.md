# 声明式 Render Graph、Reverse-Z PCF 软阴影与物理 HDR 后处理

> **主题模块**：声明式 5-Pass HDR Render Graph、Reverse-Z PCF 软阴影与物理后处理
> **面向读者**：希望深入理解现代 WebGPU 多通道渲染图、软阴影与 HDR 后处理的系统与图形开发者。

## 1. 为什么现代引擎必须引入 Render Graph 与离屏 HDR 帧缓冲？

早期版本的渲染器把场景直接渲染到 sRGB Swapchain（8-bit/通道，数值被截断在 `[0, 1]`），并在 `pbr.wgsl` 内部直接做 `aces_filmic` 色调映射。这个方案在引入 **Bloom（泛光）**、**MSAA 抗锯齿** 与 **阴影** 后会遇到三重瓶颈：

1. **8-bit 截断摧毁物理高光**：金属镜面反射与自发光面罩的真实亮度经常在 `3.0 ~ 20.0` 之间；在 LDR 阶段提取 Bloom 无法区分"白色纸张 (1.0)"和"太阳反射 (15.0)"。
2. **MSAA 与后处理解耦**：Swapchain 本身不支持直接开 4x MSAA Resolve + 后处理采样，必须先渲染到离屏 `Rgba16Float` MSAA 纹理，再通过硬件 `resolve_target` 输出到单采样 `Rgba16Float`（且在 Apple Silicon TBDR 架构上将 MSAA 颜色附件的 `StoreOp` 设为 `Discard`，避免把 4 倍体积的 MSAA 样本写回 DRAM！）。
3. **Pass 编排与瞬态纹理生命周期**：窗口拖曳缩放或动态切换 `msaa: 4 <-> 1` / `bloom: true <-> false` 时，所有中间纹理（`hdr_msaa`、`hdr_resolved`、`depth`、`bloom_mips[0..N]`）必须作为一个原子集合统一重建，否则极易产生尺寸/采样数不匹配的 WebGPU 校验错误或显存泄漏。

在 [graph.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/graph.rs) 中，每帧的 5 个 Pass 以声明式 `RenderPassNode` 注册并按依赖顺序执行：

```text
ShadowMapPass (conditional) ──► ComputeCullingPass ──► MainHdrPass (Rgba16Float + MSAA 4x/1x)
                                                               │
                                                               ▼
                                             BloomPass (conditional, 13-tap Karis + 9-tap Tent)
                                                               │
                                                               ▼
                                        ToneMapCompositePass (ACES / AgX / None + sRGB Safety)
```

## 2. Reverse-Z 方向光 PCF 软阴影的关键工程细节

在 [shadow.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/shadow.rs) 与 [common/shadow.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/common/shadow.wgsl) 中，阴影贴图与主场景完全统一采用 **Reverse-Z**（`Depth32Float`，清屏 `0.0`，深度测试 `GreaterEqual`）：

1. **Texel Snapping（像素对齐防闪烁）**：
   移动光源焦点时，如果正交投影原点发生亚像素平移，阴影边缘会产生锯齿"爬行"。我们将世界原点在光空间 NDC 坐标按 `0.5 * map_size` 吸附到整数纹素中心，彻底锁定阴影网格。
2. **Reverse-Z 偏置符号与双偏置防 Acne / Peter-Panning**：
   - 在 Reverse-Z 下，离光源**更近**的物体深度值**更大**（近平面 = `1.0`，远平面 = `0.0`）。
   - 因此采样前先沿几何法线外推 `world_pos + geom_n * (normal_bias * texel_world_size)` 解决斜坡自阴影条纹（Shadow Acne），比较时使用 `depth_ref = ndc.z + depth_bias` 配合 `CompareFunction::GreaterEqual` 硬件比较采样器！
3. **Chrome Dawn / Tint 一致性控制流陷阱**：
   - WGSL 规范要求 `textureSampleCompare`（隐式 mip 梯度）只能在一致控制流中调用；一旦位于 `discard` 之后或 `receiveShadow` 条件分支内，Chrome Tint 会直接拒收 Shader！
   - 阴影贴图本身只有 1 级 mip，使用 **`textureSampleCompareLevel(shadow_map, shadow_sampler, uv, depth_ref)`** 既享受 100% 硬件加速 PCF，又可在任意分支内合法调用。
4. **GPU-Driven `InstancedPool` 无竞争双缓冲阴影剔除**：
   - 注意 `queue.write_buffer` 会在整个 `CommandEncoder` 执行**之前**生效！因此每个 `InstancedPoolRecord` 额外分配仅 `164` 字节的独立 `shadow_cull_params_buf` + `shadow_indirect_args_buf`，在 `ShadowMapPass` 前用光源正交视锥剔除并写入 `shadow_indirect_args_buf`，随后 `ComputeCullingPass` 再用主相机视锥写入主 `indirect_args_buf`，零写竞争且主相机背后投射进来的阴影永远不会消失！

## 3. 物理级 Mipmap Bloom（Karis Average 防萤火虫闪烁）

参考 Call of Duty: Advanced Warfare（Jorge Jimenez, SIGGRAPH 2014），我们在 [postprocess.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/postprocess.rs) 与 [bloom_downsample.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/bloom_downsample.wgsl) / [bloom_upsample.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/bloom_upsample.wgsl) 实现了 6 级（小画布 `< 16px` 自动安全跳过）双向 Mipmap Bloom：

1. **13-tap Downsample + Soft Knee + Karis Average（Mip 0）**：
   - 软阈值（`threshold` + `knee`）避免硬截断造成闪烁跳变。
   - Mip 0 将 13 个采样点划为 5 个重叠 2×2 子块，每块按 `w = 1 / (1 + luma(group))` 加权（Karis Average），彻底压制高金属度亚像素高光导致的"萤火虫闪烁（Fireflies）"。
2. **9-tap Tent Filter 硬件加法混合 Upsample**：
   - 从最小 mip 逐级反向升采样回 mip 0，管线直接启用硬件加法混合（`src = One, dst = One`）叠加到上一级 mip，无需额外乒乓纹理，1080p 全程 GPU 耗时 `< 1.0 ms`。

## 4. ACES vs. AgX 与 Swapchain 零双重 Gamma 防线

在 [tonemap.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/tonemap.wgsl) 中：

- **ACES Filmic**：经典电影感高对比度曲线，默认开启。
- **AgX**（Troy Sobotka）：引入 Inset/Outset 色度矩阵与 6 阶 Sigmoid 曲线，超高亮度饱和色（如强激光、高光霓虹）会自然向白色去饱和，避免传统 ACES 中强红/强蓝偏黄偏青的色相偏移。
- **零双重 Gamma 防线**：通过 `needs_manual_srgb(output_format)` 判断输出表面是否为硬件 sRGB（`Bgra8UnormSrgb` / `Rgba8UnormSrgb`）。硬件 sRGB 表面直接输出 ToneMap 后的线性值由硬件精确编码；若浏览器分配非 sRGB 线性表面（如部分 WebGPU 环境的 `Bgra8Unorm`），着色器自动启用精确 IEC 61966-2-1 分段 sRGB 编码。
- **透明画布无黑边**：当 `scene.background = 'transparent'` 时，`out_alpha = clamp(hdr.a + luma(bloom_contrib), 0.0, 1.0)`，空白像素保持 `alpha == 0.0`，自发光光晕可自然透出叠加到网页 DOM 之上。

## 5. 延伸阅读

继续阅读 [双轨拾取与自定义 WGSL](/zh/briefings/dual-picking-and-custom-wgsl)，拆解 32 字节扁平 SAH BVH、`Rgba32Uint` 异步 GPU 拾取与双模式 Custom WGSL 管线。
