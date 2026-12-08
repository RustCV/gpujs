# API Reference (`@gpujs-org/core` v0.1.1)

Complete public API reference for `@gpujs-org/core`, organized by module. All symbols are exported from the root entry point:

```ts
import { WebGPURenderer, Scene, PerspectiveCamera, ... } from '@gpujs-org/core';
```

---

## Renderer

### `WebGPURenderer`

High-performance WebGPU renderer backed by the Rust/WASM `gpujs-core` engine.

| Static / Property / Method | Signature | Description |
| --- | --- | --- |
| `WebGPURenderer.create` | `(canvas: HTMLCanvasElement, options?: WebGPURendererOptions) => Promise<WebGPURenderer>` | Runs pre-WASM WebGPU probe, initializes Rust/WASM WebGPU (or lazy-loads isolated WebGL2 fallback), configures swapchain, and binds the scene bridge. |
| `backend` | `readonly RendererBackendKind` | Active rendering backend (`'webgpu'` or `'webgl2'`). Inspect `renderer.backend` to adapt UI badges or quality presets. |
| `pixelWidth` | `readonly number` | Current swapchain width in physical pixels (`cssWidth * clampedDpr`). |
| `pixelHeight` | `readonly number` | Current swapchain height in physical pixels (`cssHeight * clampedDpr`). |
| `render` | `(scene: Scene, camera: Camera) => void` | Flushes all dirty commands in one FFI call and renders `scene` from `camera`. |
| `setAnimationLoop` | `(callback: ((dt: number, elapsed: number) => void) \| null) => void` | Starts/stops a `requestAnimationFrame` loop (`dt` clamped `<= 0.1s`) with FPS/CPU telemetry. |
| `setSize` | `(cssWidth: number, cssHeight: number, dpr?: number) => void` | Resizes canvas backing buffer and WebGPU swapchain surface. |
| `setMsaa` | `(samples: 1 \| 4) => void` | Dynamically switches HDR main pass MSAA (`4` or `1`) on the next frame. |
| `setToneMapping` | `(mode: ToneMappingMode) => void` | Sets HDR tone mapping operator (`'aces'`, `'agx'`, or `'none'`). |
| `setExposure` | `(exposure: number) => void` | Sets linear exposure multiplier applied prior to tone mapping (`>= 0`, default `1.0`). |
| `setBloom` | `(options: BloomOptions) => void` | Updates 6-level Karis Mipmap Bloom parameters at runtime. |
| `getRenderConfig` | `() => Readonly<RenderConfigSnapshot>` | Returns current resolved MSAA, tone mapping, exposure, and bloom settings. |
| `compileCustomMaterial` | `(material: CustomShaderMaterial) => Promise<void>` | Asynchronously compiles/validates a custom WGSL material inside a non-destructive error scope. |
| `pick` | `(x: number, y: number, camera?: Camera) => Promise<GpuPickHit \| null>` | O(1) GPU ID-Buffer single-pixel pick at canvas-local CSS `(x, y)`. |
| `pickRect` | `(x: number, y: number, width: number, height: number, camera?: Camera) => Promise<GpuPickId[]>` | O(1) GPU ID-Buffer marquee pick returning deduplicated `{ nodeId, instanceId }[]`. |
| `setFreezeCullingFrustum` | `(enabled: boolean) => void` | Freezes the GPU culling frustum at the current camera pose and draws its debug wireframe. |
| `getFrameStats` | `() => FrameStats` | Returns live non-blocking GPU culling/draw-call counters plus smoothed `fps` and `cpuFrameTimeMs`. |
| `onDeviceLost` | `(callback: (err: GpuJsError) => void) => () => void` | Subscribes to GPU `DEVICE_LOST` notifications; returns an unsubscribe function. |
| `dispose` | `() => void` | Stops loop, disconnects `ResizeObserver`, clears scene bridge, and destroys the engine. Idempotent. |

### Renderer Types

