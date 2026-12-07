# Geometry, Materials & Textures

`gpujs` standardizes on a single 48-byte interleaved PBR vertex layout, reactive glTF 2.0 Metallic-Roughness materials, and GPU-computed texture mipmaps.

## Built-in Procedural Geometries

All six built-in geometry factories return a `Geometry` instance packed into the engine's interleaved **`VertexPbr`** layout (`position[3] + normal[3] + uv[2] + tangent[4]` = `12` floats / `48` bytes per vertex) with 32-bit `Uint32Array` indices (supporting meshes beyond 65,535 vertices):

| Builder | Signature & Defaults | Orientation / Notes |
| --- | --- | --- |
| `BoxGeometry.create` | `(width = 1, height = 1, depth = 1)` | 24 hard-edged vertices, 12 triangles, per-face flat normals & UVs. |
| `SphereGeometry.create` | `(radius = 0.5, widthSegments = 24, heightSegments = 16)` | Centered UV sphere with analytic outward unit normals. |
| `PlaneGeometry.create` | `(width = 1, height = 1, widthSegments = 1, heightSegments = 1)` | Centered on `z = 0`, facing **`+Z`** (rotate `x = -Math.PI / 2` for a `+Y` floor). |
| `CylinderGeometry.create` | `(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24, openEnded = false)` | Aligned along `Y`; set `radiusTop = 0` for a cone. |
| `TorusGeometry.create` | `(radius = 0.6, tube = 0.2, radialSegments = 16, tubularSegments = 32)` | Centered in the XY plane with smooth analytic normals. |
| `FullScreenQuadGeometry.create` | `()` | Clip-space `[-1, 1]²` 2-triangle quad for screen-space passes. |

```ts
import {
  BoxGeometry,
  CylinderGeometry,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
} from '@gpujs-org/core';

const box = BoxGeometry.create(1, 1, 1);
const sphere = SphereGeometry.create(0.75, 32, 24);
const floor = PlaneGeometry.create(20, 20, 4, 4);
const cone = CylinderGeometry.create(0, 0.6, 1.5, 24);
const ring = TorusGeometry.create(1.0, 0.25, 20, 48);
```

### Custom Geometry with `Geometry.fromAttributes()`

Supply raw attribute buffers via `Geometry.fromAttributes()`. Only `position` is required:
- Missing `normal` buffers are auto-generated via area-weighted smooth face averaging.
- Missing `uv` buffers are zero-filled.
- Missing `tangent` buffers (`vec4`, with `w = ±1` bitangent handedness) are automatically computed with the Lengyel method and Gram-Schmidt orthogonalization, with a NaN-safe fallback when UVs are absent.
- Both `Uint16Array` and `Uint32Array` are accepted for `index` and validated against `vertexCount`.

```ts
import { Geometry } from '@gpujs-org/core';

const triangle = Geometry.fromAttributes({
  position: new Float32Array([
    -0.5, -0.5, 0.0,
     0.5, -0.5, 0.0,
     0.0,  0.5, 0.0,
  ]),
  uv: new Float32Array([
    0, 1,
    1, 1,
    0.5, 0,
  ]),
  index: new Uint16Array([0, 1, 2]),
});
```

Invalid buffer lengths throw `GpuJsError('BUFFER_LAYOUT_ERROR')`, and out-of-range indices throw `GpuJsError('OUT_OF_BOUNDS')`.

## Materials

`gpujs` provides three material classes: `BasicMaterial`, `PbrMaterial`, and [CustomShaderMaterial](/tutorials/custom-wgsl).

### `BasicMaterial` (Unlit)

Renders a constant linear color without lighting, shadows, or IBL—ideal for debug markers, light gizmos, or stylized flat-shaded meshes:

```ts
import { BasicMaterial } from '@gpujs-org/core';

const unlit = new BasicMaterial({
  color: [1.0, 0.85, 0.2, 1.0], // RGB or RGBA in linear space
  cullMode: 'back',             // 'back' | 'front' | 'none'
});
```

### `PbrMaterial` (glTF 2.0 Metallic-Roughness)

Implements physically-based Cook-Torrance microfacet shading (GGX normal distribution, Smith-Schlick geometry, Schlick Fresnel) combined with split-sum HDR IBL, tangent-space normal mapping, ambient occlusion, emissive radiance, and Reverse-Z PCF shadows:

