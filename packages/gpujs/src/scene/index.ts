import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { Light } from '../lights/index.js';
import { type Material } from '../material/index.js';
import { Euler, Quat, Vec3 } from '../math/index.js';
import type { JsGltfImportResult } from '../wasm-loader.js';

let nextNodeId = 1;
let nextCameraId = 1;

/** @internal */
export function reserveNodeIdStart(): number {
  return nextNodeId;
}

/** @internal */
export function advanceNodeIdCounter(next: number): void {
  if (next > nextNodeId) {
    nextNodeId = next;
  }
}

export interface SceneAssetBridge {
  loadGlbBytes(bytes: Uint8Array, startClientId: number): JsGltfImportResult;
  loadHdrEnvironmentBytes(bytes: Uint8Array): void;
  markImportedNodeCreated(node: ObjectNode): void;
}

let activeSceneAssetBridge: SceneAssetBridge | null = null;

/** @internal */
export function setActiveSceneAssetBridge(bridge: SceneAssetBridge | null): void {
  activeSceneAssetBridge = bridge;
}

export type BackgroundOption =
  | [number, number, number]
  | [number, number, number, number]
  | { type: 'skybox'; blur?: number; intensity?: number }
  | 'transparent';

export class ObjectNode {
  public readonly id: number;
  public name: string | null = null;
  public readonly position: Vec3;
  public readonly quaternion: Quat;
  public readonly rotation: Euler;
  public readonly scale: Vec3;

  public parent: ObjectNode | null = null;
  public readonly children: ObjectNode[] = [];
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

  /** @internal */
  static _fromImported(id: number, name: string | null): ObjectNode {
    const node = new ObjectNode(id, name);
    node._dirtyTransform = false;
    node._dirtyParent = false;
    node._dirtyState = false;
    return node;
  }

  get visible(): boolean {
    return this._visible;
  }
  set visible(v: boolean) {
    if (this._visible !== v) {
      this._visible = v;
      this._dirtyState = true;
    }
  }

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

  rotateX(rad: number): this {
    this.rotation.x += rad;
    return this;
  }

  rotateY(rad: number): this {
    this.rotation.y += rad;
    return this;
  }

  rotateZ(rad: number): this {
    this.rotation.z += rad;
    return this;
  }

  lookAt(target: Vec3 | [number, number, number], up: Vec3 | [number, number, number] = [0, 1, 0]): this {
    const t = Array.isArray(target) ? new Vec3(target[0], target[1], target[2]) : target;
    const u = Array.isArray(up) ? new Vec3(up[0], up[1], up[2]) : up;
    this.quaternion.setFromLookAt(this.position, t, u);
    return this;
  }

  findByName(name: string): ObjectNode | null {
    if (this.name === name) return this;
    for (const child of this.children) {
      const hit = child.findByName(name);
      if (hit) return hit;
    }
    return null;
  }

