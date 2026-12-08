# Lighting, Physical Materials (PBR) & The HDR Render Graph

> **What you will unlock:** After this lesson, you will understand why `baseColorMap` uses `'srgb'` while `normalMap` uses `'linear'`, how Cook-Torrance PBR turns just two sliders (`metallic` & `roughness`) into realistic metal/plastic/ceramic, what `.hdr` + Compute IBL do, why shadows shimmer without texel snapping, and why `gpujs` runs a **5-Pass HDR Render Graph** with Bloom and ACES/AgX tone mapping.

## Real-World Analogy: A Real Camera Shooting a Real Studio

In the physical world, sunlight can be **10,000× brighter** than a dark shadow, yet your monitor can only display values between `0.0` (black) and `1.0` (white).
A modern 3D engine works like a digital cinema camera:
1. Do all light physics in **linear, unbounded HDR energy** (`0.0` to `100.0+`, stored in `Rgba16Float`).
2. Add realistic **lens glow (Bloom)** only on truly bright surfaces (`> 1.0`).
3. Finally, apply a photographic film curve (**Tone Mapping**: ACES Filmic or AgX) and **sRGB Gamma** to fit HDR beautifully onto your display!

## 1. Color Spaces: sRGB vs Linear (and the Double-Gamma Trap)

Human eyes notice subtle differences in dark shadows much better than in bright highlights. Therefore, PNG/JPEG photos and CSS colors are stored **gamma-encoded (`sRGB`)** — roughly `stored = linear^(1/2.2)`.

However, light physics is **linear** (`1 lamp + 1 lamp = 2× light`, NOT `2^(1/2.2)`):
- **Color textures** (`baseColorMap`, `emissiveMap`): Authoring tools save them in sRGB → load with `colorSpace: 'srgb'` so the GPU automatically decodes them to linear during sampling.
- **Data textures** (`normalMap`, `metallicRoughnessMap`, `occlusionMap`): Store raw math numbers (angles/roughness), NOT visual colors → MUST load with `colorSpace: 'linear'`.
- **Avoiding Double-Gamma**: Modern WebGPU swapchains use an `sRGB` surface format that encodes linear → sRGB automatically on output. If a shader *also* applied `pow(color, 1/2.2)` manually, images would look washed-out! `gpujs` detects the swapchain format automatically to guarantee zero double-gamma errors.

## 2. Physically-Based Rendering (Cook-Torrance GGX PBR)

Older 3D engines faked lighting with ad-hoc "shininess" knobs that looked plastic under different lights. **PBR** obeys real-world **energy conservation** (a surface can never reflect more light than hits it) using the **Metallic-Roughness** workflow standardized by glTF 2.0:

- **`baseColor`**: Linear surface albedo (color of diffuse reflection for non-metals, or tinted mirror reflection for metals).
- **`metallic` (`0.0` → `1.0`)**: Is this a **dielectric** (plastic, wood, stone, paint: `0.0`) or a **conductor/metal** (gold, chrome, copper: `1.0`)? Metals have zero diffuse reflection and tint their specular reflections.
- **`roughness` (`0.04` → `1.0`)**: Micro-surface bumpiness. `0.05` = razor-sharp mirror highlight; `0.9` = broad matte chalk reflection.

Under the hood, every PBR pixel evaluates the **Cook-Torrance Microfacet BRDF**:
- **`D` (GGX Distribution)**: How many microscopic facets align to bounce light toward your eye.
- **`F` (Fresnel-Schlick)**: Almost every material becomes mirror-like at grazing angles (look at a wooden table almost edge-on!).
- **`G` (Smith Geometry)**: Microscopic bumps shadowing each other so rough surfaces don't glow unnaturally.

## 3. HDR Image-Based Lighting (IBL) via GPU Compute

Point and directional lights alone make shiny metals look pitch-black everywhere except one tiny highlight — because in real life, metals reflect the **entire surrounding room or sky**.

When you call `await scene.setEnvironmentHDR('/studio.hdr')`, `gpujs` decodes the high-dynamic-range equirectangular panorama in Rust and launches **GPU Compute Shaders** once to precompute the **Split-Sum IBL Approximation**:
1. **Irradiance Cubemap**: Heavily blurred surrounding light used for soft ambient diffuse lighting.
2. **Prefiltered Specular Mip Chain**: Mip 0 = crisp mirror reflection (`roughness = 0`), higher mips = progressively blurrier reflections (`roughness → 1`).
3. **BRDF LUT (2D Lookup Table)**: Pre-integrated Fresnel/roughness response curve sampled in 1 texture fetch per pixel.

