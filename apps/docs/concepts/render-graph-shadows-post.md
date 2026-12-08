# Render Graph, Shadows & Post-Processing

Every frame in `gpujs` executes through a declarative **5-pass HDR Render Graph** inside `mojing-core`. You configure MSAA, shadows, physical Mipmap Bloom, exposure, and tone mapping directly on `WebGPURenderer` and `DirectionalLight`—no external post-processing composer required.

## The 5-Pass HDR Render Graph

```text
  [1. ShadowMapPass]         Directional Reverse-Z Depth32Float (512..4096)
          │
          ▼
  [2. ComputeCullingPass]    TRS->Mat4 + Frustum Culling + Indirect Draw Compaction
          │
          ▼
  [3. MainHdrPass]           4x MSAA (or 1x) Rgba16Float HDR + Reverse-Z Depth32Float
          │                  (Skybox -> Opaque/Mask PBR -> Instanced -> Blended -> Debug)
          ▼
  [4. BloomPass]             6-Level Karis Downsample + 9-Tap Tent Upsample Pyramid
          │
          ▼
  [5. ToneMapCompositePass]  Exposure + Additive Bloom + ACES / AgX / None -> Swapchain
```

Because `MainHdrPass` outputs unbounded linear radiance into an `Rgba16Float` target, bright sun highlights, metallic reflections, HDR IBL, and emissive materials preserve full dynamic range before Bloom and tone mapping compress the image to your display.

## Reverse-Z PCF Soft Shadows

Enable shadows on a `DirectionalLight` and control participation per `Mesh` or `InstancedPool` via `castShadow` and `receiveShadow` (both default to `true`):

```ts
import { DirectionalLight } from '@gpujs-org/core';

const sun = new DirectionalLight({
  direction: [0.55, 0.85, 0.4],
  intensity: 3.0,
  castShadow: true,
  shadowMapSize: 2048, // 512 | 1024 | 2048 | 4096
  shadowBounds: {
    left: -12,
    right: 12,
    bottom: -12,
    top: 12,
    near: 0.5,
    far: 45,
  },
  depthBias: 0.0005,
  normalBias: 1.5,
});
```

### Tuning `shadowBounds`, `depthBias`, and `normalBias`

- **Tighten `shadowBounds`**: Shadow map resolution (`shadowMapSize`) is spread across the orthographic box `[left..right] × [bottom..top]`. Tightening `shadowBounds` around your visible subject dramatically sharpens shadow edges without raising `shadowMapSize`.
- **Prevent shadow acne**: If dark striped moiré patterns appear on lit surfaces, increase `normalBias` (in shadow-map texels, default `1.5`) slightly before raising `depthBias` (default `0.0005`).
- **Prevent Peter-Panning**: If shadows detach slightly from the base of objects resting on the floor, lower `normalBias` / `depthBias` or tighten `near`/`far` in `shadowBounds`.
- **Performance tip**: Set `ground.castShadow = false` on flat floor planes so they receive shadows without wasting vertex work in `ShadowMapPass`.

## Dynamic MSAA (`setMsaa`)

`MainHdrPass` defaults to **`4×` MSAA** for crisp geometric edges. You can switch between `4` and `1` (off) at runtime—for instance to save fill-rate on integrated GPUs or dense 100k-instance scenes—without reloading the scene or leaking intermediate textures:

```ts
// Configure at creation time
const renderer = await WebGPURenderer.create(canvas, { msaa: 4 });

// Or switch dynamically on the next frame
renderer.setMsaa(1); // MSAA off
renderer.setMsaa(4); // 4× MSAA on
```

## Physical 6-Level Karis Mipmap Bloom (`setBloom`)

`BloomPass` implements a physically motivated 6-level downsample/upsample pyramid:
- **Karis-averaged prefilter** on mip 0 suppresses single-pixel specular fireflies while preserving smooth highlights.
- **Soft quadratic knee** around `threshold` avoids harsh clipping rings.
- **9-tap tent upsample** blends mip levels smoothly back into full resolution with configurable `radius`.

```ts
renderer.setBloom({
  enabled: true,    // default: true
  threshold: 1.0,   // HDR luminance threshold (default: 1.0)
  knee: 0.5,        // Soft transition width around threshold (default: 0.5)
  intensity: 0.35,  // Additive bloom weight in ToneMapCompositePass (default: 0.35)
  radius: 1.0,      // 9-tap tent filter radius in texels, clamped [0..4] (default: 1.0)
});

// Disable bloom completely (bypasses BloomPass)
renderer.setBloom({ enabled: false });
```

## Tone Mapping & Exposure (`setToneMapping`, `setExposure`)

`ToneMapCompositePass` applies linear `exposure`, adds the bloom buffer, and maps linear HDR radiance into display-ready color using one of three selectable operators:

| Mode | Visual Character | Best For |
| --- | --- | --- |
| `'aces'` (default) | Filmic contrast, rich midtones, smooth highlight shoulder roll-off. | Product showcases, architectural viz, dramatic PBR lighting. |
| `'agx'` | Neutral hue preservation at high luminance; bright saturated colors desaturate cleanly toward white instead of skewing hue. | High-intensity emissives, neon/hologram shaders, physically faithful color grading. |
| `'none'` | Linear pass-through (clamped to `[0, 1]`). | Technical data visualization, exact color calibration, custom LUT pipelines. |

```ts
renderer.setToneMapping('agx'); // 'aces' | 'agx' | 'none'
renderer.setExposure(1.15);     // Linear multiplier >= 0 (default: 1.0)

// Inspect the resolved runtime config snapshot (useful for UI panels)
const cfg = renderer.getRenderConfig();
console.log(cfg.msaa, cfg.toneMapping, cfg.exposure, cfg.bloom);
```

> Experiment with MSAA, Bloom, Exposure, and ACES vs AgX tone mapping live in the [PBR Showcase Playground](https://gpujs.org/playground/?demo=pbr).
