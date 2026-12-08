import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { Light } from '../lights/index.js';
import { type Material } from '../material/index.js';
import { Euler, Quat, Vec3 } from '../math/index.js';
import type { JsGltfImportResult, JsRaycastHit } from '../wasm-loader.js';
import {
  InstancedPool,
  type InstancedPoolBridge,
  type InstancedPoolOptions,
} from './instanced-pool.js';

let nextNodeId = 1;
let nextCameraId = 1;

/** @internal Returns the next available client node ID for Rust-side `.glb` node allocation. */
export function reserveNodeIdStart(): number {
  return nextNodeId;
}

/** @internal Advances the JS node ID allocator past the ID range consumed by a Rust `.glb` import. */
export function advanceNodeIdCounter(next: number): void {
  if (next > nextNodeId) {
    nextNodeId = next;
  }
}

/** World-space 3D ray with origin and unit direction vector. */
export interface Ray {
  origin: [number, number, number];
  direction: [number, number, number];
}

/** Filtering options for {@link Scene.raycast}. */
export interface RaycastOptions {
  /** 32-bit visibility layer bitmask (default `0xFFFF_FFFF`). */
  layers?: number;
  /** Maximum world-space hit distance (default `Infinity`). */
  maxDistance?: number;
  /** When `true`, tests hidden nodes as well (default `false`). */
  includeHidden?: boolean;
}

/** Exact CPU SAH BVH raycast intersection sorted ascending by `distance`. */
export type RaycastHit = JsRaycastHit;

/**
 * Internal bridge registered by the active {@link WebGPURenderer} so {@link Scene} methods
 * (`loadGLB`, `setEnvironmentHDR`, `createInstancedPool`, `raycast`) can call into the live WASM engine.
 */
export interface SceneAssetBridge {
  /** Decodes a `.glb` byte buffer in the active backend and returns imported node metadata. */
  loadGlbBytes(
    bytes: Uint8Array,
    startClientId: number,
  ): JsGltfImportResult | Promise<JsGltfImportResult>;
  /** Decodes a Radiance `.hdr` image in Rust and generates GPU IBL cubemaps. */
  loadHdrEnvironmentBytes(bytes: Uint8Array): void;
  /** Marks a Rust-created node as already synced and wires its disposal/finalizer hooks. */
  markImportedNodeCreated(node: ObjectNode): void;
  /** Performs synchronous CPU BVH raycasting across the active scene in Rust. */
  raycastSync(ray: Ray, options: RaycastOptions): RaycastHit[];
  /** Zero-copy WASM linear memory bridge for {@link InstancedPool} instances. */
  poolBridge: InstancedPoolBridge;
}

let activeSceneAssetBridge: SceneAssetBridge | null = null;

/** @internal */
export function setActiveSceneAssetBridge(bridge: SceneAssetBridge | null): void {
  activeSceneAssetBridge = bridge;
}

/**
 * Scene background clear/rendering mode:
 * - `[r, g, b]` or `[r, g, b, a]`: Solid linear clear color.
 * - `{ type: 'skybox', blur?, intensity? }`: Renders the active HDR IBL cubemap as a skybox.
 * - `'transparent'`: Clears to transparent black `(0, 0, 0, 0)` for HTML DOM compositing.
 */
export type BackgroundOption =
  | [number, number, number]
  | [number, number, number, number]
  | { type: 'skybox'; blur?: number; intensity?: number }
  | 'transparent';

/**
 * Base hierarchical scene graph node with reactive TRS transforms (`position`, `quaternion`,
 * `rotation`, `scale`), visibility toggle, and 32-bit layer bitmask filtering.
 *
 * World matrix composition happens inside the Rust core (`mojing-core`); JS only transmits
 * compact local TRS updates when a node's dirty flag is raised.
 */