```ts
export type ToneMappingMode = 'aces' | 'agx' | 'none';
export type RendererBackendKind = 'webgpu' | 'webgl2';
export type RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2';
export type RendererFallbackMode = 'webgl2' | 'none';

export interface BloomOptions {
  enabled?: boolean;   // default: true
  threshold?: number;  // default: 1.0
  knee?: number;       // default: 0.5
  intensity?: number;  // default: 0.35
  radius?: number;     // default: 1.0 (clamped [0..4])
}

export interface WebGPURendererOptions {
  autoResize?: boolean;                // default: true
  maxDevicePixelRatio?: number;        // default: 2
  wasmUrl?: string | URL;              // optional custom .wasm binary URL
  msaa?: 1 | 4;                        // default: 4
  toneMapping?: ToneMappingMode;       // default: 'aces'
  exposure?: number;                   // default: 1.0
  bloom?: BloomOptions;
  fallback?: RendererFallbackMode;     // default: 'webgl2' ('none' for strict WebGPU-only)
  backend?: RendererBackendPreference; // default: 'auto' ('webgpu' | 'webgl2' override)
}

export interface RenderConfigSnapshot {
  msaa: 1 | 4;
  toneMapping: ToneMappingMode;
  exposure: number;
  bloom: Required<BloomOptions>;
}

export interface FrameStats {
  totalInstances: number;
  visibleInstances: number;
  culledRatio: number;     // [0..1]
  drawCalls: number;
  cpuFrameTimeMs: number;
  fps: number;
}

export interface GpuPickHit {
  nodeId: number;
  instanceId: number;
  worldPosition: [number, number, number];
}

export interface GpuPickId {
  nodeId: number;
  instanceId: number;
}
```

---

## Scene Graph & Cameras

### `ObjectNode`

Base hierarchical node with reactive local TRS transforms (`position`, `quaternion`, `rotation`, `scale`).

| Property / Method | Signature | Description |
| --- | --- | --- |
| `id` | `readonly number` | Unique monotonic client node ID synchronized with Rust. |
| `name` | `string \| null` | Optional node name (auto-populated for glTF imports). |
| `position` | `readonly Vec3` | Reactive local translation (default `(0, 0, 0)`). |
| `quaternion` | `readonly Quat` | Reactive local unit orientation quaternion (default `(0, 0, 0, 1)`). |
| `rotation` | `readonly Euler` | Reactive intrinsic XYZ Euler angles (radians), synced with `quaternion`. |
| `scale` | `readonly Vec3` | Reactive local scale (default `(1, 1, 1)`). |
| `parent` | `ObjectNode \| null` | Parent node, or `null` if root/detached. |
| `children` | `readonly ObjectNode[]` | Direct child nodes in insertion order. |
| `visible` | `boolean` | Controls whether this node and its subtree are rendered (default `true`). |
| `layers` | `number` | 32-bit unsigned visibility layer mask (default `1`). |
| `disposed` | `boolean` | `true` once `dispose()` has been called. |
| `add` | `(...nodes: ObjectNode[]) => this` | Attaches child nodes; throws `CYCLE_DETECTED` on self/ancestor cycles. |
| `remove` | `(...nodes: ObjectNode[]) => this` | Detaches direct child nodes. |
| `rotateX` / `rotateY` / `rotateZ` | `(rad: number) => this` | Increments local Euler X, Y, or Z angle in radians. |
| `lookAt` | `(target: Vec3 \| [number, number, number], up?: Vec3 \| [number, number, number]) => this` | Orients local `-Z` toward `target` (default `up = [0, 1, 0]`). |
| `findByName` | `(name: string) => ObjectNode \| null` | Depth-first search for the first node matching `name`. |
| `traverse` | `(visitor: (node: ObjectNode) => void) => void` | Pre-order recursive traversal over this subtree. |
| `dispose` | `() => void` | Detaches from parent and enqueues `DESTROY_NODE`. Idempotent. |

### `Mesh` (extends `ObjectNode`)

`new Mesh(geometry: Geometry, material: Material)`

- `geometry: Geometry` (readonly)
- `material: Material` (readonly)
- `castShadow: boolean` (default `true`)
- `receiveShadow: boolean` (default `true`)

### `Scene` (extends `ObjectNode`)

`new Scene()`

