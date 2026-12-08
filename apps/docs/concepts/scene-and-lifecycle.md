# Scene Graph, Render Loop & Lifecycle

`gpujs` separates lightweight scene authoring in TypeScript from heavy hierarchical transform math and GPU resource ownership in Rust.

## Scene Hierarchy: `Scene`, `ObjectNode`, and `Mesh`

Every renderable world is rooted at a `Scene`, which itself extends `ObjectNode`:

- **`ObjectNode`**: Base hierarchical node with local transforms (`position`, `quaternion`, `rotation`, `scale`), `parent`, `children`, `name`, `visible`, `layers`, `add()`, `remove()`, `traverse()`, `findByName()`, `rotateX/Y/Z()`, `lookAt()`, and `dispose()`.
- **`Mesh` (extends `ObjectNode`)**: Attaches a `Geometry` and a `Material` (`BasicMaterial`, `PbrMaterial`, or `CustomShaderMaterial`) plus `castShadow` and `receiveShadow` toggles (both default `true`).
- **`Scene` (extends `ObjectNode`)**: Holds scene nodes, analytic `lights`, GPU-driven `instancedPools`, `background`, `environmentIntensity`, `environmentRotation`, and async loaders (`loadGLB()`, `setEnvironmentHDR()`, `createInstancedPool()`, `raycast()`).

### Parent-Child Transforms & Cycle Protection

World matrices are computed entirely in Rust using topologically ordered traversal inside `mojing-core`—JavaScript only sends compact local TRS tuples (`44` bytes per dirty node).

```ts
import { BoxGeometry, Mesh, ObjectNode, PbrMaterial, Scene } from '@gpujs-org/core';

const scene = new Scene();
const pivot = new ObjectNode();
pivot.name = 'turntable';
pivot.position.set(0, 1, 0);

const arm = new Mesh(BoxGeometry.create(2, 0.2, 0.2), new PbrMaterial({ baseColor: [0.8, 0.3, 0.2] }));
arm.position.set(1, 0, 0);

pivot.add(arm);
scene.add(pivot);

// Rotating `pivot` orbits `arm` around (0, 1, 0) in Rust automatically:
pivot.rotateY(0.02);
```

`ObjectNode.add()` walks the ancestor chain to enforce a strict forest/DAG: attempting to parent a node to itself or one of its own descendants throws `GpuJsError` with code `'CYCLE_DETECTED'`.

