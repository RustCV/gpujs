# 100k GPU-Driven Instancing

Drawing 100,000 objects with individual scene-graph nodes bottlenecks both the JavaScript main thread and WebGPU draw-call submission. `gpujs` solves this with **`InstancedPool`**: a zero-copy WASM-backed object pool paired with a GPU compute shader that expands transforms, frustum-culls every instance against the camera's 6 planes, and writes a single `drawIndexedIndirect` command.

> Explore live 100k GPU-driven instancing and frustum-culling visualization in:
> - [Playground Demo 2: 100k GPU-Driven Instancing](https://gpujs.org/playground/?demo=instancing)
> - [Playground Demo 3: 100k Performance Benchmark](https://gpujs.org/playground/?demo=benchmark)

## Creating an `InstancedPool`

Create a pool through `scene.createInstancedPool(options)` after `WebGPURenderer.create(canvas)`:

```ts
import {
  BoxGeometry,
  PbrMaterial,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const INSTANCE_COUNT = 100_000;

const geometry = BoxGeometry.create(0.7, 0.7, 0.7);
const material = new PbrMaterial({
  baseColor: [1, 1, 1, 1], // Multiplied by each instance's linear RGBA color
  metallic: 0.35,
  roughness: 0.4,
});

const pool = scene.createInstancedPool({
  geometry,
  material,
  capacity: INSTANCE_COUNT,
  transformMode: 'trs', // Recommended default: 48 B/instance vs 64 B for 'mat4'
  gpuCulling: true,     // Compute frustum culling + indirect draw compaction
});

pool.setCount(INSTANCE_COUNT);
```

## `'trs'` (48 B) vs `'mat4'` (64 B) Transform Modes

| Mode | Float Stride | Bytes / Instance | 100k Bandwidth / Frame | Notes |
| --- | --- | --- | --- | --- |
| **`'trs'`** (default) | `12` floats | `48 B` | **`4.8 MB/frame`** | `[px, py, pz, pad, qx, qy, qz, qw, sx, sy, sz, pad]`. The GPU compute shader expands TRS → `mat4x4` in parallel—eliminating CPU `Matrix4.compose()` cost and saving 25% upload bandwidth. |
| `'mat4'` | `16` floats | `64 B` | `6.4 MB/frame` | Full column-major 4×4 matrix per instance. Use when instances already have pre-composed shear/skew matrices from an external physics or CAD engine. |

## Zero-Copy Writes: `writeTransforms()`, `writeColors()`, `writeUserData()`

Instead of allocating temporary JS arrays and copying them across WASM FFI, `writeTransforms()`, `writeColors()`, and `writeUserData()` hand your callback a live `Float32Array` view pointing **directly into `WebAssembly.Memory.buffer`** and automatically mark the modified slice dirty for incremental GPU upload:

```ts
const grid = Math.ceil(Math.cbrt(INSTANCE_COUNT));
const spacing = 1.6;
const half = (grid * spacing) * 0.5;

// 1. Write 100,000 TRS transforms directly into WASM linear memory
pool.writeTransforms((buf, count, stride) => {
  for (let i = 0; i < count; i++) {
    const ix = i % grid;
    const iy = Math.floor(i / grid) % grid;
    const iz = Math.floor(i / (grid * grid));
    const o = i * stride; // stride === 12 in 'trs' mode

    // Translation (px, py, pz, pad)
    buf[o + 0] = ix * spacing - half;
    buf[o + 1] = iy * spacing - half;
    buf[o + 2] = iz * spacing - half;
    buf[o + 3] = 0;

    // Unit Quaternion (qx, qy, qz, qw)
    buf[o + 4] = 0;
    buf[o + 5] = 0;
    buf[o + 6] = 0;
    buf[o + 7] = 1;

    // Scale (sx, sy, sz, pad)
    buf[o + 8] = 1;
    buf[o + 9] = 1;
    buf[o + 10] = 1;
    buf[o + 11] = 0;
  }
});

// 2. Write 100,000 linear RGBA instance tints (4 floats per instance)
pool.writeColors((buf, count) => {
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    buf[o + 0] = 0.2 + ((i * 73) % 100) / 140;
    buf[o + 1] = 0.35 + ((i * 37) % 100) / 160;
    buf[o + 2] = 0.65 + ((i * 19) % 100) / 250;
    buf[o + 3] = 1.0;
  }
});
```

::: danger Never Retain the `buf` View Outside the Callback
Any subsequent WASM allocation (such as `pool.reserve()`, creating another pool, or calling `scene.loadGLB()`) can invoke `WebAssembly.Memory.grow()`, which **detaches** every previously created `TypedArray` (`buf.buffer.byteLength === 0`). Inside `writeTransforms` / `writeColors` / `writeUserData`, `gpujs` automatically validates the live `memory.buffer` and Rust `Vec` pointer before calling your closure—so always perform writes inside the callback and never cache `buf` in an outer variable.
:::

## Incremental Dirty Uploads (`DirtyMask`) & Per-Instance Visibility

If only a small range of instances moved or changed color (for example, highlighting 50 selected cubes out of 100,000), pass `dirtyStart` and `dirtyCount` so Rust uploads only that exact byte range via `queue.writeBuffer`:

```ts
// Update only instances [500..550) — uploads just 50 * 16 = 800 bytes!
pool.writeColors(
  (buf) => {
    for (let i = 500; i < 550; i++) {
      const o = i * 4;
      buf[o + 0] = 2.0; // Bright HDR highlight
      buf[o + 1] = 0.85;
      buf[o + 2] = 0.15;
      buf[o + 3] = 1.0;
    }
  },
  500,
  50,
);

// Toggle visibility of a single instance (uploads 4 bytes with DirtyMask.FLAGS)
pool.setInstanceVisible(512, false);
```

When you manually trigger a dirty upload range across specific buffers, use `DirtyMask`:

```ts
import { DirtyMask } from '@gpujs-org/core';

// DirtyMask.TRANSFORMS (1) | DirtyMask.COLORS (2) | DirtyMask.USER_DATA (4) | DirtyMask.FLAGS (8) | DirtyMask.ALL (15)
pool.markDirtyRange(0, 1000, DirtyMask.TRANSFORMS | DirtyMask.COLORS);
```

## Dynamic Capacity Growth with `reserve()`

Need to add more instances at runtime without losing existing ones? Call `pool.reserve(newCapacity)`. Rust synchronously grows the staging vectors and GPU storage buffers while preserving `[0..oldCapacity)`, and `InstancedPool` invalidates all cached views so the very next write callback rebinds safely across any `WebAssembly.Memory.grow()`:

```ts
if (nextCount > pool.capacity) {
  pool.reserve(Math.max(nextCount, pool.capacity * 2));
}
pool.setCount(nextCount);
```

## GPU Frustum Culling, Freeze Debug Overlay & Telemetry

When `pool.gpuCulling = true`, `ComputeCullingPass` tests each instance's world bounding sphere against the 6 camera frustum planes in parallel on the GPU and compacts surviving indices into `visible_indices[]` for a single indirect draw call.

In a typical 100,000-cube workload, GPU frustum culling trims **~70%** of off-screen instances (`30,012` drawn vs `100,000` submitted).

You can inspect culling live using two built-in diagnostics on `WebGPURenderer`:

```ts
// 1. Freeze the culling frustum and draw its wireframe wedge while orbiting freely!
renderer.setFreezeCullingFrustum(true);

// 2. Read non-blocking GPU culling & draw-call stats + smoothed FPS / CPU time
const stats = renderer.getFrameStats();
console.log(
  `Visible: ${stats.visibleInstances} / ${stats.totalInstances}`,
  `(${(stats.culledRatio * 100).toFixed(1)}% culled)`,
  `Draw calls: ${stats.drawCalls}`,
  `FPS: ${stats.fps.toFixed(1)}`,
  `CPU: ${stats.cpuFrameTimeMs.toFixed(2)} ms`,
);
```

When a pool is no longer needed, call `pool.dispose()` to immediately release its WASM staging memory and GPU storage/indirect buffers.
