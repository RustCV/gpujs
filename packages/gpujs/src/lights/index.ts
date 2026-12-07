import { Vec3 } from '../math/index.js';

let nextLightId = 1;

/** Supported directional shadow map resolutions in texels. */
export type ShadowMapSize = 512 | 1024 | 2048 | 4096;

/** Orthographic light-space frustum bounds for directional shadow mapping. */
export interface DirectionalShadowBounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
  near: number;
  far: number;
}

/** Constructor options for {@link DirectionalLight}. */
export interface DirectionalLightOptions {
  /** Linear RGB light color (default `[1, 1, 1]`). */
  color?: [number, number, number];
  /** Luminous intensity multiplier (default `2.0`). */
  intensity?: number;
  /** Direction vector toward the light source (default `[0.6, 0.8, 0.5]`). */
  direction?: [number, number, number];
  /** Whether this directional light casts shadows (default `false`). */
  castShadow?: boolean;
  /** Directional shadow map resolution (`512 | 1024 | 2048 | 4096`, default `2048`). */
  shadowMapSize?: ShadowMapSize;
  /** Orthographic shadow frustum bounds (default `[-15..15, -15..15, 0.1..60]`). */
  shadowBounds?: Partial<DirectionalShadowBounds>;
  /** Reverse-Z constant depth bias added during PCF comparison (default `0.0005`). */
  depthBias?: number;
  /** Normal-offset bias in shadow-map texels (default `1.5`). */
  normalBias?: number;
}

/** Constructor options for {@link PointLight}. */
export interface PointLightOptions {
  /** Linear RGB light color (default `[1, 1, 1]`). */
  color?: [number, number, number];
  /** Luminous intensity multiplier (default `10.0`). */
  intensity?: number;
  /** World-space light position (default `[0, 3, 0]`). */
  position?: [number, number, number];
  /** Maximum attenuation distance in world units (default `20.0`). */
  range?: number;
}

/** Constructor options for {@link SpotLight}. */
export interface SpotLightOptions {
  /** Linear RGB light color (default `[1, 1, 1]`). */
  color?: [number, number, number];
  /** Luminous intensity multiplier (default `15.0`). */
  intensity?: number;
  /** World-space light position (default `[0, 5, 5]`). */
  position?: [number, number, number];
  /** World-space emission direction vector (default `[0, -0.7, -0.7]`). */
  direction?: [number, number, number];
  /** Maximum attenuation distance in world units (default `25.0`). */
  range?: number;
  /** Inner full-intensity cone half-angle in radians (default `0.3`). */
  innerConeAngleRad?: number;
  /** Outer falloff cutoff cone half-angle in radians (default `0.55`). */
  outerConeAngleRad?: number;
}

/**
 * Base class for analytic PBR light sources added to a {@link Scene}.
 *
 * All reactive properties (`position`, `direction`, `color`, `intensity`, `enabled`)
 * mark the light dirty so {@link WebGPURenderer} streams a 68-byte `UPDATE_LIGHT`
 * command only on frames where parameters actually change.
 */
export abstract class Light {
  /** Unique monotonic client resource ID referenced in binary commands. */
  public readonly id: number;
  /** Reactive world-space position vector (used by point and spot lights). */
  public readonly position: Vec3;
  /** Reactive world-space direction vector (used by directional and spot lights). */
  public readonly direction: Vec3;
  /** `true` once {@link dispose} has been called. */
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

  /**
   * Initializes shared light state and wires dirty-tracking callbacks onto `position` and `direction`.
   */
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

  /** Linear RGB light color. */
  get color(): [number, number, number] {
    return this._color;
  }
  set color(c: [number, number, number]) {
    this._color = [c[0], c[1], c[2]];
    this._dirty = true;
  }

  /** Radiant intensity multiplier. */
  get intensity(): number {
    return this._intensity;
  }
  set intensity(v: number) {
    this._intensity = v;
    this._dirty = true;
  }

  /** Enables or disables this light without removing it from the scene. */
  get enabled(): boolean {
    return this._enabled;
  }
  set enabled(v: boolean) {
    this._enabled = v;
    this._dirty = true;
  }

  /** @internal Wire kind tag (`0` = directional, `1` = point, `2` = spot). */
  abstract _kindTag(): number;
  /** @internal */
  public _castShadow(): boolean {
    return false;
  }
  /** @internal */
  public _range(): number {
    return 0;
  }
  /** @internal Returns `[cos(innerConeAngle), cos(outerConeAngle)]` for spot light shaders. */
  public _coneCos(): [number, number] {
    return [1, 0];
  }

  /**
   * Marks this light disposed and enqueues a `DESTROY_LIGHT` command on the owning renderer.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/**
 * Infinite-distance parallel directional light (e.g. sunlight) with optional shadow casting.
 */
export class DirectionalLight extends Light {
  private _castShadowVal: boolean;
  private _shadowMapSize: ShadowMapSize;
  private _shadowBounds: DirectionalShadowBounds;
  private _depthBias: number;
  private _normalBias: number;
  /** @internal */
  public _dirtyShadow = true;