| Property / Method | Signature | Description |
| --- | --- | --- |
| `background` | `BackgroundOption` | Solid linear RGB/RGBA, `{ type: 'skybox', blur?, intensity? }`, or `'transparent'`. Default `[0.06, 0.07, 0.1, 1.0]`. |
| `environmentIntensity` | `number` | Scalar multiplier for HDR IBL diffuse/specular lighting (default `1.0`). |
| `environmentRotation` | `number` | Y-axis azimuth rotation (radians) for IBL and skybox (default `0.0`). |
| `lights` | `readonly Light[]` | Registered analytic lights. |
| `instancedPools` | `readonly InstancedPool[]` | Registered GPU-driven instanced pools. |
| `add` / `remove` | `(...items: Array<ObjectNode \| Light>) => this` | Adds or removes both scene nodes and analytic lights. |
| `createInstancedPool` | `(options: InstancedPoolOptions) => InstancedPool` | Creates and attaches a zero-copy GPU-driven `InstancedPool`. |
| `loadGLB` | `(source: string \| ArrayBuffer \| Uint8Array) => Promise<ObjectNode>` | Parses a glTF 2.0 `.glb` directly in Rust, attaches the root node, and returns it. |
| `setEnvironmentHDR` | `(source: string \| ArrayBuffer \| Uint8Array) => Promise<void>` | Decodes a Radiance `.hdr` and builds GPU Compute IBL cubemaps. |
| `raycast` | `(ray: Ray, options?: RaycastOptions) => RaycastHit[]` | Synchronous Rust SAH BVH raycast returning hits sorted ascending by `distance`. |

```ts
export type BackgroundOption =
  | [number, number, number]
  | [number, number, number, number]
  | { type: 'skybox'; blur?: number; intensity?: number }
  | 'transparent';

export interface Ray {
  origin: [number, number, number];
  direction: [number, number, number];
}

export interface RaycastOptions {
  layers?: number;         // default: 0xFFFF_FFFF
  maxDistance?: number;    // default: Infinity
  includeHidden?: boolean; // default: false
}

export interface RaycastHit {
  nodeId: number;
  distance: number;
  point: [number, number, number];
  normal: [number, number, number];
  uv: [number, number];
  triangleIndex: number;
}
```

### `Camera`, `PerspectiveCamera`, `OrthographicCamera`

Shared `Camera` members: `id`, `position: Vec3`, `quaternion: Quat`, `rotation: Euler`, `layers: number`, `disposed: boolean`, `lookAt(target, up?)`, `screenPointToRay(x, y, viewportWidth, viewportHeight)`, `dispose()`.

- **`new PerspectiveCamera(fovDeg = 50, aspect = 1, near = 0.05, far = 50_000)`**
  - Reactive getters/setters: `fov`, `aspect`, `near`, `far`.
- **`new OrthographicCamera(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 1000)`**
  - Method: `setBounds(left: number, right: number, top: number, bottom: number): this`.

---

## GPU-Driven Instancing

### `InstancedPool` & `DirtyMask`

Prefer creating via `scene.createInstancedPool(options)`.

```ts
export type TransformMode = 'trs' | 'mat4';

export interface InstancedPoolOptions {
  geometry: Geometry;
  material: Material;
  capacity: number;
  transformMode?: TransformMode; // default: 'trs' (12 floats / 48 B)
  gpuCulling?: boolean;          // default: true
}

export const DirtyMask = {
  TRANSFORMS: 1,
  COLORS: 2,
  USER_DATA: 4,
  FLAGS: 8,
  ALL: 15,
} as const;
```

