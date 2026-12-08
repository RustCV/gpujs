# Declarative Render Graph, Reverse-Z PCF Shadows & HDR Post-Processing

> **Topic**: Declarative 5-pass HDR Render Graph, Reverse-Z PCF soft shadows, and physically based HDR post-processing
> **Audience**: Graphics and systems engineers exploring multi-pass WebGPU render graphs, shadow stability, and HDR tone mapping.

## 1. Why a Declarative Render Graph & Offscreen HDR Framebuffer Matter

Rendering directly into an 8-bit sRGB swapchain (`[0, 1]`) and tone-mapping inside `pbr.wgsl` hits three hard limits as soon as you add **Bloom**, **MSAA**, and **Shadows**:

1. **8-bit clamping destroys HDR highlights**: Metallic reflections and emissive surfaces routinely reach luminance values of `3.0 ~ 20.0`. Extracting bloom after LDR clamping cannot separate white paper (`1.0`) from a solar specular highlight (`15.0`).
2. **Decoupling MSAA from post-processing**: Swapchain surfaces cannot directly combine 4× MSAA resolve with post-processing sampling. Rendering into an offscreen `Rgba16Float` MSAA target and hardware-resolving into a single-sample `Rgba16Float` texture solves this—while setting `StoreOp::Discard` on the MSAA attachment avoids writing 4× memory traffic back to DRAM on Apple Silicon TBDR GPUs.
3. **Atomic transient resource lifecycles**: Resizing the viewport or toggling `msaa: 4 <-> 1` / `bloom: true <-> false` must rebuild the transient texture set (`hdr_msaa`, `hdr_resolved`, `depth`, `bloom_mips[0..N]`) atomically so WebGPU never sees mismatched dimensions or sample counts.

In [graph.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/graph.rs), each frame's 5 passes register as declarative `RenderPassNode` stages in topological dependency order:

```text
ShadowMapPass (conditional) ──► ComputeCullingPass ──► MainHdrPass (Rgba16Float + MSAA 4x/1x)
                                                               │
                                                               ▼
                                             BloomPass (conditional, 13-tap Karis + 9-tap Tent)
                                                               │
                                                               ▼
                                        ToneMapCompositePass (ACES / AgX / None + sRGB Safety)
```

## 2. Engineering Details Behind Stable Reverse-Z PCF Soft Shadows

In [shadow.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/shadow.rs) and [common/shadow.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/common/shadow.wgsl), the shadow map shares the exact same **Reverse-Z** convention as the main camera (`Depth32Float`, clear `0.0`, compare `GreaterEqual`):

1. **Texel Snapping (eliminating shadow edge shimmer)**:
   Sub-pixel shifts in the directional light's orthographic projection cause crawling jagged shadow edges. `gpujs` snaps the world origin in light-space NDC coordinates to integer texel centers (`0.5 * map_size`), locking the shadow grid rock-steady.
2. **Reverse-Z bias sign & dual-bias protection against Acne / Peter-Panning**:
   - Under Reverse-Z, surfaces **closer** to the light carry **larger** depth values (`near = 1.0`, `far = 0.0`).
   - Offsetting along the geometric normal (`world_pos + geom_n * (normal_bias * texel_world_size)`) eliminates sloped shadow acne, while comparing with `depth_ref = ndc.z + depth_bias` matches `CompareFunction::GreaterEqual` on the hardware comparison sampler.
3. **Chrome Dawn / Tint uniformity rule**:
   - WGSL requires implicit-gradient `textureSampleCompare` calls to execute strictly in uniform control flow; calling it after `discard` or inside a `receiveShadow` branch triggers a Chrome Tint validation error.
   - Because the directional shadow map has 1 mip level, **`textureSampleCompareLevel(shadow_map, shadow_sampler, uv, depth_ref)`** provides full hardware-accelerated PCF filtering inside arbitrary branches.
4. **Race-free dual-buffer shadow culling for `InstancedPool`**:
   - Remember `queue.write_buffer` takes effect **before** the entire `CommandEncoder` executes. Each `InstancedPoolRecord` therefore allocates a dedicated `164`-byte `shadow_cull_params_buf` + `shadow_indirect_args_buf` pair. The shadow pass culls against the light's orthographic frustum into `shadow_indirect_args_buf`, and the main pass culls against the camera frustum into `indirect_args_buf`—zero write races, and objects behind the camera still cast accurate shadows into view.

## 3. Physically Based Mipmap Bloom (Karis Average Anti-Firefly)

Inspired by *Call of Duty: Advanced Warfare* (Jorge Jimenez, SIGGRAPH 2014), [postprocess.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/postprocess.rs) together with [bloom_downsample.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/bloom_downsample.wgsl) and [bloom_upsample.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/bloom_upsample.wgsl) implements a 6-level bidirectional Mipmap Bloom chain (gracefully skipped on tiny canvases `< 16px`):

1. **13-tap Downsample + Soft Knee + Karis Average (Mip 0)**:
   - A soft knee (`threshold` + `knee`) prevents abrupt luminance pops.
   - Mip 0 splits its 13 taps into five overlapping `2×2` sub-blocks weighted by `w = 1 / (1 + luma(group))` (Karis Average), suppressing sub-pixel metallic specular fireflies.
2. **9-tap Tent Filter with hardware additive blending**:
   - Upsampling walks back from the smallest mip to mip 0 using hardware additive blending (`src = One, dst = One`) directly onto the parent mip—no ping-pong scratch textures, and `< 1.0 ms` total GPU time at 1080p.

## 4. ACES vs. AgX & Zero Double-Gamma Protection

In [tonemap.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/post/tonemap.wgsl):

- **ACES Filmic**: High-contrast cinematic curve enabled by default.
- **AgX** (Troy Sobotka): Applies inset/outset chromaticity matrices with a 6th-order sigmoid so extreme saturated highlights desaturate smoothly toward white without the yellow/cyan hue skews of classic ACES.
- **Zero double-gamma safeguard**: `needs_manual_srgb(output_format)` detects whether the active swapchain is hardware sRGB (`Bgra8UnormSrgb` / `Rgba8UnormSrgb`). Hardware sRGB surfaces receive linear tone-mapped values directly; non-sRGB linear surfaces (`Bgra8Unorm`) automatically apply exact IEC 61966-2-1 piecewise sRGB encoding.
- **Clean transparent canvas compositing**: Under `scene.background = 'transparent'`, `out_alpha = clamp(hdr.a + luma(bloom_contrib), 0.0, 1.0)` preserves `alpha == 0.0` on background pixels while allowing emissive bloom halos to glow naturally over page DOM elements.

## 5. Next Briefing

Continue to [Dual-Track Picking & Custom WGSL](/briefings/dual-picking-and-custom-wgsl) to dive into the 32-byte flat SAH BVH, `Rgba32Uint` GPU ID-Buffer readbacks, and dual-mode Custom WGSL pipelines.