> See multi-level hierarchical transforms live in the [Scene Graph Hierarchy Demo](https://gpujs.org/playground/?demo=hierarchy).

## Reactive Math Primitives (`Vec3`, `Quat`, `Euler`)

Every `ObjectNode`, `Camera`, and `Light` exposes reactive math instances:

- **`Vec3`**: Mutating `.x`, `.y`, `.z`, `.set(x, y, z)`, or `.copy(other)` triggers the owner's dirty flag automatically.
- **`Euler`**: Intrinsic **XYZ** angles in radians. Mutating `node.rotation.x/y/z` or `.set(x, y, z)` immediately synchronizes `node.quaternion` via `setFromEulerXYZ()` and marks the transform dirty.
- **`Quat`**: Unit quaternion `(x, y, z, w)`. Use `set(x, y, z, w)` (auto-normalizes), `setFromEulerXYZ(x, y, z)`, or `setFromLookAt(eye, target, up)`.

::: tip Use `.set()` Instead of Direct Quaternion Fields
`Vec3` and `Euler` track per-component property assignments (`pos.x = 1`), while `Quat` exposes public numeric fields and triggers its dirty callback through `quat.set(...)`, `quat.setFromEulerXYZ(...)`, `quat.setFromLookAt(...)`, or `node.lookAt(...)`. Always use those methods when updating `quaternion` directly.
:::

## Batched Binary Command Buffer (1 FFI Call / Frame)

Crossing the JS↔WASM boundary once per object per frame is expensive. Instead, `WebGPURenderer` accumulates every dirty node, material, light, camera, render config, and pool state change into a 4-byte-aligned little-endian `CommandEncoder` buffer, then flushes the entire batch inside `renderer.render(scene, camera)` with a **single** `wasm.submit_commands(bytes)` call followed by `wasm.render(...)`.

Unmodified nodes emit **zero bytes** on subsequent frames.

## Render Loop & Sizing

### `setAnimationLoop()`

`WebGPURenderer.setAnimationLoop(cb)` wraps `requestAnimationFrame` with two safeguards:

1. **Delta-time clamping**: `dt` (seconds) is clamped to `<= 0.1` so switching browser tabs never causes physics or orbital animations to explode on return.
2. **Smoothed telemetry**: Tracks exponentially smoothed `fps` and `cpuFrameTimeMs`, readable via `renderer.getFrameStats()`.

```ts
renderer.setAnimationLoop((dt, elapsed) => {
  controls.update(dt);
  pivot.rotateY(dt * 0.5);
  renderer.render(scene, camera);
});

// Pause or stop the loop:
renderer.setAnimationLoop(null);
```

### Automatic & Manual Resize

With `autoResize: true` (the default), `WebGPURenderer` attaches a `ResizeObserver` to the canvas and calls `renderer.setSize(cssWidth, cssHeight)` automatically, scaling by `Math.min(window.devicePixelRatio, maxDevicePixelRatio)`. For custom DPR policies, pass `autoResize: false` to `WebGPURenderer.create()` and call `renderer.setSize(width, height, customDpr)` manually.

## Multi-Scene Isolation

A single `WebGPURenderer` can render multiple independent `Scene` instances—for example switching tabs, rendering a mini-map, or toggling between interactive scenes:

```ts
let activeScene = sceneA;

renderer.setAnimationLoop((dt) => {
  renderer.render(activeScene, camera);
});
```

When `renderer.render(sceneB, camera)` is called after `sceneA`, the renderer automatically hides `sceneA`'s root subtree, disables `sceneA`'s lights, hides `sceneA`'s instanced pools, and restores `sceneB`'s nodes, background, environment parameters, lights, and pools in the same command batch.

## Resource Lifetime: `dispose()` & `FinalizationRegistry`

WebGPU GPU buffers and textures are not directly visible to JavaScript's garbage collector. `gpujs` provides a **two-layer GPU memory safety model**:

1. **Deterministic `.dispose()` (Recommended)**: Every GPU-backed object—`Geometry`, `Texture`, `BasicMaterial`, `PbrMaterial`, `CustomShaderMaterial`, `Light`, `ObjectNode`, `Camera`, `InstancedPool`, `OrbitControls`, and `WebGPURenderer`—provides an idempotent `.dispose()` method. Calling `.dispose()` immediately enqueues the corresponding `DESTROY_*` command (`DESTROY_GEOMETRY`, `DESTROY_TEXTURE`, `DESTROY_MATERIAL`, etc.) to reclaim VRAM on the next flush.
2. **`FinalizationRegistry` Safety Net**: When a resource is first synced to a renderer, `WebGPURenderer` registers it in a `FinalizationRegistry` so even forgotten objects enqueue their `DESTROY_*` opcode when collected by the JS GC.

```ts
// Clean teardown inside a SPA unmount hook (React useEffect / Vue onUnmounted)
function teardown() {
  renderer.setAnimationLoop(null);
  controls.dispose();
  mesh.dispose();
  geometry.dispose();
  material.dispose();
  texture.dispose();
  camera.dispose();
  renderer.dispose(); // Stops ResizeObserver and destroys the entire WebGPU engine
}
```

::: warning Accessing Disposed Handles
Using a disposed `Geometry`, `Texture`, `Material`, `Camera`, `InstancedPool`, or `WebGPURenderer` throws a structured `GpuJsError` with code `'INVALID_HANDLE'`.
:::