```ts
import { PbrMaterial } from '@gpujs-org/core';

const brushedSteel = new PbrMaterial({
  baseColor: [0.85, 0.87, 0.9, 1.0],
  metallic: 0.9,
  roughness: 0.25,
  normalScale: 1.0,
  occlusionStrength: 1.0,
  emissive: [0, 0, 0],
  alphaMode: 'opaque',          // 'opaque' | 'mask' | 'blend'
  alphaCutoff: 0.5,             // used when alphaMode === 'mask'
  cullMode: 'back',             // 'back' | 'front' | 'none'
  baseColorMap: albedoTex,
  normalMap: normalTex,
  metallicRoughnessMap: mrTex,  // G = roughness, B = metallic (glTF 2.0)
  occlusionMap: aoTex,          // R = ambient occlusion
  emissiveMap: emissiveTex,
});
```

All scalar/enum properties on `PbrMaterial` (`baseColor`, `metallic`, `roughness`, `normalScale`, `occlusionStrength`, `emissive`, `alphaCutoff`, `alphaMode`, `cullMode`) are **reactive**: mutating them at runtime streams an 80-byte `UPDATE_PBR_MATERIAL` command on the next frame with zero pipeline rebuild stutter:

```ts
// Animate material roughness & emissive glow smoothly in your render loop
brushedSteel.roughness = 0.15 + 0.35 * (0.5 + 0.5 * Math.sin(elapsed));
brushedSteel.emissive = [0.2, 0.6, 1.4]; // Values > 1.0 trigger HDR Bloom!
```

::: tip Emissive HDR & Bloom
Because `MainHdrPass` renders to a floating-point `Rgba16Float` buffer, setting `emissive` channels above `1.0` (e.g. `[2.5, 0.8, 0.2]`) naturally crosses the Bloom luminance threshold and produces a physical glow.
:::

## Textures & Compute Mipmaps

`Texture` supports four input sources and automatically generates a full GPU mipmap pyramid via a compute shader on upload (`generateMipmaps: true` by default):

| Factory Method | Source | Use Case |
| --- | --- | --- |
| `await Texture.fromUrl(url, opts)` | PNG, JPEG, WebP URL | Off-main-thread decode via `createImageBitmap` (closes temporary bitmap automatically). |
| `Texture.fromImageBitmap(bitmap, opts)` | Browser `ImageBitmap` | Custom streaming / worker-decoded image pipelines. |
| `Texture.fromCanvas(canvas, opts)` | `HTMLCanvasElement` / `OffscreenCanvas` | Procedural 2D canvas decals, labels, and HUD textures. |
| `Texture.fromTypedArray(w, h, rgba, opts)` | `Uint8Array` (`w * h * 4` bytes) | Procedural noise, data maps, and headless tests. |

### Color Space Rule (`'srgb'` vs `'linear'`)

Choosing the right `colorSpace` is critical for physically accurate PBR shading:

- **`colorSpace: 'srgb'`** (default, GPU format `rgba8unorm-srgb`): Hardware sRGB-to-linear decoding during sampling. Use for **`baseColorMap`** and **`emissiveMap`**.
- **`colorSpace: 'linear'`** (GPU format `rgba8unorm`): Raw un-decoded data. **Always** use for **`normalMap`**, **`metallicRoughnessMap`**, and **`occlusionMap`**.

```ts
import { PbrMaterial, Texture } from '@gpujs-org/core';

const [albedo, normal, metallicRoughness, ao] = await Promise.all([
  Texture.fromUrl('/textures/metal_albedo.png', { colorSpace: 'srgb', generateMipmaps: true }),
  Texture.fromUrl('/textures/metal_normal.png', { colorSpace: 'linear', generateMipmaps: true }),
  Texture.fromUrl('/textures/metal_mr.png', { colorSpace: 'linear', generateMipmaps: true }),
  Texture.fromUrl('/textures/metal_ao.png', { colorSpace: 'linear', generateMipmaps: true }),
]);

const mat = new PbrMaterial({
  baseColorMap: albedo,
  normalMap: normal,
  metallicRoughnessMap: metallicRoughness,
  occlusionMap: ao,
});
```

Textures are uploaded lazily the first time a rendered material references them. When no longer needed, call `tex.dispose()` to free GPU memory deterministically.
