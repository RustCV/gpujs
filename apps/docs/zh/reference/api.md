# 核心 API 速查表（`@gpujs-org/core` v0.1.1）

`@gpujs-org/core` 全部公开 TypeScript API 按模块归类速查。所有符号均从根入口统一导出：

```ts
import { WebGPURenderer, Scene, PerspectiveCamera, ... } from '@gpujs-org/core';
```

---

## 渲染器（Renderer）

### `WebGPURenderer`

基于 Rust + `wgpu`（WASM）内核的高性能 WebGPU 渲染器。

| 静态方法 / 属性 / 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `WebGPURenderer.create` | `(canvas: HTMLCanvasElement, options?: WebGPURendererOptions) => Promise<WebGPURenderer>` | 执行 Pre-WASM WebGPU 预探测，初始化 Rust/WASM WebGPU（或按需懒加载隔离式 WebGL2 兼容后端）、配置交换链并绑定场景桥接器。 |
| `backend` | `readonly RendererBackendKind` | 当前生效的渲染后端（`'webgpu'` 或 `'webgl2'`）。可通过 `renderer.backend` 动态调整 UI 提示或画质档位。 |
| `pixelWidth` | `readonly number` | 当前交换链物理像素宽度（`cssWidth * clampedDpr`）。 |
| `pixelHeight` | `readonly number` | 当前交换链物理像素高度（`cssHeight * clampedDpr`）。 |
| `render` | `(scene: Scene, camera: Camera) => void` | 在单次 FFI 调用内刷新全部脏命令，并从 `camera` 视角渲染 `scene`。 |
| `setAnimationLoop` | `(callback: ((dt: number, elapsed: number) => void) \| null) => void` | 启动/停止 `requestAnimationFrame` 循环（`dt` 钳制 `<= 0.1s`）并统计 FPS/CPU 帧耗时。 |
| `setSize` | `(cssWidth: number, cssHeight: number, dpr?: number) => void` | 调整画布后备缓冲与 WebGPU 交换链尺寸。 |
| `setMsaa` | `(samples: 1 \| 4) => void` | 下一帧起动态切换主 HDR Pass 的 MSAA 采样倍数（`4` 或 `1`）。 |
| `setToneMapping` | `(mode: ToneMappingMode) => void` | 设置 HDR 色调映射算子（`'aces'`、`'agx'` 或 `'none'`）。 |
| `setExposure` | `(exposure: number) => void` | 设置色调映射前的线性曝光系数（`>= 0`，默认 `1.0`）。 |
| `setBloom` | `(options: BloomOptions) => void` | 运行时更新 6 级 Karis Mipmap Bloom 参数。 |
| `getRenderConfig` | `() => Readonly<RenderConfigSnapshot>` | 返回当前生效的 MSAA、色调映射、曝光与 Bloom 配置快照。 |
| `compileCustomMaterial` | `(material: CustomShaderMaterial) => Promise<void>` | 在非破坏性 WebGPU 验证作用域中异步编译并校验自定义 WGSL 材质。 |
| `pick` | `(x: number, y: number, camera?: Camera) => Promise<GpuPickHit \| null>` | 在画布局部 CSS 坐标 `(x, y)` 执行 O(1) GPU ID-Buffer 单像素拾取。 |
| `pickRect` | `(x: number, y: number, width: number, height: number, camera?: Camera) => Promise<GpuPickId[]>` | 执行 O(1) GPU ID-Buffer 框选拾取，返回去重后的 `{ nodeId, instanceId }[]`。 |
| `setFreezeCullingFrustum` | `(enabled: boolean) => void` | 在当前相机位姿冻结 GPU 视锥剔除并绘制调试视锥线框。 |
| `getFrameStats` | `() => FrameStats` | 返回非阻塞 GPU 剔除/绘制统计及平滑后的 `fps`、`cpuFrameTimeMs`。 |
| `onDeviceLost` | `(callback: (err: GpuJsError) => void) => () => void` | 订阅 GPU `DEVICE_LOST` 异常通知；返回取消订阅函数。 |
| `dispose` | `() => void` | 停止渲染循环、断开 `ResizeObserver`、释放桥接器与底层引擎（幂等安全）。 |

