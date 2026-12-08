---
layout: home

hero:
  name: gpujs
  text: GPU-Driven 3D Engine for WebGPU & Mobile
  tagline: Rust + wgpu performance with a zero-dependency TypeScript SDK, Reverse-Z precision, 100k+ GPU-culled instancing, HDR PBR, and an isolated 28 KB lazy WebGL2 fallback for mobile devices.
  image:
    src: /favicon.svg
    alt: gpujs logo
  actions:
    - theme: brand
      text: Getting Started →
      link: /guide/quick-start
    - theme: alt
      text: API Reference
      link: /reference/api
    - theme: alt
      text: Live Playground
      link: https://gpujs.org/playground/?demo=pbr

features:
  - icon: ⚡
    title: 100k+ GPU-Driven Instancing
    details: Zero-copy WASM linear memory views with compact 48-byte TRS layout (4.8 MB/frame vs 6.4 MB/frame for Mat4), compute frustum culling (70% culled in real workloads), and indirect draws.
  - icon: 🦀
    title: Rust + wgpu Core + Isolated WebGL2 Fallback
    details: Shared Rust SIMD128 WASM core (328.7 KB Brotli-11 / 418.7 KB gzip-9) with zero runtime deps, plus an isolated 28.2 KB gzip lazy WebGL2 backend (0 KB downloaded on WebGPU browsers; skips .wasm on mobile fallback).
  - icon: 🎨
    title: HDR Render Graph, PBR & Post-FX
    details: Declarative 5-pass HDR pipeline featuring glTF 2.0 Metallic-Roughness PBR, Compute IBL, Reverse-Z PCF soft shadows, dynamic 4× MSAA, 6-level Karis Bloom, and ACES / AgX tone mapping.
  - icon: 🔭
    title: Reverse-Z Depth Precision
    details: Right-handed Y-up coordinate space paired with Reverse-Z [1, 0] Depth32Float eliminates Z-fighting across vast 0.05 to 50,000+ unit worlds out of the box.
  - icon: 🎯
    title: Dual-Track Picking (BVH + GPU)
    details: Choose synchronous Rust SAH BVH raycasting (< 0.5 ms on 50k triangles) for exact surface geometry or O(1) GPU ID-Buffer picking and marquee box selection for 100k+ instances.
  - icon: 🧩
    title: Dual-Mode Custom WGSL Shaders
    details: Write full Raw WGSL pipelines or drop lightweight vertex/fragment PBR-Hook functions straight into the engine's lighting, IBL, and displaced shadow pipelines with non-destructive validation.
---

## Install in Seconds

::: code-group
```bash [npm]
npm install @gpujs-org/core
```
```bash [pnpm]
pnpm add @gpujs-org/core
```
```bash [bun]
bun add @gpujs-org/core
```
:::

## First PBR Scene in 20 Lines

```ts
import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#app')!;
const renderer = await WebGPURenderer.create(canvas, { msaa: 4, toneMapping: 'aces' });
const scene = new Scene();
const camera = new PerspectiveCamera(50, canvas.clientWidth / canvas.clientHeight, 0.05, 50_000);
camera.position.set(3, 2.5, 4);

const controls = new OrbitControls(camera, canvas, { target: [0, 0.5, 0] });
const cube = new Mesh(
  BoxGeometry.create(1, 1, 1),
  new PbrMaterial({ baseColor: [0.9, 0.65, 0.25, 1], metallic: 0.85, roughness: 0.25 }),
);
cube.position.y = 0.5;
scene.add(cube, new DirectionalLight({ direction: [4, 7, 5], intensity: 3.0, castShadow: true }));

renderer.setAnimationLoop((dt) => {
  cube.rotateY(dt * 0.8);
  controls.update(dt);
  renderer.render(scene, camera);
});
```

- **New to 3D graphics?** Start with our 6-lesson **[3D Fundamentals (Zero to One)](/fundamentals/01-3d-math-and-transforms)** curriculum to understand 3D math, Reverse-Z, PBR, GPU-driven culling, BVH/ID picking, and how `gpujs` was architected from scratch.
- Follow the [5-Minute Quick Start](/guide/quick-start) to build a full PBR scene with Reverse-Z soft shadows and interactive camera controls.
- Launch the [Live Playground (PBR Showcase)](https://gpujs.org/playground/?demo=pbr) or [100k Instancing Benchmark](https://gpujs.org/playground/?demo=benchmark) right in your browser.
- Dive into [Core Concepts](/concepts/coordinates-reverse-z), [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility), and [Engine Architecture](/reference/architecture).
