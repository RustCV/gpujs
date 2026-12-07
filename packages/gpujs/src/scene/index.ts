import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { BasicMaterial } from '../material/index.js';
import { Euler, Quat, Vec3 } from '../math/index.js';

let nextNodeId = 1;
let nextCameraId = 1;

export class ObjectNode {
  public readonly id: number;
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

  constructor() {
    this.id = nextNodeId++;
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
  public readonly material: BasicMaterial;
  public castShadow = true;
  public receiveShadow = true;

  /** @internal */
  public _meshAttachedSessions = new WeakSet<object>();

  constructor(geometry: Geometry, material: BasicMaterial) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

export class Scene extends ObjectNode {
  private _background: [number, number, number, number] = [0.06, 0.07, 0.1, 1.0];
  /** @internal */
  public _dirtyBackground = true;

  get background(): [number, number, number, number] {
    return this._background;
  }

  set background(color: [number, number, number] | [number, number, number, number]) {
    this._background = [color[0], color[1], color[2], color[3] ?? 1.0];
    this._dirtyBackground = true;
  }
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