export class ObjectNode {
  /** Unique monotonic client node ID synchronized with Rust's scene graph arena. */
  public readonly id: number;
  /** Optional node name (populated automatically for glTF-imported nodes). */
  public name: string | null = null;
  /** Reactive local-space translation vector. */
  public readonly position: Vec3;
  /** Reactive local-space unit orientation quaternion. */
  public readonly quaternion: Quat;
  /** Reactive intrinsic XYZ Euler angles (radians), automatically kept in sync with {@link quaternion}. */
  public readonly rotation: Euler;
  /** Reactive local-space non-uniform scale vector (default `(1, 1, 1)`). */
  public readonly scale: Vec3;

  /** Parent node in the scene hierarchy, or `null` if detached / root. */
  public parent: ObjectNode | null = null;
  /** Direct child nodes in insertion order. */
  public readonly children: ObjectNode[] = [];
  /** `true` once {@link dispose} has been called. */
  public disposed = false;

  private _visible = true;
  private _layers = 1;

  /** @internal */
  public _dirtyTransform = true;
  /** @internal */
  public _dirtyState = true;
  /** @internal */
  public _dirtyParent = true;
  /** @internal */
  public _createdSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  /**
   * Creates a new scene graph node.
   *
   * @param existingId - Internal pre-allocated ID used when mirroring Rust-imported glTF nodes.
   * @param name - Optional node name for {@link findByName} queries.
   */
  constructor(existingId?: number, name: string | null = null) {
    this.id = existingId ?? nextNodeId++;
    this.name = name;
    const markTransform = () => {
      this._dirtyTransform = true;
    };
    this.position = new Vec3(0, 0, 0, markTransform);
    this.quaternion = new Quat(0, 0, 0, 1, markTransform);
    this.rotation = new Euler(0, 0, 0, () => {
      this.quaternion.setFromEulerXYZ(this.rotation.x, this.rotation.y, this.rotation.z, true);
    });
    this.scale = new Vec3(1, 1, 1, markTransform);
  }

  /** @internal Constructs a clean JS mirror handle for a node already created in Rust during `.glb` import. */
  static _fromImported(id: number, name: string | null): ObjectNode {
    const node = new ObjectNode(id, name);
    node._dirtyTransform = false;
    node._dirtyParent = false;
    node._dirtyState = false;
    return node;
  }

  /** Controls whether this node and its subtree are rendered. */
  get visible(): boolean {
    return this._visible;
  }
  set visible(v: boolean) {
    if (this._visible !== v) {
      this._visible = v;
      this._dirtyState = true;
    }
  }

  /** 32-bit unsigned visibility layer mask; rendered when `(node.layers & camera.layers) !== 0`. */
  get layers(): number {
    return this._layers;
  }
  set layers(mask: number) {
    const normalized = mask >>> 0;
    if (this._layers !== normalized) {
      this._layers = normalized;
      this._dirtyState = true;
    }
  }

  /**
   * Increments the local X Euler angle by `rad` radians.
   *
   * @param rad - Angle delta in radians.
   * @returns `this` for chaining.
   */
  rotateX(rad: number): this {
    this.rotation.x += rad;
    return this;
  }

  /**
   * Increments the local Y Euler angle by `rad` radians.
   *
   * @param rad - Angle delta in radians.
   * @returns `this` for chaining.
   */
  rotateY(rad: number): this {
    this.rotation.y += rad;
    return this;
  }

  /**
   * Increments the local Z Euler angle by `rad` radians.
   *
   * @param rad - Angle delta in radians.
   * @returns `this` for chaining.
   */
  rotateZ(rad: number): this {
    this.rotation.z += rad;
    return this;
  }

  /**
   * Orients this node's `-Z` axis toward `target` using a right-handed `up` vector.
   *
   * @param target - Target point as a {@link Vec3} or `[x, y, z]` tuple.
   * @param up - Reference up axis (default `[0, 1, 0]`).
   * @returns `this` for chaining.
   */
  lookAt(target: Vec3 | [number, number, number], up: Vec3 | [number, number, number] = [0, 1, 0]): this {
    const t = Array.isArray(target) ? new Vec3(target[0], target[1], target[2]) : target;
    const u = Array.isArray(up) ? new Vec3(up[0], up[1], up[2]) : up;
    this.quaternion.setFromLookAt(this.position, t, u);
    return this;
  }

