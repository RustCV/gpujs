# Lighting, HDR IBL & Transparency

`gpujs` combines analytic direct lights with GPU-computed Image-Based Lighting (IBL) and supports solid, HDR skybox, and DOM-composited transparent canvas backgrounds.

## Analytic Lights

Add lights directly to a `Scene` with `scene.add(light)` and remove them with `scene.remove(light)`. The shader lighting buffer supports up to **4 directional lights** and **64 punctual (point + spot) lights** simultaneously.

All lights inherit from `Light` with reactive `color` (linear RGB), `intensity`, `enabled`, `position` (`Vec3`), `direction` (`Vec3`), and `dispose()`.

### `DirectionalLight`

Simulates an infinitely distant light source (such as sunlight) with optional Reverse-Z PCF shadow casting. `direction` points **toward** the light source:

```ts
import { DirectionalLight } from '@gpujs-org/core';

const sun = new DirectionalLight({
  direction: [0.6, 0.8, 0.5],     // Vector pointing toward the light
  color: [1.0, 0.96, 0.9],
  intensity: 2.5,
  castShadow: true,
  shadowMapSize: 2048,            // 512 | 1024 | 2048 | 4096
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

### `PointLight`

Omnidirectional light radiating from `position` with smooth distance attenuation over `range`:

```ts
import { PointLight } from '@gpujs-org/core';

const lamp = new PointLight({
  position: [2.5, 3.0, 1.5],
  color: [1.0, 0.72, 0.45],
  intensity: 12.0,
  range: 20.0,
});
scene.add(lamp);
```

### `SpotLight`

Conical light emitted from `position` along `direction`, with full brightness inside `innerConeAngleRad` and smooth falloff to zero at `outerConeAngleRad` (both half-angles in radians):

```ts
import { SpotLight } from '@gpujs-org/core';

const spot = new SpotLight({
  position: [0, 6, 4],
  direction: [0, -0.8, -0.6],
  color: [0.85, 0.92, 1.0],
  intensity: 18.0,
  range: 25.0,
  innerConeAngleRad: 0.28,
  outerConeAngleRad: 0.55,
});
scene.add(spot);
```

## HDR Image-Based Lighting (IBL)

Metallic and smooth dielectric PBR surfaces depend on environment reflections to look realistic. Call `await scene.setEnvironmentHDR(source)` with a Radiance `.hdr` URL, `ArrayBuffer`, or `Uint8Array`:

```ts
await scene.setEnvironmentHDR('/envs/studio_small.hdr');

// Tune IBL brightness and azimuth rotation in real time (zero cubemap rebuild!)
scene.environmentIntensity = 1.2;
scene.environmentRotation = Math.PI * 0.25;
```

Under the hood, Rust decodes the equirectangular `.hdr` image and dispatches **GPU Compute shaders** to build:
1. A **`32×32/face` `Rgba16Float` diffuse irradiance cubemap**
2. A **`128×128/face` 5-mip `Rgba16Float` GGX prefiltered specular cubemap**
3. A **`256×256` `Rgba16Float` split-sum BRDF integration LUT**

Rotating `scene.environmentRotation` rotates the lookup vector directly in WGSL, so you can animate environment lighting at 60+ FPS with zero GPU recomputation.

## Scene Backgrounds & Transparent Canvas

`scene.background` accepts three modes (`BackgroundOption`):

```ts
// 1. Solid linear RGBA clear color (default: [0.06, 0.07, 0.1, 1.0])
scene.background = [0.04, 0.05, 0.08, 1.0];

// 2. HDR IBL Skybox (samples the prefiltered cubemap with optional blur [0..1] & intensity)
scene.background = {
  type: 'skybox',
  blur: 0.25,
  intensity: 1.0,
};

// 3. Transparent canvas for HTML/CSS DOM compositing (clears to RGBA 0, 0, 0, 0)
scene.background = 'transparent';
```

When using `scene.background = 'transparent'`, the WebGPU canvas swapchain composites cleanly over underlying CSS gradients, typography, or interactive page elements with no opaque backdrop.

## Transparency (`alphaMode`) & Sorting

`PbrMaterial` and `CustomShaderMaterial` support all three glTF 2.0 alpha modes:

| `alphaMode` | Depth Write | Rendering Order | Typical Use |
| --- | --- | --- | --- |
| `'opaque'` | Enabled | Drawn first | Solid metals, plastics, architecture, terrain. |
| `'mask'` | Enabled | Drawn with opaque pass; discards where `alpha < alphaCutoff` | Foliage, chain-link fences, decals with crisp edges. |
| `'blend'` | Disabled | Sorted **back-to-front** by camera distance and drawn after opaque geometry | Glass, holograms, translucent UI panels, particles. |

```ts
// Alpha-cutout foliage (double-sided)
const leafMat = new PbrMaterial({
  baseColorMap: leafTex,
  alphaMode: 'mask',
  alphaCutoff: 0.45,
  cullMode: 'none',
});

// Translucent tinted glass
const glassMat = new PbrMaterial({
  baseColor: [0.7, 0.9, 1.0, 0.32],
  metallic: 0.05,
  roughness: 0.08,
  alphaMode: 'blend',
  cullMode: 'none',
});
```

::: tip Double-Sided Glass & Cutouts
Thin surfaces like leaves, ribbons, or glass panes should set `cullMode: 'none'` so both sides remain visible when orbiting behind them.
:::