Result: Realistic studio reflections at **60 FPS** with just 3 texture lookups per pixel!

## 4. Shadows, Anti-Aliasing (MSAA), Bloom & Tone Mapping (5-Pass Render Graph)

How do shadows, PBR, anti-aliasing, glow, and color grading all fit together cleanly without tangled spaghetti code? `gpujs` organizes every frame as an explicit **5-Pass HDR Render Graph**:

```text
  [Pass 1: ShadowMapPass]
   Render scene from sun's POV into Reverse-Z Depth32Float shadow map
   (Texel-snapped frustum prevents shimmering; rotated Poisson PCF softens edges)
               │
               ▼
  [Pass 2: ComputeCullingPass]
   GPU Compute culls 100k+ InstancedPool objects into 1 indirect draw buffer
               │
               ▼
  [Pass 3: MainHdrPass]  ──► Rgba16Float (HDR, dynamic 4× or 1× MSAA) + Depth32Float
   Draws skybox -> opaque PBR / Custom WGSL -> indirect pools -> sorted transparents
               │
               ▼
  [Pass 4: BloomPass]    ──► 6-level Mipmap Downsample (13-tap Karis Average prevents
   Extracts bright pixels > threshold & softly upsamples with 9-tap tent filter
               │
               ▼
  [Pass 5: ToneMapCompositePass] ──► Display Swapchain
   Applies exposure, adds Bloom, runs ACES Filmic / AgX / Linear curve -> Monitor!
```

### Why These Specific Techniques?
- **Texel Snapping on Directional Shadows**: If the shadow camera slides freely by fractional pixels as you move, shadow edges crawl and shimmer ("shadow swimming"). Snapping the shadow projection to exact shadow-map texel increments locks shadows rock-solid.
- **Karis-Averaged Bloom**: A single tiny HDR specular spark (`value = 50.0`) on a thin edge can flash wildly from frame to frame ("fireflies"). Weighting downsample taps inversely by luminance (`Karis Average`) eliminates Bloom flickering cleanly.
- **ACES Filmic vs AgX Tone Mapping**: Clamping HDR values `> 1.0` brutally creates ugly flat white patches. **ACES** adds cinematic contrast; **AgX** (used in modern Blender) smoothly desaturates intense reds/blues toward white without hue shifts.

## 5. Minimal Code Example & Source Map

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

- **Where this lives in the repo**:
  - PBR & IBL WGSL shaders: `crates/mojing-core/src/shader/pbr.wgsl`, `ibl.wgsl`
  - 5-Pass Render Graph, Shadows & Post-FX: `crates/mojing-core/src/renderer/{graph,shadow,postprocess}.rs`

## Key Terms Glossary

| Term | Plain Meaning |
| :--- | :--- |
| **sRGB vs Linear** | Display-encoded color (`srgb`) vs physics-accurate light math (`linear`). |
| **PBR (Cook-Torrance)** | Physically based shading using `baseColor`, `metallic`, and `roughness` with energy conservation. |
| **HDR & IBL** | High-Dynamic-Range light (`> 1.0`) and Image-Based Lighting prefiltered from a `360°` `.hdr` panorama. |
| **PCF Soft Shadows** | Sampling multiple nearby points in the shadow depth map to blur harsh pixelated shadow edges. |
| **Render Graph** | Explicit directed sequence of render passes with tracked intermediate textures and zero ad-hoc state leaks. |
| **Tone Mapping** | Photographic curve (ACES / AgX) compressing unbounded HDR light gracefully into `[0, 1]` monitor colors. |

## Next Steps Unlocked
- Continue to **[Modern GPU & The GPU-Driven Revolution](/fundamentals/webgpu-wgsl-and-gpu-driven)**
- You can now comfortably read: [Lighting, HDR IBL & Transparency](/concepts/lighting-ibl-transparency) · [Render Graph, Shadows & Post-FX](/concepts/render-graph-shadows-post) · [WGSL PBR & Compute IBL Briefing](/briefings/wgsl-pbr-and-ibl-compute) · [Render Graph, Shadows & Bloom Briefing](/briefings/render-graph-shadows-bloom)