  /**
   * Depth-first search for the first node in this subtree with an exact matching {@link name}.
   *
   * @param name - Exact node name to match.
   * @returns Matching {@link ObjectNode}, or `null` if not found.
   */
  findByName(name: string): ObjectNode | null {
    if (this.name === name) return this;
    for (const child of this.children) {
      const hit = child.findByName(name);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Attaches one or more child nodes to this node, reparenting them if already attached elsewhere.
   *
   * @param nodes - Child nodes to attach.
   * @returns `this` for chaining.
   * @throws {GpuJsError} With code `CYCLE_DETECTED` if parenting would introduce a self-loop or ancestor cycle.
   */
  add(...nodes: ObjectNode[]): this {
    for (const child of nodes) {
      if (child === this) {
        throw new GpuJsError('CYCLE_DETECTED', 'Cannot parent a node to itself');
      }
      // Walk up the ancestor chain to guarantee the scene graph remains a strict forest/DAG.
      let cursor: ObjectNode | null = this.parent;
      while (cursor !== null) {
        if (cursor === child) {
          throw new GpuJsError('CYCLE_DETECTED', 'Cannot create a cycle in the scene hierarchy');
        }
        cursor = cursor.parent;
      }
      if (child.parent) {
        child.parent.remove(child);
      }
      child.parent = this;
      child._dirtyParent = true;
      this.children.push(child);
    }
    return this;
  }

  /**
   * Detaches one or more direct child nodes from this node.
   *
   * @param nodes - Child nodes to detach.
   * @returns `this` for chaining.
   */
  remove(...nodes: ObjectNode[]): this {
    for (const child of nodes) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parent = null;
        child._dirtyParent = true;
      }
    }
    return this;
  }

  /**
   * Invokes `visitor` on this node and recursively on every descendant in pre-order.
   *
   * @param visitor - Callback executed for each visited node.
   */
  traverse(visitor: (node: ObjectNode) => void): void {
    visitor(this);
    for (const child of this.children) {
      child.traverse(visitor);
    }
  }

  /**
   * Detaches this node from its parent and enqueues `DESTROY_NODE` in the owning renderer. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.parent) {
      this.parent.remove(this);
    }
    this._onDispose?.(this.id);
  }
}

/**
 * Renderable scene node pairing a {@link Geometry} with a {@link Material} and shadow flags.
 */
export class Mesh extends ObjectNode {
  /** Interleaved PBR geometry rendered by this mesh. */
  public readonly geometry: Geometry;
  /** Material shading this mesh (`BasicMaterial` or `PbrMaterial`). */
  public readonly material: Material;
  private _castShadow = true;
  private _receiveShadow = true;

  /** @internal */
  public _meshAttachedSessions = new WeakSet<object>();
  /** @internal */
  public _dirtyMeshFlags = false;

  /** Whether this mesh renders into shadow maps (default `true`). */
  get castShadow(): boolean {
    return this._castShadow;
  }
  set castShadow(v: boolean) {
    if (this._castShadow !== v) {
      this._castShadow = v;
      this._dirtyMeshFlags = true;
    }
  }

  /** Whether this mesh samples shadow maps during lighting (default `true`). */
  get receiveShadow(): boolean {
    return this._receiveShadow;
  }
  set receiveShadow(v: boolean) {
    if (this._receiveShadow !== v) {
      this._receiveShadow = v;
      this._dirtyMeshFlags = true;
    }
  }

  /**
   * Creates a renderable mesh node.
   *
   * @param geometry - Geometry asset to draw.
   * @param material - Material used to shade the geometry.
   */
  constructor(geometry: Geometry, material: Material) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

/**
 * Root container for a renderable 3D world holding scene graph nodes, analytic {@link Light}s,
 * GPU-driven {@link InstancedPool}s, background configuration, and HDR IBL environment controls.
 */
export class Scene extends ObjectNode {
  private _background: BackgroundOption = [0.06, 0.07, 0.1, 1.0];
  private _environmentIntensity = 1.0;
  private _environmentRotation = 0.0;

