# Coordinates & Reverse-Z Depth

Understanding `gpujs`'s coordinate conventions and depth buffer layout ensures your cameras, imported glTF assets, procedural geometry, and custom WGSL shaders align predictably without visual artifacts.

## Right-Handed Y-Up Coordinate System

`gpujs` uses the standard **Right-Handed, Y-Up** world and local coordinate system—matching **glTF 2.0** and **Three.js**:

- **`+X`** points right
- **`+Y`** points up
- **`+Z`** points out of the screen toward the viewer
- **Forward** for cameras and `lookAt()` is local **`-Z`**
- **Triangle winding** for front faces is **counter-clockwise (CCW)**
- **Texture UV origin** `(0, 0)` is top-left (matching WebGPU and glTF 2.0)

```text
        +Y (Up)
         |
         |
         +------ +X (Right)
        /
      +Z (Toward viewer; camera looks down -Z)
```

![Left-Handed vs Right-Handed Y-Up Coordinate System](/images/coordinate-system.jpg)

*Left-Handed vs Right-Handed coordinate systems: `gpujs` adopts the **Right-Handed Y-Up** convention shown on the right (`+X` right, `+Y` up, `+Z` out of the screen).*

Because glTF 2.0 uses the exact same right-handed Y-up convention, models loaded with `scene.loadGLB()` require zero handedness flipping or axis swapping.

## Why Reverse-Z (`[1, 0]` `Depth32Float`)?

WebGPU's Normalized Device Coordinates (NDC) map clip-space depth to `[0, 1]` rather than OpenGL's `[-1, 1]`. With a **standard** projection (`near -> 0.0`, `far -> 1.0`), almost all of the `1/z` hyperbolic depth distribution piles up near `1.0`—precisely where IEEE-754 32-bit floats (`f32`) have the **fewest** distinct mantissa values. The result in large scenes is severe **Z-fighting** on distant surfaces unless you pull `near` awkwardly far out.

`gpujs` flips the depth mapping to **Reverse-Z** on a **`Depth32Float`** attachment:

| Convention | Near Plane NDC Z | Far Plane NDC Z | Depth Clear Value | Depth Compare Op |
| --- | --- | --- | --- | --- |
| Standard WebGPU | `0.0` | `1.0` | `1.0` | `Less` |
| **`gpujs` Reverse-Z** | **`1.0`** | **`0.0`** | **`0.0`** | **`Greater` / `GreaterEqual`** |

With Reverse-Z, the dense floating-point exponents near `0.0` cancel out the `1/z` perspective compression near the far plane. Depth precision remains nearly uniform across **six orders of magnitude**—allowing `PerspectiveCamera` to default to `near = 0.05` and `far = 50_000` (a `1,000,000 : 1` ratio) with virtually zero Z-fighting across architectural, geospatial, and planetary scales.

::: info Custom WGSL Shaders & Reverse-Z
`frame.proj` and `frame.view_proj` in `@group(0) @binding(0)` already embed the Reverse-Z projection matrix. When authoring a `'raw'` [CustomShaderMaterial](/tutorials/custom-wgsl), multiplying by `frame.view_proj` automatically produces Reverse-Z clip positions compatible with the engine's depth buffer—no manual depth remapping is needed.
:::

::: tip Further Reading
For the underlying floating-point proof and `wgpu` pipeline configuration, see the [wgpu Resource Model & Reverse-Z briefing](/briefings/wgpu-and-reverse-z).
:::

## Cameras

Both camera classes inherit from `Camera`, which provides reactive `position` (`Vec3`), `quaternion` (`Quat`), `rotation` (`Euler`), `layers` (32-bit bitmask, default `1`), `lookAt(target, up?)`, `screenPointToRay(x, y, viewportWidth, viewportHeight)`, and `dispose()`.

### `PerspectiveCamera`

```ts
import { PerspectiveCamera } from '@gpujs-org/core';

// Constructor defaults: fovDeg = 50, aspect = 1, near = 0.05, far = 50_000
const camera = new PerspectiveCamera(45, 16 / 9, 0.05, 50_000);
camera.position.set(0, 4, 12);
camera.lookAt([0, 0, 0]);
```

- **Reactive properties**: Updating `camera.fov`, `camera.aspect`, `camera.near`, `camera.far`, `camera.layers`, `camera.position`, `camera.quaternion`, or `camera.rotation` automatically flags the camera dirty and emits a compact 64-byte `UPDATE_CAMERA` command on the next render.
- **Automatic aspect sync**: Whenever `renderer.render(scene, camera)` runs on a `PerspectiveCamera`, `gpujs` automatically updates `camera.aspect` to match `renderer.pixelWidth / renderer.pixelHeight` when the canvas resizes.
- **Near plane rule**: Keep `near > 0` (e.g. `0.05` or `0.1`). Even with Reverse-Z, `near` must remain strictly positive.

### `OrthographicCamera`

Use `OrthographicCamera` for CAD/BIM blueprints, isometric views, 2D overlays, or distortion-free technical inspections:

```ts
import { OrthographicCamera } from '@gpujs-org/core';

// Constructor defaults: left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 1000
const halfHeight = 10;
const aspect = renderer.pixelWidth / renderer.pixelHeight;
const ortho = new OrthographicCamera(
  -halfHeight * aspect,
  halfHeight * aspect,
  halfHeight,
  -halfHeight,
  0.1,
  500,
);
ortho.position.set(15, 15, 15);
ortho.lookAt([0, 0, 0]);

// Update frustum edges atomically on viewport resize:
function resizeOrtho(width: number, height: number) {
  const a = width / Math.max(height, 1);
  ortho.setBounds(-halfHeight * a, halfHeight * a, halfHeight, -halfHeight);
}
```

### Visibility Layers (`layers`)

Both `ObjectNode` (including `Mesh`), `InstancedPool`, and `Camera` expose a 32-bit unsigned `layers` bitmask (default `1`, i.e. bit `0`). An object is rendered by a camera only when `(node.layers & camera.layers) !== 0`:

```ts
// Put helper gizmos on layer 1 (bit 1 = 0b10)
gizmoMesh.layers = 1 << 1;

// Main camera sees layer 0 only (default = 1)
mainCamera.layers = 1 << 0;

// Inspector camera sees both layer 0 and layer 1
inspectorCamera.layers = (1 << 0) | (1 << 1);
```

## Screen-to-World Ray Unprojection

Every `Camera` implements `screenPointToRay(x, y, viewportWidth, viewportHeight)` using top-left viewport coordinates (`x` in `[0, viewportWidth]`, `y` in `[0, viewportHeight]`):

```ts
const rect = canvas.getBoundingClientRect();
const ray = camera.screenPointToRay(
  event.clientX - rect.left,
  event.clientY - rect.top,
  rect.width,
  rect.height,
);
const hits = scene.raycast(ray);
```

See [Dual-Track Picking (BVH + GPU)](/tutorials/dual-picking) for full raycasting and GPU picking workflows.