### 渲染器类型定义

```ts
export type ToneMappingMode = 'aces' | 'agx' | 'none';
export type RendererBackendKind = 'webgpu' | 'webgl2';
export type RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2';
export type RendererFallbackMode = 'webgl2' | 'none';

export interface BloomOptions {
  enabled?: boolean;   // 默认: true
  threshold?: number;  // 默认: 1.0
  knee?: number;       // 默认: 0.5
  intensity?: number;  // 默认: 0.35
  radius?: number;     // 默认: 1.0（范围 [0..4]）
}

export interface WebGPURendererOptions {
  autoResize?: boolean;                // 默认: true
  maxDevicePixelRatio?: number;        // 默认: 2
  wasmUrl?: string | URL;              // 可选自定义 .wasm 二进制地址
  msaa?: 1 | 4;                        // 默认: 4
  toneMapping?: ToneMappingMode;       // 默认: 'aces'
  exposure?: number;                   // 默认: 1.0
  bloom?: BloomOptions;
  fallback?: RendererFallbackMode;     // 默认: 'webgl2'（传入 'none' 禁用降级）
  backend?: RendererBackendPreference; // 默认: 'auto'（可强制 'webgpu' | 'webgl2'）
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

## 场景图与相机（Scene Graph & Cameras）

### `ObjectNode`

具备响应式局部 TRS 变换（`position`、`quaternion`、`rotation`、`scale`）的层级节点基类。

| 属性 / 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `id` | `readonly number` | 与 Rust 端同步的单调递增客户端节点 ID。 |
| `name` | `string \| null` | 可选节点名称（导入 glTF 时自动填充）。 |
| `position` | `readonly Vec3` | 响应式局部平移（默认 `(0, 0, 0)`）。 |
| `quaternion` | `readonly Quat` | 响应式局部单位四元数旋转（默认 `(0, 0, 0, 1)`）。 |
| `rotation` | `readonly Euler` | 响应式内旋 XYZ 欧拉角（弧度），与 `quaternion` 双向同步。 |
| `scale` | `readonly Vec3` | 响应式局部缩放（默认 `(1, 1, 1)`）。 |
| `parent` | `ObjectNode \| null` | 父节点；根节点或游离节点为 `null`。 |
| `children` | `readonly ObjectNode[]` | 按添加顺序排列的直接子节点列表。 |
| `visible` | `boolean` | 控制当前节点及其子树是否可见（默认 `true`）。 |
| `layers` | `number` | 32 位无符号可见性图层掩码（默认 `1`）。 |
| `disposed` | `boolean` | 调用 `dispose()` 后为 `true`。 |
| `add` | `(...nodes: ObjectNode[]) => this` | 挂载子节点；检测形成自环或祖先环时抛出 `CYCLE_DETECTED`。 |
| `remove` | `(...nodes: ObjectNode[]) => this` | 卸载直接子节点。 |
| `rotateX` / `rotateY` / `rotateZ` | `(rad: number) => this` | 沿局部 X/Y/Z 轴增量旋转指定弧度。 |
| `lookAt` | `(target: Vec3 \| [number, number, number], up?: Vec3 \| [number, number, number]) => this` | 将局部 `-Z` 轴朝向 `target`（默认 `up = [0, 1, 0]`）。 |
| `findByName` | `(name: string) => ObjectNode \| null` | 深度优先查找首个匹配 `name` 的节点。 |
| `traverse` | `(visitor: (node: ObjectNode) => void) => void` | 对当前子树执行前序递归遍历。 |
| `dispose` | `() => void` | 从父节点卸载并入队 `DESTROY_NODE` 命令（幂等安全）。 |

### `Mesh`（继承自 `ObjectNode`）

`new Mesh(geometry: Geometry, material: Material)`

- `geometry: Geometry`（只读）
- `material: Material`（只读）
- `castShadow: boolean`（默认 `true`）
- `receiveShadow: boolean`（默认 `true`）

### `Scene`（继承自 `ObjectNode`）

`new Scene()`

| 属性 / 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `background` | `BackgroundOption` | 线性 RGB/RGBA 纯色、`{ type: 'skybox', blur?, intensity? }` 或 `'transparent'`。默认 `[0.06, 0.07, 0.1, 1.0]`。 |
| `environmentIntensity` | `number` | HDR IBL 漫反射与镜面反射光照倍率（默认 `1.0`）。 |
| `environmentRotation` | `number` | IBL 与天空盒绕 Y 轴的方位旋转角（弧度，默认 `0.0`）。 |
| `lights` | `readonly Light[]` | 场景内注册的解析光源列表。 |
| `instancedPools` | `readonly InstancedPool[]` | 场景内注册的 GPU-Driven 实例化池列表。 |
| `add` / `remove` | `(...items: Array<ObjectNode \| Light>) => this` | 统一添加或移除场景节点与解析光源。 |
| `createInstancedPool` | `(options: InstancedPoolOptions) => InstancedPool` | 创建并挂载一个零拷贝 GPU-Driven `InstancedPool`。 |
| `loadGLB` | `(source: string \| ArrayBuffer \| Uint8Array) => Promise<ObjectNode>` | 直接在 Rust 端解析 glTF 2.0 `.glb` 模型，挂载并返回根节点。 |
| `setEnvironmentHDR` | `(source: string \| ArrayBuffer \| Uint8Array) => Promise<void>` | 解码 Radiance `.hdr` 并通过 GPU Compute 生成 IBL 立方体贴图。 |
| `raycast` | `(ray: Ray, options?: RaycastOptions) => RaycastHit[]` | 同步执行 Rust SAH BVH 射线检测，按 `distance` 升序返回命中列表。 |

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
  layers?: number;         // 默认: 0xFFFF_FFFF
  maxDistance?: number;    // 默认: Infinity
  includeHidden?: boolean; // 默认: false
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

### `Camera`、`PerspectiveCamera`、`OrthographicCamera`

`Camera` 基类共有成员：`id`、`position: Vec3`、`quaternion: Quat`、`rotation: Euler`、`layers: number`、`disposed: boolean`、`lookAt(target, up?)`、`screenPointToRay(x, y, viewportWidth, viewportHeight)`、`dispose()`。

- **`new PerspectiveCamera(fovDeg = 50, aspect = 1, near = 0.05, far = 50_000)`**
  - 响应式读写属性：`fov`、`aspect`、`near`、`far`。
- **`new OrthographicCamera(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 1000)`**
  - 便捷方法：`setBounds(left: number, right: number, top: number, bottom: number): this`。

---

## GPU-Driven 实例化（Instancing）

### `InstancedPool` 与 `DirtyMask`

推荐通过 `scene.createInstancedPool(options)` 创建。

```ts
export type TransformMode = 'trs' | 'mat4';