  /** Analytic lights registered in this scene via {@link add}. */
  public readonly lights: Light[] = [];
  /** Zero-copy GPU-driven instanced pools created via {@link createInstancedPool}. */
  public readonly instancedPools: InstancedPool[] = [];

  /** @internal */
  public _dirtyBackground = true;
  /** @internal */
  public _dirtyEnv = true;

  /** Scene background color, HDR skybox descriptor, or `'transparent'`. */
  get background(): BackgroundOption {
    return this._background;
  }

  set background(value: BackgroundOption) {
    this._background = value;
    this._dirtyBackground = true;
  }

  /** Scalar multiplier applied to diffuse and specular HDR IBL lighting (default `1.0`). */
  get environmentIntensity(): number {
    return this._environmentIntensity;
  }
  set environmentIntensity(v: number) {
    if (this._environmentIntensity !== v) {
      this._environmentIntensity = v;
      this._dirtyEnv = true;
    }
  }

  /** Y-axis azimuth rotation (in radians) applied to the HDR IBL environment and skybox. */
  get environmentRotation(): number {
    return this._environmentRotation;
  }
  set environmentRotation(rad: number) {
    if (this._environmentRotation !== rad) {
      this._environmentRotation = rad;
      this._dirtyEnv = true;
    }
  }

  /**
   * Adds scene graph nodes and/or {@link Light} instances to this scene.
   *
   * @param items - Nodes or lights to register.
   * @returns `this` for chaining.
   */
  override add(...items: Array<ObjectNode | Light>): this {
    for (const item of items) {
      if (item instanceof Light) {
        if (!this.lights.includes(item)) {
          this.lights.push(item);
        }
      } else {
        super.add(item);
      }
    }
    return this;
  }

  /**
   * Removes scene graph nodes and/or {@link Light} instances from this scene.
   *
   * @param items - Nodes or lights to remove.
   * @returns `this` for chaining.
   */
  override remove(...items: Array<ObjectNode | Light>): this {
    for (const item of items) {
      if (item instanceof Light) {
        const idx = this.lights.indexOf(item);
        if (idx >= 0) this.lights.splice(idx, 1);
      } else {
        super.remove(item);
      }
    }
    return this;
  }

  /**
   * Creates a GPU-Driven zero-copy `InstancedPool` attached to this scene.
   *
   * @param options - Geometry, material, initial capacity, transform mode, and GPU culling flag.
   * @returns Newly created {@link InstancedPool} registered in {@link instancedPools}.
   */
  createInstancedPool(options: InstancedPoolOptions): InstancedPool {
    const bridge = activeSceneAssetBridge?.poolBridge ?? null;
    const pool = new InstancedPool(options, bridge);
    this.instancedPools.push(pool);
    return pool;
  }

  /**
   * Loads a Radiance `.hdr` environment from a URL or `ArrayBuffer` and generates
   * GPU Compute HDR IBL cubemaps on the active `WebGPURenderer`.
   *
   * @param source - Fetchable URL, `ArrayBuffer`, or `Uint8Array` containing `.hdr` bytes.
   * @throws {GpuJsError} With code `INVALID_HANDLE` if no active {@link WebGPURenderer} exists.
   * @throws {GpuJsError} With code `ASSET_DECODE_ERROR` if fetching or HDR decoding fails.
   */
  async setEnvironmentHDR(source: string | ArrayBuffer | Uint8Array): Promise<void> {
    const bridge = activeSceneAssetBridge;
    if (!bridge) {
      throw new GpuJsError(
        'INVALID_HANDLE',
        'No active WebGPURenderer found; call await WebGPURenderer.create(canvas) before setEnvironmentHDR()',
      );
    }
    const bytes = await resolveBinarySource(source);
    bridge.loadHdrEnvironmentBytes(bytes);
  }