  /**
   * Creates a directional light.
   *
   * @param options - Optional color, intensity, direction, and Reverse-Z shadow configuration.
   */
  constructor(options: DirectionalLightOptions = {}) {
    super(
      options.color ?? [1, 1, 1],
      options.intensity ?? 2.0,
      [0, 10, 0],
      options.direction ?? [0.6, 0.8, 0.5],
    );
    this._castShadowVal = options.castShadow ?? false;
    this._shadowMapSize = options.shadowMapSize ?? 2048;
    this._shadowBounds = {
      left: options.shadowBounds?.left ?? -15,
      right: options.shadowBounds?.right ?? 15,
      bottom: options.shadowBounds?.bottom ?? -15,
      top: options.shadowBounds?.top ?? 15,
      near: options.shadowBounds?.near ?? 0.1,
      far: options.shadowBounds?.far ?? 60,
    };
    this._depthBias = options.depthBias ?? 0.0005;
    this._normalBias = options.normalBias ?? 1.5;
  }

  /** Whether this directional light participates in shadow map generation. */
  get castShadow(): boolean {
    return this._castShadowVal;
  }
  set castShadow(v: boolean) {
    this._castShadowVal = v;
    this._dirty = true;
  }

  /** Shadow map resolution (`512 | 1024 | 2048 | 4096`). */
  get shadowMapSize(): ShadowMapSize {
    return this._shadowMapSize;
  }
  set shadowMapSize(v: ShadowMapSize) {
    this._shadowMapSize = v;
    this._dirtyShadow = true;
  }

  /** Orthographic shadow frustum bounds. */
  get shadowBounds(): Readonly<DirectionalShadowBounds> {
    return this._shadowBounds;
  }
  set shadowBounds(b: Partial<DirectionalShadowBounds>) {
    this._shadowBounds = { ...this._shadowBounds, ...b };
    this._dirtyShadow = true;
  }

  /** Reverse-Z constant depth bias. */
  get depthBias(): number {
    return this._depthBias;
  }
  set depthBias(v: number) {
    this._depthBias = v;
    this._dirtyShadow = true;
  }

  /** Normal-offset bias in shadow-map texels. */
  get normalBias(): number {
    return this._normalBias;
  }
  set normalBias(v: number) {
    this._normalBias = v;
    this._dirtyShadow = true;
  }

  /** @internal */
  _kindTag(): number {
    return 0;
  }

  /** @internal */
  override _castShadow(): boolean {
    return this._castShadowVal;
  }
}

/**
 * Omnidirectional point light with physically-inspired distance attenuation over {@link range}.
 */
export class PointLight extends Light {
  private _rangeVal: number;

  /**
   * Creates a point light.
   *
   * @param options - Optional color, intensity, world position, and range.
   */
  constructor(options: PointLightOptions = {}) {
    super(
      options.color ?? [1, 1, 1],
      options.intensity ?? 10.0,
      options.position ?? [0, 3, 0],
      [0, -1, 0],
    );
    this._rangeVal = options.range ?? 20.0;
  }

  /** Attenuation cutoff distance in world units. */
  get range(): number {
    return this._rangeVal;
  }
  set range(v: number) {
    this._rangeVal = v;
    this._dirty = true;
  }

  /** @internal */
  _kindTag(): number {
    return 1;
  }

  /** @internal */
  override _range(): number {
    return this._rangeVal;
  }
}

/**
 * Conical spotlight with smooth angular falloff between `innerConeAngleRad` and `outerConeAngleRad`
 * and distance attenuation over {@link range}.
 */
export class SpotLight extends Light {
  private _rangeVal: number;
  private _innerConeAngleRad: number;
  private _outerConeAngleRad: number;

  /**
   * Creates a spotlight.
   *
   * @param options - Optional color, intensity, position, direction, range, and cone half-angles.
   */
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

  /** Attenuation cutoff distance in world units. */
  get range(): number {
    return this._rangeVal;
  }
  set range(v: number) {
    this._rangeVal = v;
    this._dirty = true;
  }

  /** Inner cone half-angle in radians (full intensity inside this cone). */
  get innerConeAngleRad(): number {
    return this._innerConeAngleRad;
  }
  set innerConeAngleRad(v: number) {
    this._innerConeAngleRad = v;
    this._dirty = true;
  }

  /** Outer cone half-angle in radians (intensity smoothly reaches zero at this boundary). */
  get outerConeAngleRad(): number {
    return this._outerConeAngleRad;
  }
  set outerConeAngleRad(v: number) {
    this._outerConeAngleRad = v;
    this._dirty = true;
  }

  /** @internal */
  _kindTag(): number {
    return 2;
  }

  /** @internal */
  override _range(): number {
    return this._rangeVal;
  }

  /** @internal Precomputes `[cos(inner), cos(outer)]` on CPU to avoid trig inside the fragment shader. */
  override _coneCos(): [number, number] {
    return [Math.cos(this._innerConeAngleRad), Math.cos(this._outerConeAngleRad)];
  }
}