  add(...nodes: ObjectNode[]): this {
    for (const child of nodes) {
      if (child === this) {
        throw new GpuJsError('CYCLE_DETECTED', 'Cannot parent a node to itself');
      }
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

  traverse(visitor: (node: ObjectNode) => void): void {
    visitor(this);
    for (const child of this.children) {
      child.traverse(visitor);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.parent) {
      this.parent.remove(this);
    }
    this._onDispose?.(this.id);
  }
}

export class Mesh extends ObjectNode {
  public readonly geometry: Geometry;
  public readonly material: Material;
  public castShadow = true;
  public receiveShadow = true;

  /** @internal */
  public _meshAttachedSessions = new WeakSet<object>();

  constructor(geometry: Geometry, material: Material) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

export class Scene extends ObjectNode {
  private _background: BackgroundOption = [0.06, 0.07, 0.1, 1.0];
  private _environmentIntensity = 1.0;
  private _environmentRotation = 0.0;

  public readonly lights: Light[] = [];

  /** @internal */
  public _dirtyBackground = true;
  /** @internal */
  public _dirtyEnv = true;

  get background(): BackgroundOption {
    return this._background;
  }

  set background(value: BackgroundOption) {
    this._background = value;
    this._dirtyBackground = true;
  }

  get environmentIntensity(): number {
    return this._environmentIntensity;
  }
  set environmentIntensity(v: number) {
    if (this._environmentIntensity !== v) {
      this._environmentIntensity = v;
      this._dirtyEnv = true;
    }
  }

  get environmentRotation(): number {
    return this._environmentRotation;
  }
  set environmentRotation(rad: number) {
    if (this._environmentRotation !== rad) {
      this._environmentRotation = rad;
      this._dirtyEnv = true;
    }
  }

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
   * Loads a Radiance `.hdr` environment from a URL or `ArrayBuffer` and generates
   * GPU Compute HDR IBL cubemaps on the active `WebGPURenderer`.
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
   * Loads a glTF 2.0 binary `.glb` from a URL or `ArrayBuffer` directly in Rust,
   * attaching the imported root node to this scene and returning it.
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
    const startId = reserveNodeIdStart();
    const res = bridge.loadGlbBytes(bytes, startId);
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

async function resolveBinarySource(source: string | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const resp = await fetch(source);
  if (!resp.ok) {
    throw new GpuJsError('ASSET_DECODE_ERROR', `Failed to fetch asset '${source}': HTTP ${resp.status}`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

export abstract class Camera {
  public readonly id: number;
  public readonly position: Vec3;
  public readonly quaternion: Quat;
  public readonly rotation: Euler;
  private _layers = 1;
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

  lookAt(target: Vec3 | [number, number, number], up: Vec3 | [number, number, number] = [0, 1, 0]): this {
    const t = Array.isArray(target) ? new Vec3(target[0], target[1], target[2]) : target;
    const u = Array.isArray(up) ? new Vec3(up[0], up[1], up[2]) : up;
    this.quaternion.setFromLookAt(this.position, t, u);
    return this;
  }

  /** @internal */
  abstract _kindTag(): number;
  /** @internal */
  abstract _projectionParams(): [number, number, number, number, number, number];

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

export class PerspectiveCamera extends Camera {
  private _fovDeg: number;
  private _aspect: number;
  private _near: number;
  private _far: number;

  constructor(fovDeg = 50, aspect = 1, near = 0.05, far = 50_000) {
    super();
    this._fovDeg = fovDeg;
    this._aspect = aspect;
    this._near = near;
    this._far = far;
  }

  get fov(): number {
    return this._fovDeg;
  }
  set fov(v: number) {
    this._fovDeg = v;
    this._dirty = true;
  }

  get aspect(): number {
    return this._aspect;
  }
  set aspect(v: number) {
    this._aspect = v;
    this._dirty = true;
  }

  get near(): number {
    return this._near;
  }
  set near(v: number) {
    this._near = v;
    this._dirty = true;
  }

  get far(): number {
    return this._far;
  }
  set far(v: number) {
    this._far = v;
    this._dirty = true;
  }

  _kindTag(): number {
    return 0;
  }

  _projectionParams(): [number, number, number, number, number, number] {
    return [(this._fovDeg * Math.PI) / 180, this._aspect, this._near, this._far, 0, 0];
  }
}

export class OrthographicCamera extends Camera {
  private _left: number;
  private _right: number;
  private _top: number;
  private _bottom: number;
  private _near: number;
  private _far: number;

  constructor(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 1000) {
    super();
    this._left = left;
    this._right = right;
    this._top = top;
    this._bottom = bottom;
    this._near = near;
    this._far = far;
  }

  setBounds(left: number, right: number, top: number, bottom: number): this {
    this._left = left;
    this._right = right;
    this._top = top;
    this._bottom = bottom;
    this._dirty = true;
    return this;
  }

  _kindTag(): number {
    return 1;
  }

  _projectionParams(): [number, number, number, number, number, number] {
    return [this._left, this._right, this._bottom, this._top, this._near, this._far];
  }
}