  /**
   * Synchronously casts a world-space ray against visible scene meshes using lazy per-geometry
   * SAH BVHs and Möller–Trumbore triangle intersection (`FR-001`).
   *
   * @returns Hits sorted ascending by world-space `distance`.
   */
  raycast(ray: Ray, options: RaycastOptions = {}): RaycastHit[] {
    if (!activeSceneAssetBridge) {
      throw new GpuJsError(
        'WEBGPU_UNAVAILABLE',
        'WebGPURenderer must be created before calling scene.raycast().',
      );
    }
    return activeSceneAssetBridge.raycastSync(ray, options);
  }

  /**
   * Loads a glTF 2.0 binary `.glb` from a URL or `ArrayBuffer` directly in Rust,
   * attaching the imported root node to this scene and returning it.
   *
   * Geometry, PBR materials, textures, and hierarchy transforms are parsed and uploaded
   * inside WASM/Rust to avoid JS GC pressure; only lightweight `ObjectNode` mirror handles
   * are created in JS for transforming or locating imported subtrees via {@link findByName}.
   *
   * @param source - Fetchable URL, `ArrayBuffer`, or `Uint8Array` containing `.glb` bytes.
   * @returns Promise resolving to the imported root {@link ObjectNode} (already added to this scene).
   * @throws {GpuJsError} With code `INVALID_HANDLE` if no active {@link WebGPURenderer} exists.
   * @throws {GpuJsError} With code `ASSET_DECODE_ERROR` if fetching, parsing, or root construction fails.
   */
  async loadGLB(source: string | ArrayBuffer | Uint8Array): Promise<ObjectNode> {
    const bridge = activeSceneAssetBridge;
    if (!bridge) {
      throw new GpuJsError(
        'INVALID_HANDLE',
        'No active WebGPURenderer found; call await WebGPURenderer.create(canvas) before loadGLB()',
      );
    }
    const bytes = await resolveBinarySource(source);
    // Hand Rust our next monotonic node ID so imported client IDs never collide with JS-created nodes.
    const startId = reserveNodeIdStart();
    const res = await bridge.loadGlbBytes(bytes, startId);
    advanceNodeIdCounter(res.nextClientId);

    const nodeMap = new Map<number, ObjectNode>();
    for (const meta of res.nodes) {
      const node = ObjectNode._fromImported(meta.clientId, meta.name);
      bridge.markImportedNodeCreated(node);
      nodeMap.set(meta.clientId, node);
    }
    for (const meta of res.nodes) {
      if (meta.parentClientId !== null) {
        const child = nodeMap.get(meta.clientId);
        const parent = nodeMap.get(meta.parentClientId);
        if (child && parent) {
          child.parent = parent;
          parent.children.push(child);
        }
      }
    }
    const root = nodeMap.get(res.rootClientId);
    if (!root) {
      throw new GpuJsError('ASSET_DECODE_ERROR', 'glTF import did not produce a root node');
    }
    this.add(root);
    return root;
  }
}

/** Normalizes a URL string, `ArrayBuffer`, or `Uint8Array` into raw bytes for Rust asset loaders. */
async function resolveBinarySource(source: string | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const resp = await fetch(source);
  if (!resp.ok) {
    throw new GpuJsError('ASSET_DECODE_ERROR', `Failed to fetch asset '${source}': HTTP ${resp.status}`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

/**
 * Abstract base camera defining view pose (`position`, `quaternion`, `rotation`) and
 * 32-bit visibility layer filtering.
 *
 * Uses a right-handed Y-up coordinate system looking down local `-Z`.
 */
export abstract class Camera {
  /** Unique monotonic client camera ID referenced in binary commands and `wasm.render()`. */
  public readonly id: number;
  /** Reactive world-space camera position (default `(0, 0, 5)`). */
  public readonly position: Vec3;
  /** Reactive world-space camera orientation quaternion. */
  public readonly quaternion: Quat;
  /** Reactive intrinsic XYZ Euler angles (radians), synchronized with {@link quaternion}. */
  public readonly rotation: Euler;
  private _layers = 1;
  /** `true` once {@link dispose} has been called; disposed cameras cannot render. */
  public disposed = false;

  /** @internal */
  public _dirty = true;
  /** @internal */
  public _createdSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  constructor() {
    this.id = nextCameraId++;
    const mark = () => {
      this._dirty = true;
    };
    this.position = new Vec3(0, 0, 5, mark);
    this.quaternion = new Quat(0, 0, 0, 1, mark);
    this.rotation = new Euler(0, 0, 0, () => {
      this.quaternion.setFromEulerXYZ(this.rotation.x, this.rotation.y, this.rotation.z, true);
    });
  }

  /** 32-bit unsigned visibility layer mask determining which nodes/pools this camera renders. */
  get layers(): number {
    return this._layers;
  }
  set layers(mask: number) {
    const m = mask >>> 0;
    if (this._layers !== m) {
      this._layers = m;
      this._dirty = true;
    }
  }

  /**
   * Orients the camera so local `-Z` points from {@link position} toward `target`.
   *
   * @param target - World-space look-at target as a {@link Vec3} or `[x, y, z]` tuple.
   * @param up - Reference world-up vector (default `[0, 1, 0]`).
   * @returns `this` for chaining.
   */
  lookAt(target: Vec3 | [number, number, number], up: Vec3 | [number, number, number] = [0, 1, 0]): this {
    const t = Array.isArray(target) ? new Vec3(target[0], target[1], target[2]) : target;
    const u = Array.isArray(up) ? new Vec3(up[0], up[1], up[2]) : up;
    this.quaternion.setFromLookAt(this.position, t, u);
    return this;
  }

  /**
   * Projects a 2D viewport pixel `(x, y)` (top-left origin) into a world-space {@link Ray}.
   */
  abstract screenPointToRay(
    x: number,
    y: number,
    viewportWidth: number,
    viewportHeight: number,
  ): Ray;

  /** @internal Rotates a local vector `[vx, vy, vz]` by this camera's world quaternion. */
  protected _rotateLocalVector(vx: number, vy: number, vz: number): [number, number, number] {
    const qx = this.quaternion.x;
    const qy = this.quaternion.y;
    const qz = this.quaternion.z;
    const qw = this.quaternion.w;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
      vx + qw * tx + (qy * tz - qz * ty),
      vy + qw * ty + (qz * tx - qx * tz),
      vz + qw * tz + (qx * ty - qy * tx),
    ];
  }

  /** @internal Wire camera type tag (`0` = perspective, `1` = orthographic). */
  abstract _kindTag(): number;
  /** @internal Packs 6 `f32` projection parameters for `CREATE_CAMERA` / `UPDATE_CAMERA`. */
  abstract _projectionParams(): [number, number, number, number, number, number];

  /**
   * Marks this camera disposed and enqueues `DESTROY_CAMERA` on the owning renderer. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/**
 * Perspective projection camera configured for Reverse-Z floating-point depth precision
 * (defaulting to a wide `0.05..50,000` depth range without Z-fighting).
 *
 * {@link WebGPURenderer.render} automatically synchronizes {@link aspect} with the canvas
 * viewport whenever the surface resizes.
 */
export class PerspectiveCamera extends Camera {
  private _fovDeg: number;
  private _aspect: number;
  private _near: number;
  private _far: number;

  /**
   * Creates a perspective camera.
   *
   * @param fovDeg - Vertical field of view in degrees (default `50`).
   * @param aspect - Viewport width-to-height aspect ratio (default `1`).
   * @param near - Near clip plane distance (default `0.05`).
   * @param far - Far clip plane distance (default `50_000`).
   */
  constructor(fovDeg = 50, aspect = 1, near = 0.05, far = 50_000) {
    super();
    this._fovDeg = fovDeg;
    this._aspect = aspect;
    this._near = near;
    this._far = far;
  }

  /** Vertical field of view in degrees. */
  get fov(): number {
    return this._fovDeg;
  }
  set fov(v: number) {
    this._fovDeg = v;
    this._dirty = true;
  }

  /** Viewport width / height aspect ratio. */
  get aspect(): number {
    return this._aspect;
  }
  set aspect(v: number) {
    this._aspect = v;
    this._dirty = true;
  }

  /** Near clip plane distance. */
  get near(): number {
    return this._near;
  }
  set near(v: number) {
    this._near = v;
    this._dirty = true;
  }

  /** Far clip plane distance. */
  get far(): number {
    return this._far;
  }
  set far(v: number) {
    this._far = v;
    this._dirty = true;
  }

  /** Projects `(x, y)` in viewport pixels (top-left origin) into a world-space perspective ray. */
  screenPointToRay(x: number, y: number, viewportWidth: number, viewportHeight: number): Ray {
    const w = Math.max(viewportWidth, 1);
    const h = Math.max(viewportHeight, 1);
    const ndcX = (x / w) * 2 - 1;
    const ndcY = 1 - (y / h) * 2;
    const tanHalfFov = Math.tan(((this._fovDeg * Math.PI) / 180) * 0.5);
    const lx = ndcX * this._aspect * tanHalfFov;
    const ly = ndcY * tanHalfFov;
    const lz = -1;
    const len = Math.hypot(lx, ly, lz);
    const dir = this._rotateLocalVector(lx / len, ly / len, lz / len);
    return {
      origin: [this.position.x, this.position.y, this.position.z],
      direction: dir,
    };
  }

  /** @internal */
  _kindTag(): number {
    return 0;
  }

  /** @internal Converts `fovDeg` to radians for Rust's Reverse-Z projection builder. */
  _projectionParams(): [number, number, number, number, number, number] {
    return [(this._fovDeg * Math.PI) / 180, this._aspect, this._near, this._far, 0, 0];
  }
}

/**
 * Orthographic parallel-projection camera with explicit frustum bounds.
 */
export class OrthographicCamera extends Camera {
  private _left: number;
  private _right: number;
  private _top: number;
  private _bottom: number;
  private _near: number;
  private _far: number;

  /**
   * Creates an orthographic camera.
   *
   * @param left - Left frustum plane (default `-1`).
   * @param right - Right frustum plane (default `1`).
   * @param top - Top frustum plane (default `1`).
   * @param bottom - Bottom frustum plane (default `-1`).
   * @param near - Near clip plane distance (default `0.1`).
   * @param far - Far clip plane distance (default `1000`).
   */
  constructor(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 1000) {
    super();
    this._left = left;
    this._right = right;
    this._top = top;
    this._bottom = bottom;
    this._near = near;
    this._far = far;
  }

  /**
   * Updates all four orthographic frustum edges in a single call and marks the camera dirty.
   *
   * @param left - Left plane coordinate.
   * @param right - Right plane coordinate.
   * @param top - Top plane coordinate.
   * @param bottom - Bottom plane coordinate.
   * @returns `this` for chaining.
   */
  setBounds(left: number, right: number, top: number, bottom: number): this {
    this._left = left;
    this._right = right;
    this._top = top;
    this._bottom = bottom;
    this._dirty = true;
    return this;
  }

  /** Projects `(x, y)` in viewport pixels (top-left origin) into a world-space orthographic ray. */
  screenPointToRay(x: number, y: number, viewportWidth: number, viewportHeight: number): Ray {
    const w = Math.max(viewportWidth, 1);
    const h = Math.max(viewportHeight, 1);
    const u = x / w;
    const v = 1 - y / h;
    const lx = this._left + u * (this._right - this._left);
    const ly = this._bottom + v * (this._top - this._bottom);
    const offset = this._rotateLocalVector(lx, ly, 0);
    const dir = this._rotateLocalVector(0, 0, -1);
    return {
      origin: [
        this.position.x + offset[0],
        this.position.y + offset[1],
        this.position.z + offset[2],
      ],
      direction: dir,
    };
  }

  /** @internal */
  _kindTag(): number {
    return 1;
  }

  /** @internal */
  _projectionParams(): [number, number, number, number, number, number] {
    return [this._left, this._right, this._bottom, this._top, this._near, this._far];
  }
}