| Property / Method | Signature | Description |
| --- | --- | --- |
| `id` / `geometry` / `material` / `transformMode` / `disposed` | readonly properties | Pool metadata and disposal state. |
| `capacity` / `count` / `transformStride` | readonly `number` | Allocated capacity, active count, and float stride (`12` or `16`). |
| `gpuCulling` / `visible` / `layers` / `castShadow` / `receiveShadow` | reactive getters/setters | Runtime culling, visibility, layer mask, and shadow flags. |
| `reserve` | `(newCapacity: number) => void` | Synchronously grows WASM/GPU buffers preserving `[0..capacity)` and rebinding views safely. |
| `setCount` | `(activeCount: number) => void` | Sets active instance count `[0..capacity]`. |
| `writeTransforms` | `(writer: (buf: Float32Array, count: number, stride: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | Zero-copy WASM view writer for transforms; auto-marks `DirtyMask.TRANSFORMS`. |
| `writeColors` | `(writer: (buf: Float32Array, count: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | Zero-copy WASM view writer for linear RGBA tints; auto-marks `DirtyMask.COLORS`. |
| `writeUserData` | `(writer: (buf: Float32Array, count: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | Zero-copy WASM view writer for custom `vec4<f32>`; auto-marks `DirtyMask.USER_DATA`. |
| `setInstanceVisible` | `(index: number, visible: boolean) => void` | Toggles bit 0 of instance `index`'s flag word and marks a 1-element `DirtyMask.FLAGS` range. |
| `markDirtyRange` | `(start: number, count: number, mask?: number) => void` | Explicitly marks `[start, start + count)` dirty for incremental GPU upload. |
| `dispose` | `() => void` | Enqueues `DESTROY_INSTANCED_POOL` and clears cached views. Idempotent. |

---

## Geometry

- **`Geometry.fromAttributes(attrs: GeometryAttributes): Geometry`**
  - `GeometryAttributes`: `{ position: Float32Array; normal?: Float32Array; uv?: Float32Array; tangent?: Float32Array; index?: Uint16Array | Uint32Array }`
  - Properties: `id`, `vertexData: Float32Array`, `vertexCount: number`, `indices: Uint32Array`, `disposed: boolean`
  - Method: `dispose()`
- **`BoxGeometry.create(width = 1, height = 1, depth = 1): Geometry`**
- **`SphereGeometry.create(radius = 0.5, widthSegments = 24, heightSegments = 16): Geometry`**
- **`PlaneGeometry.create(width = 1, height = 1, widthSegments = 1, heightSegments = 1): Geometry`**
- **`CylinderGeometry.create(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24, openEnded = false): Geometry`**
- **`TorusGeometry.create(radius = 0.6, tube = 0.2, radialSegments = 16, tubularSegments = 32): Geometry`**
- **`FullScreenQuadGeometry.create(): Geometry`**

---

## Textures

```ts
export type TextureColorSpace = 'srgb' | 'linear';
export interface TextureOptions {
  colorSpace?: TextureColorSpace; // default: 'srgb'
  generateMipmaps?: boolean;      // default: true
}
```

- `Texture.fromUrl(url: string, options?: TextureOptions): Promise<Texture>`
- `Texture.fromImageBitmap(bitmap: ImageBitmap, options?: TextureOptions): Texture`
- `Texture.fromCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, options?: TextureOptions): Texture`
- `Texture.fromTypedArray(width: number, height: number, rgba: Uint8Array, options?: TextureOptions): Texture`
- Properties: `id`, `width`, `height`, `colorSpace`, `generateMipmaps`, `data: Uint8Array`, `disposed`
- Method: `dispose()`

---

## Materials

```ts
export type CullMode = 'back' | 'front' | 'none';
export type AlphaMode = 'opaque' | 'mask' | 'blend';
export type Material = BasicMaterial | PbrMaterial | CustomShaderMaterial;
```

### `BasicMaterial`

`new BasicMaterial(options?: BasicMaterialOptions)` — `{ color?: RGB | RGBA; cullMode?: CullMode }`
- Properties: `id`, `color`, `cullMode`, `disposed`; method: `dispose()`.

### `PbrMaterial`

`new PbrMaterial(options?: PbrMaterialOptions)`
- Reactive properties: `baseColor`, `metallic`, `roughness`, `normalScale`, `occlusionStrength`, `emissive`, `alphaCutoff`, `alphaMode`, `cullMode`.
- Texture slots: `baseColorMap`, `normalMap`, `metallicRoughnessMap`, `occlusionMap`, `emissiveMap`.
- Other: `id`, `disposed`, `dispose()`.

### `CustomShaderMaterial`

`new CustomShaderMaterial(options: CustomShaderMaterialOptions)`

```ts
export type CustomShaderMode = 'raw' | 'pbr-hook';
export type CustomUniformValue =
  | number
  | [number, number]
  | [number, number, number]
  | [number, number, number, number]
  | Float32Array;

export interface CustomShaderMaterialOptions {
  mode: CustomShaderMode;
  vertexWgsl?: string;
  fragmentWgsl?: string;
  vertexGlsl?: string;       // optional GLSL ES 3.00 vertex shader for WebGL2 backend
  fragmentGlsl?: string;     // optional GLSL ES 3.00 fragment shader for WebGL2 backend
  vertexHookWgsl?: string;
  fragmentHookWgsl?: string;
  uniforms?: Record<string, CustomUniformValue>;
  baseColor?: [number, number, number, number];
  metallic?: number;
  roughness?: number;
  alphaMode?: AlphaMode;
  cullMode?: CullMode;
}
```

- Methods: `setUniform(nameOrSlot: string | number, value: CustomUniformValue): this`, `dispose()`.
- Properties: `id`, `mode`, `vertexWgsl`, `fragmentWgsl`, `vertexGlsl`, `fragmentGlsl`, `baseColor`, `metallic`, `roughness`, `alphaMode`, `cullMode`, `disposed`.

---

## Lights

Base class **`Light`**: `id`, `position: Vec3`, `direction: Vec3`, `color: [number, number, number]`, `intensity: number`, `enabled: boolean`, `disposed: boolean`, `dispose()`.

- **`DirectionalLight`** (`new DirectionalLight(options?: DirectionalLightOptions)`):
  - Options/properties: `color`, `intensity` (default `2.0`), `direction` (default `[0.6, 0.8, 0.5]`), `castShadow` (default `false`), `shadowMapSize: ShadowMapSize` (`512 | 1024 | 2048 | 4096`, default `2048`), `shadowBounds: DirectionalShadowBounds` (`{ left, right, bottom, top, near, far }`), `depthBias` (default `0.0005`), `normalBias` (default `1.5`).
- **`PointLight`** (`new PointLight(options?: PointLightOptions)`):
  - Options/properties: `color`, `intensity` (default `10.0`), `position` (default `[0, 3, 0]`), `range` (default `20.0`).
- **`SpotLight`** (`new SpotLight(options?: SpotLightOptions)`):
  - Options/properties: `color`, `intensity` (default `15.0`), `position` (default `[0, 5, 5]`), `direction` (default `[0, -0.7, -0.7]`), `range` (default `25.0`), `innerConeAngleRad` (default `0.3`), `outerConeAngleRad` (default `0.55`).

---

## Math Primitives

- **`Vec3`**: `new Vec3(x = 0, y = 0, z = 0, onChange?)` — reactive `x`, `y`, `z`, `set(x, y, z)`, `copy(other)`.
- **`Quat`**: `new Quat(x = 0, y = 0, z = 0, w = 1, onChange?)` — `x`, `y`, `z`, `w`, `set(x, y, z, w)`, `normalize()`, `setFromEulerXYZ(x, y, z, notify?)`, `setFromLookAt(eye, target, up)`.
- **`Euler`**: `new Euler(x = 0, y = 0, z = 0, onChange?)` — reactive `x`, `y`, `z`, `set(x, y, z)` (intrinsic XYZ, radians).

---

## Controls

- **`OrbitControls`**: `new OrbitControls(camera: Camera, domElement: HTMLElement, options?: OrbitControlsOptions)`
  - Properties: `enabled`, `enableDamping`, `dampingFactor`, `rotateSpeed`, `panSpeed`, `zoomSpeed`, `minDistance`, `maxDistance`, `minPolarAngle`, `maxPolarAngle`, `target: [number, number, number]`.
  - Methods: `update(dt: number)`, `setTarget(x, y, z)`, `syncFromCamera()`, `dispose()`.

---

## Errors

- **`GpuJsError`** (extends `Error`):
  - `new GpuJsError(code: GpuJsErrorCode, message: string)`
  - `GpuJsError.fromUnknown(err: unknown, fallbackCode?: GpuJsErrorCode): GpuJsError`
  - `readonly code: GpuJsErrorCode`
- **`GpuJsErrorCode`**: `'WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND' | 'DEVICE_LOST' | 'INVALID_HANDLE' | 'CYCLE_DETECTED' | 'BUFFER_LAYOUT_ERROR' | 'OUT_OF_BOUNDS' | 'ASSET_DECODE_ERROR' | 'SHADER_COMPILATION_ERROR' | 'COMMAND_DECODE_ERROR'`
