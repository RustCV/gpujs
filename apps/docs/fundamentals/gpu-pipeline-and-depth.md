# How a Pixel Is Born: Meshes, Rasterization & Reverse-Z Depth

> **What you will unlock:** After this lesson, you will understand 48-byte interleaved vertices, index buffers, face culling, what the GPU actually does between your `Mesh` and your monitor, why distant surfaces flicker (**Z-Fighting**), and why `gpujs` insists on **Reverse-Z `[1, 0]` (`Depth32Float`)**.

## Real-World Analogy: Origami Made of Flat Triangles

Why do all 3D models — characters, helmets, terrain — get broken into **triangles**?
Because any 3 points in 3D space **always lie on a single flat plane**. A 4-point quad can twist like a potato chip, making shading ambiguous, whereas a triangle is guaranteed flat and trivially fast for GPU silicon to fill with pixels.

## 1. Anatomy of a Mesh (`Geometry`)

A `Geometry` in `gpujs` consists of two arrays uploaded into GPU memory:

1. **Vertex Buffer (`vertexData: Float32Array`)**: Each vertex packs **48 bytes (12 floats)** in a single **interleaved** stride:
   - `position` (`vec3<f32>`, 12 B): Where the corner sits in Local Space.
   - `normal` (`vec3<f32>`, 12 B): Which way the surface faces (used for lighting).
   - `uv` (`vec2<f32>`, 8 B): 2D texture coordinates in `[0, 1]` telling the GPU which pixel of a `.png` image wraps onto this vertex.
   - `tangent` (`vec4<f32>`, 16 B): Tangent vector + handedness sign (`w = ±1`) used to orient bumps from a **Normal Map**.
2. **Index Buffer (`indices: Uint32Array`)**: Instead of repeating shared corner vertices 4–6 times across neighboring triangles, each triangle simply stores 3 integer indices (e.g. `[0, 1, 2,  0, 2, 3]`), saving huge memory and vertex-shader work.

```text
  Interleaved 48-Byte Vertex Layout (packages/gpujs + crates/mojing-core)
  ┌──────────────────┬──────────────────┬──────────────┬──────────────────────┐
  │ position (12 B)  │  normal (12 B)   │   uv (8 B)   │    tangent (16 B)    │
  │   f32 × 3        │     f32 × 3      │   f32 × 2    │       f32 × 4        │
  └──────────────────┴──────────────────┴──────────────┴──────────────────────┘
  Offset: 0          12                 24             32                    48 B
```

::: tip Why Interleaved 48-Byte Layout?
When the Vertex Shader processes vertex #1024, the GPU reads its position, normal, UV, and tangent in **one contiguous 64-byte cache line** instead of jumping across 4 separate memory buffers.
:::

## 2. The Hardware Graphics Pipeline (Triangles → Pixels)

Every time you call `renderer.render(scene, camera)`, the GPU executes a fixed-order assembly line for each draw call:

```text
  Vertex & Index Buffers (VRAM)
               │
               ▼
  [1. Vertex Shader]       Runs once per vertex in parallel:
                           multiplies by MVP -> outputs Clip Space position
               │
               ▼
  [2. Clipping & Culling]  Discards triangles outside camera view;
                           optionally discards back-facing triangles (cullMode: 'back')
               │
               ▼
  [3. Rasterizer]          Finds which screen pixels fall inside each triangle,
                           smoothly interpolating normal, UV, and depth per pixel
               │
               ▼
  [4. Fragment Shader]     Runs once per covered pixel in parallel:
                           samples textures, computes PBR lighting -> outputs RGBA color
               │
               ▼
  [5. Depth Test & Blend]  Compares pixel depth against the Depth Buffer (Z-Buffer);
                           keeps the closest surface (or alpha-blends transparent glass)
               │
               ▼
          Display Frame
```

### Back-Face Culling (`cullMode`)
For a solid closed box or helmet, you can never see the **inside** walls. Triangles whose vertices wind **counter-clockwise (CCW)** on screen face the camera (front-face); clockwise ones face away (back-face). Setting `cullMode: 'back'` (the default) lets the GPU skip ~50% of fragments for free! Use `cullMode: 'none'` for thin double-sided surfaces like leaves, cloth, or flat planes.

## 3. Depth Buffers, Z-Fighting & Why `gpujs` Uses Reverse-Z `[1, 0]`

When two objects overlap on screen, how does the GPU know the coffee mug is in front of the wall even if the wall was drawn *after* the mug?
It maintains a **Depth Buffer (Z-Buffer)** — an extra grayscale image storing the depth of the closest pixel drawn so far at every `(x, y)`.

