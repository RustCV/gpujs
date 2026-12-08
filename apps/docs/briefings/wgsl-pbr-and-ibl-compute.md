# Cook-Torrance PBR, Compute HDR IBL & WebGPU Texture Formats

> **Topic**: Metallic-Roughness PBR, native glTF 2.0 loading, and GPU Compute HDR IBL
> **Core Source**: [brdf.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/common/brdf.wgsl), [pbr.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/pbr.wgsl), [ibl.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/ibl.rs), [texture.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/resource/texture.rs)

## 1. The Three Terms of Cook-Torrance Microfacet PBR (`brdf.wgsl`)

Metallic-Roughness physically based rendering splits surface reflectance into **Diffuse + Specular** while preserving energy conservation (`kD = (1 - F) * (1 - metallic)`—pure metals have virtually no diffuse reflection):

- **`D` (GGX Normal Distribution Function)**: Controls how tightly microfacets align with the half-vector; lower `roughness` yields sharper, mirror-like specular highlights.
- **`G` (Smith-GGX Geometry Occlusion)**: Models microfacet self-shadowing and masking so grazing-angle highlights stay physically bounded.
- **`F` (Fresnel-Schlick)**: Reflectance approaches 100% at grazing viewing angles; dielectrics start at `F0 = 0.04` while metals tint specular reflections using `F0 = baseColor`.

## 2. Why HDR IBL Uses 4 Compute Shaders (Split-Sum Approximation)

Real-time fragment shaders cannot integrate thousands of Monte Carlo environment samples per pixel. Like Unreal Engine and Bevy, `gpujs` uses Epic's **Split-Sum approximation** and precomputes the environment cubemap once on the GPU when loading an `.hdr` file:

1. **`ibl_equirect_to_cube.wgsl`**: Converts a 2D equirectangular `.hdr` panorama into a 6-face `Cubemap` (`256×256×6`).
2. **`ibl_irradiance.wgsl`**: Convolves the cosine-weighted hemisphere per normal direction into a `32×32×6` diffuse irradiance cubemap (sampled in a single `textureSampleLevel` at runtime).
3. **`ibl_prefilter.wgsl`**: Uses a **Hammersley low-discrepancy sequence + GGX importance sampling** to prefilter 5 specular mip levels (Mip 0 = `roughness 0.0` mirror reflection, Mip 4 = `roughness 1.0` fully diffused).
4. **`ibl_brdf_lut.wgsl`**: Precomputes the environment-independent `256×256` 2D BRDF integration LUT once at device startup and reuses it forever.

## 3. Three Subtle WebGPU Specification Pitfalls Solved in Production

### Pitfall A: `Rgba32Float` and `Rg16Float` Capability Limits

- `Rgba32Float` is **non-filterable by default** in core WebGPU unless the optional `float32-filterable` feature is supported and enabled.
- `Rg16Float` does **not support `STORAGE_BINDING`** in core WebGPU, so Compute Shaders cannot write to it with `textureStore`.
- **`gpujs` solution** (see [hdr.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/hdr.rs) & [ibl.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/renderer/ibl.rs)): When decoding `.hdr`, linear `f32` channels convert directly into IEEE-754 `f16` (clamped at `65504.0` to prevent `NaN`/`Inf`), and every IBL texture uses **`Rgba16Float`**—which supports both linear filtering and Compute `STORAGE_BINDING` in core WebGPU across Chrome, Safari, and native Metal.

### Pitfall B: `Rgba8UnormSrgb` Cannot Combine with `STORAGE_BINDING` for Mipmaps

- Chrome Dawn strictly forbids creating an `Rgba8UnormSrgb` view on a texture allocated with `STORAGE_BINDING`.
- **`gpujs` solution** (see [texture.rs](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/resource/texture.rs) & [mipmap_blit.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/mipmap_blit.wgsl)): 2D textures use `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_DST` with a full-screen triangle Mipmap Blit Pass. Fixed-function hardware handles sRGB-to-linear decode, NPOT bilinear downsampling, and linear-to-sRGB encode cleanly across browser and desktop backends.

### Pitfall C: Chrome Tint WGSL Uniformity Analysis

- Native `naga` (Metal/Vulkan) can be lenient around derivatives inside branches, whereas Chrome's **Tint WGSL compiler** strictly enforces WebGPU uniformity rules: control flow depending on interpolated fragment inputs (such as `if (length(in.tangent) > 1e-4)`) or occurring after `discard` is **non-uniform**, forbidding `dpdx`/`dpdy` and implicit `textureSample`.
- **`gpujs` invariant** (see [pbr.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/pbr.wgsl)): All 2D `textureSample` calls and screen-space derivatives run unconditionally in uniform control flow at the top of `fs_main`; IBL cubemaps and the BRDF LUT always use explicit `textureSampleLevel(..., lod)`.

## 4. Reverse-Z Skybox & Transparency Sorting

- **Zero-overdraw skybox** (see [skybox.wgsl](https://github.com/mojing-org/mojing/blob/main/crates/mojing-core/src/shaders/skybox.wgsl)): Instead of a 36-vertex cube, a bufferless 3-vertex full-screen triangle outputs depth `z = 0.0` (the Reverse-Z far plane) with `CompareFunction::GreaterEqual` and `depth_write = false`. Because it renders **after** opaque geometry, hardware Early-Z skips every pixel covered by foreground meshes.
- **Deterministic draw ordering**:
  1. `Opaque / AlphaMask`: Sorted by `(Pipeline, Material, view_z descending near -> far)` to minimize state changes and pixel overdraw.
  2. `Skybox`: Fills only uncovered `z = 0.0` background pixels.
  3. `AlphaBlend`: Sorted strictly **ascending (`far -> near`)** with depth write disabled and depth test enabled, so overlapping translucent glass blends accurately from any 360° orbit angle.

## 5. Next Briefing

Continue to [GPU-Driven Culling & Indirect Drawing](/briefings/gpu-driven-culling-indirect) to see how `gpujs` renders 100,000+ dynamic instances in a single `draw_indexed_indirect` call.
