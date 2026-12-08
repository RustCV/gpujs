# Quick Start (5 Min)

In this walkthrough, you will render a rotating metallic-roughness PBR cube casting soft Reverse-Z PCF shadows onto a ground plane, complete with damped `OrbitControls` and structured WebGPU error handling.

> Prefer to explore live first? Open the [PBR & HDR Showcase in the Live Playground](https://gpujs.org/playground/?demo=pbr).

## 1. Create the HTML Canvas

Make sure your `<canvas>` has an explicit CSS size—`WebGPURenderer` automatically tracks its bounding box with `ResizeObserver` and scales the backing swapchain by `devicePixelRatio` (clamped to `maxDevicePixelRatio`, default `2`).

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>gpujs Quick Start</title>
    <style>
      html, body, #app {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #0b0e16;
      }
    </style>
  </head>
  <body>
    <canvas id="app"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

## 2. Initialize the Renderer, Scene, and Camera

Create `src/main.ts`. Every `gpujs` application starts by awaiting `WebGPURenderer.create(canvas)`, then building a `Scene`, `PerspectiveCamera`, lights, and meshes:

```ts
import {
  BoxGeometry,
  DirectionalLight,
  GpuJsError,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

async function main() {
  const canvas = document.querySelector<HTMLCanvasElement>('#app')!;

  // 1. Initialize renderer (uses WebGPU when available; lazy-loads 28 KB WebGL2 fallback on mobile/legacy browsers)
  const renderer = await WebGPURenderer.create(canvas, {
    autoResize: true,
    maxDevicePixelRatio: 2,
    msaa: 4,
    toneMapping: 'aces',
    exposure: 1.0,
    bloom: { enabled: true, threshold: 1.0, intensity: 0.3 },
    // Default: backend: 'auto', fallback: 'webgl2' (set fallback: 'none' for strict WebGPU-only)
  });
  console.log(`Initialized gpujs on ${renderer.backend} backend`);

  // 2. Create the scene and set a linear RGB background color
  const scene = new Scene();
  scene.background = [0.05, 0.06, 0.09, 1.0];

  // 3. Configure a Reverse-Z PerspectiveCamera (default near=0.05, far=50_000)
  const camera = new PerspectiveCamera(
    50,
    renderer.pixelWidth / renderer.pixelHeight,
    0.05,
    1000,
  );
  camera.position.set(3.2, 2.4, 4.2);
  camera.lookAt([0, 0.5, 0]);

  // 4. Attach damped mouse/touch OrbitControls
  const controls = new OrbitControls(camera, canvas, {
    target: [0, 0.5, 0],
    enableDamping: true,
    minDistance: 1.5,
    maxDistance: 30,
  });

  // 5. Add a shadow-casting directional sun light
  const sun = new DirectionalLight({
    direction: [0.6, 0.85, 0.45],
    color: [1.0, 0.97, 0.92],
    intensity: 3.0,
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -8, right: 8, bottom: -8, top: 8, near: 0.5, far: 30 },
  });
  scene.add(sun);

  // 6. Create a metallic-roughness PBR cube
  const cubeGeo = BoxGeometry.create(1.1, 1.1, 1.1);
  const cubeMat = new PbrMaterial({
    baseColor: [0.22, 0.58, 0.95, 1.0],
    metallic: 0.25,
    roughness: 0.28,
  });
  const cube = new Mesh(cubeGeo, cubeMat);
  cube.position.set(0, 0.85, 0);
  cube.castShadow = true;
  cube.receiveShadow = true;
  scene.add(cube);

  // 7. Create a ground plane to catch soft PCF shadows
  const groundGeo = PlaneGeometry.create(14, 14);
  const groundMat = new PbrMaterial({
    baseColor: [0.16, 0.18, 0.22, 1.0],
    metallic: 0.0,
    roughness: 0.85,
  });
  const ground = new Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2; // PlaneGeometry faces +Z; rotate to face +Y
  ground.castShadow = false;
  ground.receiveShadow = true;
  scene.add(ground);

  // 8. Run the built-in requestAnimationFrame loop (dt is clamped to <= 0.1s)
  renderer.setAnimationLoop((dt, elapsed) => {
    cube.rotateY(dt * 0.85);
    cube.rotation.x = Math.sin(elapsed * 0.9) * 0.25;
    controls.update(dt);
    renderer.render(scene, camera);
  });

  // Optional: listen for GPU device loss
  renderer.onDeviceLost((err) => {
    console.error('WebGPU device lost:', err.code, err.message);
  });
}

main().catch((err) => {
  if (err instanceof GpuJsError && err.code === 'WEBGPU_UNAVAILABLE') {
    document.body.innerHTML =
      '<p style="color:#fff;padding:2rem;font-family:sans-serif">WebGPU is not supported in this browser.</p>';
  } else {
    console.error(err);
  }
});
```

## What Just Happened?

1. **Zero manual matrix math**: Calling `cube.rotateY(dt * 0.85)` mutates a reactive `Euler`, which updates `cube.quaternion` and flips a single dirty bit. `renderer.render(scene, camera)` batches every dirty change into one binary command buffer and sends it across WASM FFI once.
2. **Automatic aspect synchronization**: When the browser window resizes, `ResizeObserver` updates the swapchain and `renderer.render()` keeps `camera.aspect` synchronized automatically.
3. **Full HDR pipeline out of the box**: Shadows (`2048×2048` Reverse-Z PCF), 4× MSAA HDR shading, physical Mipmap Bloom, and ACES Filmic tone mapping run automatically inside the 5-pass Render Graph.
4. **Deterministic cleanup**: When tearing down a component (for example in React/Vue), call `controls.dispose()`, `cube.dispose()`, `cubeGeo.dispose()`, `cubeMat.dispose()`, and `renderer.dispose()` to immediately release GPU memory and DOM listeners.

## Where to Go Next

- Understand `gpujs`'s coordinate system and Reverse-Z depth precision in [Coordinates & Reverse-Z](/concepts/coordinates-reverse-z).
- Learn how automatic mobile fallback works in [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility).
- Load PBR `.glb` models and Radiance `.hdr` lighting in [Loading glTF 2.0 & HDR](/tutorials/gltf-and-hdr).
- Scale to 100,000+ GPU-culled instances in [100k GPU-Driven Instancing](/tutorials/instancing-100k).