### The Classic Problem: Z-Fighting
Because perspective projection involves `1 / z`, depth values are **non-linear**: almost all precision gets bunched up near the camera (`near`), starving distant geometry (`far`).
In traditional WebGL (`[-1, 1]` or `[0, 1]` standard Z):
- Near plane maps to `0.0` (where IEEE-754 floating-point numbers have **enormous** exponent density!).
- Far plane maps to `1.0` (where floating-point gaps are **thousands of times coarser**!).

The two non-linearities **work against each other**, wasting 99% of your depth bits right next to your nose while two distant walls 500 meters away round to the exact same float and flicker violently (**Z-Fighting**)!

### The Modern Solution: Reverse-Z (`[1, 0]` + `Depth32Float`)

Flip the mapping! Map **`near → 1.0`** and **`far → 0.0`**, clear depth to `0.0`, and keep pixels whose depth is **`GreaterEqual`** (`>=`):

```text
  Standard Z [0 -> 1] (Bad)                  Reverse-Z [1 -> 0] in gpujs (Optimal)
  Near = 0.0  (dense float + dense 1/z)      Near = 1.0  (coarse float cancels dense 1/z)
  Far  = 1.0  (coarse float + coarse 1/z)    Far  = 0.0  (dense float rescues coarse 1/z!)
  ==> Terrible precision at distance!        ==> Nearly uniform precision from 0.05 to 50,000+!
```

Now the dense IEEE-754 exponent distribution around `0.0` **cancels out** the `1 / z` compression at large distances! With 32-bit `Depth32Float`, `PerspectiveCamera` defaults to `near = 0.05` and `far = 50_000` (a **1,000,000 : 1** depth ratio) with virtually zero Z-fighting.

::: warning Why WebGL2 Cannot Do True Reverse-Z Easily
Classic WebGL2 uses OpenGL's `[-1, 1]` clip space by default, where `0.0` sits awkwardly in the middle instead of at the far plane. That is why `gpujs` keeps `mojing-core` 100% pure Reverse-Z `[1, 0]` for WebGPU/Native, and strictly isolates OpenGL `[-1, 1]` projection matrices inside `packages/gpujs/src/backends/webgl2/math.ts`.
:::

## 4. Minimal Code Example & Source Map

```ts
import { Geometry, Mesh, PbrMaterial } from '@gpujs-org/core';

// Build a custom single triangle directly from typed arrays; gpujs auto-interleaves to 48 B/vertex
const tri = Geometry.fromAttributes({
  position: new Float32Array([
    0, 1, 0,   // top
    -1, 0, 0,  // bottom-left (counter-clockwise winding = front-facing +Z)
    1, 0, 0,   // bottom-right
  ]),
  index: new Uint16Array([0, 1, 2]),
});

const mesh = new Mesh(tri, new PbrMaterial({ cullMode: 'none' }));
```

- **Where this lives in the repo**:
  - 48-byte interleaved vertex builders: `packages/gpujs/src/geometry/index.ts` & `crates/mojing-core/src/geometry/mod.rs`
  - Reverse-Z projection matrices: `crates/mojing-core/src/math/mod.rs`
  - Isolated WebGL2 `[-1, 1]` matrices: `packages/gpujs/src/backends/webgl2/math.ts`

## Key Terms Glossary

| Term | Plain Meaning |
| :--- | :--- |
| **Interleaved Vertex** | Packing position, normal, UV, and tangent side-by-side per vertex for fast GPU cache reads. |
| **Rasterizer** | Fixed-function GPU hardware turning triangle corners into candidate screen pixels (fragments). |
| **Back-Face Culling** | Skipping triangles facing away from the camera to halve shading cost on solid objects. |
| **Z-Fighting** | Flickering stripes when two overlapping surfaces round to the same depth buffer value. |
| **Reverse-Z `[1, 0]`** | Mapping `near → 1.0` and `far → 0.0` in `Depth32Float` for uniform floating-point precision across vast worlds. |

## Next Steps Unlocked
- Continue to **[Lighting, PBR Materials & HDR Post-Processing](/fundamentals/lighting-pbr-and-hdr)**
- You can now comfortably read: [Geometry, Materials & Textures](/concepts/geometry-materials-textures) · [Coordinates & Reverse-Z](/concepts/coordinates-reverse-z) · [wgpu Resource Model & Reverse-Z Briefing](/briefings/wgpu-and-reverse-z)
