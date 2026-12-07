import { Vec3 } from '../math/index.js';

let nextLightId = 1;

export interface DirectionalLightOptions {
  color?: [number, number, number];
  intensity?: number;
  direction?: [number, number, number];
  castShadow?: boolean;
}

export interface PointLightOptions {
  color?: [number, number, number];
  intensity?: number;
  position?: [number, number, number];
  range?: number;
}

export interface SpotLightOptions {
  color?: [number, number, number];
  intensity?: number;
  position?: [number, number, number];
  direction?: [number, number, number];
  range?: number;
  innerConeAngleRad?: number;
  outerConeAngleRad?: number;
}

export abstract class Light {
  public readonly id: number;
  public readonly position: Vec3;
  public readonly direction: Vec3;
  public disposed = false;

  private _color: [number, number, number];
  private _intensity: number;
  private _enabled = true;

  /** @internal */
  public _dirty = true;
  /** @internal */
  public _createdSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  constructor(
    color: [number, number, number] = [1, 1, 1],
    intensity = 1,
    position: [number, number, number] = [0, 5, 0],
    direction: [number, number, number] = [0.5, 1, 0.5],
  ) {
    this.id = nextLightId++;
    const mark = () => {
      this._dirty = true;
    };
    this.position = new Vec3(position[0], position[1], position[2], mark);
    this.direction = new Vec3(direction[0], direction[1], direction[2], mark);
    this._color = [color[0], color[1], color[2]];
    this._intensity = intensity;
  }

  get color(): [number, number, number] {
    return this._color;
  }
  set color(c: [number, number, number]) {
    this._color = [c[0], c[1], c[2]];
    this._dirty = true;
  }

  get intensity(): number {
    return this._intensity;
  }
  set intensity(v: number) {
    this._intensity = v;
    this._dirty = true;
  }

  get enabled(): boolean {
    return this._enabled;
  }
  set enabled(v: boolean) {
    this._enabled = v;
    this._dirty = true;
  }

  /** @internal */
  abstract _kindTag(): number;
  /** @internal */
  public _castShadow(): boolean {
    return false;
  }
  /** @internal */
  public _range(): number {
    return 0;
  }
  /** @internal */
  public _coneCos(): [number, number] {
    return [1, 0];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

export class DirectionalLight extends Light {
  private _castShadowVal: boolean;

  constructor(options: DirectionalLightOptions = {}) {
    super(
      options.color ?? [1, 1, 1],
      options.intensity ?? 2.0,
      [0, 10, 0],
      options.direction ?? [0.6, 0.8, 0.5],
    );
    this._castShadowVal = options.castShadow ?? false;
  }

  get castShadow(): boolean {
    return this._castShadowVal;
  }
  set castShadow(v: boolean) {
    this._castShadowVal = v;
    this._dirty = true;
  }

  _kindTag(): number {
    return 0;
  }

  override _castShadow(): boolean {
    return this._castShadowVal;
  }
}

export class PointLight extends Light {
  private _rangeVal: number;

  constructor(options: PointLightOptions = {}) {
    super(
      options.color ?? [1, 1, 1],
      options.intensity ?? 10.0,
      options.position ?? [0, 3, 0],
      [0, -1, 0],
    );
    this._rangeVal = options.range ?? 20.0;
  }

  get range(): number {
    return this._rangeVal;
  }
  set range(v: number) {
    this._rangeVal = v;
    this._dirty = true;
  }

  _kindTag(): number {
    return 1;
  }

  override _range(): number {
    return this._rangeVal;
  }
}

export class SpotLight extends Light {
  private _rangeVal: number;
  private _innerConeAngleRad: number;
  private _outerConeAngleRad: number;

  constructor(options: SpotLightOptions = {}) {
    super(
      options.color ?? [1, 1, 1],
      options.intensity ?? 15.0,
      options.position ?? [0, 5, 5],
      options.direction ?? [0, -0.7, -0.7],
    );
    this._rangeVal = options.range ?? 25.0;
    this._innerConeAngleRad = options.innerConeAngleRad ?? 0.3;
    this._outerConeAngleRad = options.outerConeAngleRad ?? 0.55;
  }

  get range(): number {
    return this._rangeVal;
  }
  set range(v: number) {
    this._rangeVal = v;
    this._dirty = true;
  }

  get innerConeAngleRad(): number {
    return this._innerConeAngleRad;
  }
  set innerConeAngleRad(v: number) {
    this._innerConeAngleRad = v;
    this._dirty = true;
  }

  get outerConeAngleRad(): number {
    return this._outerConeAngleRad;
  }
  set outerConeAngleRad(v: number) {
    this._outerConeAngleRad = v;
    this._dirty = true;
  }

  _kindTag(): number {
    return 2;
  }

  override _range(): number {
    return this._rangeVal;
  }

  override _coneCos(): [number, number] {
    return [Math.cos(this._innerConeAngleRad), Math.cos(this._outerConeAngleRad)];
  }
}
