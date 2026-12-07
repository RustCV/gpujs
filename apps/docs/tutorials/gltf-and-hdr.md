# Loading glTF 2.0 (`.glb`) & HDR Environments

`gpujs` decodes binary glTF 2.0 (`.glb`) models and Radiance `.hdr` environments directly inside the Rust/WASM core—avoiding large JavaScript typed-array allocations and GC pauses during scene loading.

> Try it live with drag-and-drop `.glb` and `.hdr` support in [Playground Demo 1: PBR & HDR Showcase](https://gpujs.org/playground/?demo=pbr).

## Loading a `.glb` Model and `.hdr` Environment

Always await `WebGPURenderer.create(canvas)` **before** calling `scene.loadGLB()` or `scene.setEnvironmentHDR()`, because both methods stream decoded textures, geometries, and IBL cubemaps straight to the active WebGPU device.

```ts
import {
  DirectionalLight,
  OrbitControls,
  PerspectiveCamera,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#app')!;
const renderer = await WebGPURenderer.create(canvas, {
  msaa: 4,
  toneMapping: 'aces',
  exposure: 1.0,
});

const scene = new Scene();

// 1. Load a Radiance .hdr environment and generate GPU Compute IBL cubemaps
await scene.setEnvironmentHDR('/assets/studio.hdr');
scene.background = { type: 'skybox', blur: 0.25, intensity: 1.0 };
scene.environmentIntensity = 1.1;

// 2. Add a key directional light for crisp shadows alongside IBL
scene.add(
  new DirectionalLight({
    direction: [0.5, 0.85, 0.45],
    intensity: 2.2,
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -6, right: 6, bottom: -6, top: 6, near: 0.2, far: 25 },
  }),
);

// 3. Load a glTF 2.0 .glb model directly in Rust (automatically added to `scene`)
const modelRoot = await scene.loadGLB('/assets/DamagedHelmet.glb');
modelRoot.position.set(0, 1.0, 0);

const camera = new PerspectiveCamera(45, renderer.pixelWidth / renderer.pixelHeight);
camera.position.set(0, 1.2, 3.6);
camera.lookAt([0, 1.0, 0]);

const controls = new OrbitControls(camera, canvas, {
  target: [0, 1.0, 0],
  minDistance: 1.2,
  maxDistance: 20,
});

renderer.setAnimationLoop((dt) => {
  controls.update(dt);
  renderer.render(scene, camera);
});
```

## Querying & Animating Imported Subtrees with `findByName()`

When `scene.loadGLB()` parses a `.glb` file in Rust, it uploads all vertex buffers, PBR materials, and embedded textures directly to WebGPU and returns a lightweight tree of JavaScript `ObjectNode` handles mirroring the original glTF node hierarchy and names.

Use `findByName()` to locate named parts and animate them natively:

```ts
const turret = modelRoot.findByName('Turret_Pivot');
const visor = modelRoot.findByName('Visor_Glass');

if (visor) {
  visor.visible = true;
}

renderer.setAnimationLoop((dt) => {
  if (turret) {
    turret.rotateY(dt * 0.6);
  }
  controls.update(dt);
  renderer.render(scene, camera);
});
```

To inspect every imported node name in a model, walk the returned subtree with `traverse()`:

```ts
modelRoot.traverse((node) => {
  if (node.name) {
    console.log('Node:', node.name, 'id:', node.id);
  }
});
```

## Drag-and-Drop Local `.glb` & `.hdr` Files

Both `scene.loadGLB()` and `scene.setEnvironmentHDR()` accept a URL `string`, an `ArrayBuffer`, or a `Uint8Array`. That makes local drag-and-drop viewers trivial—no `URL.createObjectURL` boilerplate needed:

```ts
import { GpuJsError, type ObjectNode } from '@gpujs-org/core';

let currentModel: ObjectNode | null = modelRoot;

canvas.addEventListener('dragover', (e) => {
  e.preventDefault();
});

canvas.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (!file) return;

  const lower = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();

  try {
    if (lower.endsWith('.glb')) {
      // Dispose the previously dropped model cleanly before loading the new one
      currentModel?.dispose();
      currentModel = await scene.loadGLB(buffer);
      controls.setTarget(0, 0, 0);
    } else if (lower.endsWith('.hdr')) {
      await scene.setEnvironmentHDR(buffer);
      scene.background = { type: 'skybox', blur: 0.25, intensity: 1.0 };
    }
  } catch (err) {
    if (err instanceof GpuJsError && err.code === 'ASSET_DECODE_ERROR') {
      console.error('Failed to decode dropped asset:', err.message);
    } else {
      throw err;
    }
  }
});
```

## Rotating Environment Lighting at Zero Cost

To let users spin the studio lighting around a product without moving the camera or regenerating IBL cubemaps, update `scene.environmentRotation` (in radians):

```ts
// Smoothly rotate both specular/diffuse IBL and the skybox background together
scene.environmentRotation = (angleDeg * Math.PI) / 180;
scene.environmentIntensity = 1.25;
```

## Next Step

Ready to scale from a single hero model to 100,000+ GPU-culled objects? Continue to [100k GPU-Driven Instancing](/tutorials/instancing-100k).