export interface InstancedPoolOptions {
  geometry: Geometry;
  material: Material;
  capacity: number;
  transformMode?: TransformMode; // 默认: 'trs'（12 float / 48 字节）
  gpuCulling?: boolean;          // 默认: true
}

export const DirtyMask = {
  TRANSFORMS: 1,
  COLORS: 2,
  USER_DATA: 4,
  FLAGS: 8,
  ALL: 15,
} as const;
```

| 属性 / 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `id` / `geometry` / `material` / `transformMode` / `disposed` | 只读属性 | 实例化池元信息与释放状态。 |
| `capacity` / `count` / `transformStride` | 只读 `number` | 已分配容量、当前活跃实例数以及每个变换占用的 float 步长（`12` 或 `16`）。 |
| `gpuCulling` / `visible` / `layers` / `castShadow` / `receiveShadow` | 响应式读写属性 | 运行时剔除开关、可见性、图层掩码及阴影标志。 |
| `reserve` | `(newCapacity: number) => void` | 同步扩容 WASM 与 GPU 缓冲区，保留 `[0..capacity)` 已有数据并安全重绑视图。 |
| `setCount` | `(activeCount: number) => void` | 设置活跃实例数量 `[0..capacity]`。 |
| `writeTransforms` | `(writer: (buf: Float32Array, count: number, stride: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | 零拷贝写入 WASM 线性内存中的实例变换，并自动标记 `DirtyMask.TRANSFORMS`。 |
| `writeColors` | `(writer: (buf: Float32Array, count: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | 零拷贝写入线性 RGBA 实例染色，并自动标记 `DirtyMask.COLORS`。 |
| `writeUserData` | `(writer: (buf: Float32Array, count: number) => void, dirtyStart?: number, dirtyCount?: number) => void` | 零拷贝写入自定义 `vec4<f32>` 实例数据，并自动标记 `DirtyMask.USER_DATA`。 |
| `setInstanceVisible` | `(index: number, visible: boolean) => void` | 切换第 `index` 个实例标志位的第 0 位，并标记 1 个元素的 `DirtyMask.FLAGS` 脏区间。 |
| `markDirtyRange` | `(start: number, count: number, mask?: number) => void` | 显式标记 `[start, start + count)` 区间为脏以执行增量 GPU 上传。 |
| `dispose` | `() => void` | 入队 `DESTROY_INSTANCED_POOL` 并清空缓存视图（幂等安全）。 |

---

## 几何体（Geometry）

- **`Geometry.fromAttributes(attrs: GeometryAttributes): Geometry`**
  - `GeometryAttributes`: `{ position: Float32Array; normal?: Float32Array; uv?: Float32Array; tangent?: Float32Array; index?: Uint16Array | Uint32Array }`
  - 属性：`id`、`vertexData: Float32Array`、`vertexCount: number`、`indices: Uint32Array`、`disposed: boolean`
  - 方法：`dispose()`
- **`BoxGeometry.create(width = 1, height = 1, depth = 1): Geometry`**
- **`SphereGeometry.create(radius = 0.5, widthSegments = 24, heightSegments = 16): Geometry`**
- **`PlaneGeometry.create(width = 1, height = 1, widthSegments = 1, heightSegments = 1): Geometry`**
- **`CylinderGeometry.create(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24, openEnded = false): Geometry`**
- **`TorusGeometry.create(radius = 0.6, tube = 0.2, radialSegments = 16, tubularSegments = 32): Geometry`**
- **`FullScreenQuadGeometry.create(): Geometry`**

---

## 纹理（Textures）

```ts
export type TextureColorSpace = 'srgb' | 'linear';
export interface TextureOptions {
  colorSpace?: TextureColorSpace; // 默认: 'srgb'
  generateMipmaps?: boolean;      // 默认: true
}
```

- `Texture.fromUrl(url: string, options?: TextureOptions): Promise<Texture>`
- `Texture.fromImageBitmap(bitmap: ImageBitmap, options?: TextureOptions): Texture`
- `Texture.fromCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, options?: TextureOptions): Texture`
- `Texture.fromTypedArray(width: number, height: number, rgba: Uint8Array, options?: TextureOptions): Texture`
- 属性：`id`、`width`、`height`、`colorSpace`、`generateMipmaps`、`data: Uint8Array`、`disposed`
- 方法：`dispose()`

---

## 材质（Materials）

```ts
export type CullMode = 'back' | 'front' | 'none';
export type AlphaMode = 'opaque' | 'mask' | 'blend';
export type Material = BasicMaterial | PbrMaterial | CustomShaderMaterial;
```

### `BasicMaterial`

`new BasicMaterial(options?: BasicMaterialOptions)` — `{ color?: RGB | RGBA; cullMode?: CullMode }`
- 属性：`id`、`color`、`cullMode`、`disposed`；方法：`dispose()`。

### `PbrMaterial`

`new PbrMaterial(options?: PbrMaterialOptions)`
- 响应式参数：`baseColor`、`metallic`、`roughness`、`normalScale`、`occlusionStrength`、`emissive`、`alphaCutoff`、`alphaMode`、`cullMode`。
- 纹理贴图槽：`baseColorMap`、`normalMap`、`metallicRoughnessMap`、`occlusionMap`、`emissiveMap`。
- 其他：`id`、`disposed`、`dispose()`。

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
  vertexGlsl?: string;       // 可选：WebGL2 兼容后端使用的 GLSL ES 3.00 顶点着色器
  fragmentGlsl?: string;     // 可选：WebGL2 兼容后端使用的 GLSL ES 3.00 片元着色器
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

- 方法：`setUniform(nameOrSlot: string | number, value: CustomUniformValue): this`、`dispose()`。
- 属性：`id`、`mode`、`vertexWgsl`、`fragmentWgsl`、`vertexGlsl`、`fragmentGlsl`、`baseColor`、`metallic`、`roughness`、`alphaMode`、`cullMode`、`disposed`。

---

## 光源（Lights）

基类 **`Light`**：`id`、`position: Vec3`、`direction: Vec3`、`color: [number, number, number]`、`intensity: number`、`enabled: boolean`、`disposed: boolean`、`dispose()`。

- **`DirectionalLight`**（`new DirectionalLight(options?: DirectionalLightOptions)`）：
  - 参数与属性：`color`、`intensity`（默认 `2.0`）、`direction`（默认 `[0.6, 0.8, 0.5]`）、`castShadow`（默认 `false`）、`shadowMapSize: ShadowMapSize`（`512 | 1024 | 2048 | 4096`，默认 `2048`）、`shadowBounds: DirectionalShadowBounds`（`{ left, right, bottom, top, near, far }`）、`depthBias`（默认 `0.0005`）、`normalBias`（默认 `1.5`）。
- **`PointLight`**（`new PointLight(options?: PointLightOptions)`）：
  - 参数与属性：`color`、`intensity`（默认 `10.0`）、`position`（默认 `[0, 3, 0]`）、`range`（默认 `20.0`）。
- **`SpotLight`**（`new SpotLight(options?: SpotLightOptions)`）：
  - 参数与属性：`color`、`intensity`（默认 `15.0`）、`position`（默认 `[0, 5, 5]`）、`direction`（默认 `[0, -0.7, -0.7]`）、`range`（默认 `25.0`）、`innerConeAngleRad`（默认 `0.3`）、`outerConeAngleRad`（默认 `0.55`）。

---

## 数学原语（Math Primitives）

- **`Vec3`**：`new Vec3(x = 0, y = 0, z = 0, onChange?)` — 响应式 `x`、`y`、`z`、`set(x, y, z)`、`copy(other)`。
- **`Quat`**：`new Quat(x = 0, y = 0, z = 0, w = 1, onChange?)` — `x`、`y`、`z`、`w`、`set(x, y, z, w)`、`normalize()`、`setFromEulerXYZ(x, y, z, notify?)`、`setFromLookAt(eye, target, up)`。
- **`Euler`**：`new Euler(x = 0, y = 0, z = 0, onChange?)` — 响应式内旋 XYZ 欧拉角（弧度）`x`、`y`、`z`、`set(x, y, z)`。

---

## 相机控制器（Controls）

- **`OrbitControls`**：`new OrbitControls(camera: Camera, domElement: HTMLElement, options?: OrbitControlsOptions)`
  - 属性：`enabled`、`enableDamping`、`dampingFactor`、`rotateSpeed`、`panSpeed`、`zoomSpeed`、`minDistance`、`maxDistance`、`minPolarAngle`、`maxPolarAngle`、`target: [number, number, number]`。
  - 方法：`update(dt: number)`、`setTarget(x, y, z)`、`syncFromCamera()`、`dispose()`。

---

## 错误处理（Errors）

- **`GpuJsError`**（继承自 `Error`）：
  - `new GpuJsError(code: GpuJsErrorCode, message: string)`
  - `GpuJsError.fromUnknown(err: unknown, fallbackCode?: GpuJsErrorCode): GpuJsError`
  - `readonly code: GpuJsErrorCode`
- **`GpuJsErrorCode`**：`'WEBGPU_UNAVAILABLE' | 'ADAPTER_NOT_FOUND' | 'DEVICE_LOST' | 'INVALID_HANDLE' | 'CYCLE_DETECTED' | 'BUFFER_LAYOUT_ERROR' | 'OUT_OF_BOUNDS' | 'ASSET_DECODE_ERROR' | 'SHADER_COMPILATION_ERROR' | 'COMMAND_DECODE_ERROR'`
