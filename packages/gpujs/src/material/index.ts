import { CustomShaderMaterial } from './custom-shader-material.js';
import { Texture } from '../texture/index.js';

/** Face culling mode applied during rasterization (`'back'` default, `'front'`, or `'none'` for double-sided). */
export type CullMode = 'back' | 'front' | 'none';

/**
 * glTF 2.0 alpha compositing mode:
 * - `'opaque'`: Alpha ignored; writes depth.
 * - `'mask'`: Fragments with `alpha < alphaCutoff` are discarded.
 * - `'blend'`: Standard alpha blending over the color target.
 */
export type AlphaMode = 'opaque' | 'mask' | 'blend';

/** Constructor options for {@link BasicMaterial}. */
export interface BasicMaterialOptions {
  /** Linear RGBA or RGB color factor (default `[1, 1, 1, 1]`). */
  color?: [number, number, number] | [number, number, number, number];
  /** Face culling mode (default `'back'`). */
  cullMode?: CullMode;
}

/** Constructor options for {@link PbrMaterial} following the glTF 2.0 Metallic-Roughness model. */
export interface PbrMaterialOptions {
  /** Linear RGBA or RGB base color multiplier (default `[1, 1, 1, 1]`). */
  baseColor?: [number, number, number] | [number, number, number, number];
  /** Metallic factor in `[0, 1]` (`0` = dielectric, `1` = metal; default `0.0`). */
  metallic?: number;
  /** Perceptual roughness factor in `[0, 1]` (`0` = mirror smooth, `1` = matte; default `0.5`). */
  roughness?: number;
  /** Scalar multiplier applied to tangent-space normal map XY perturbation (default `1.0`). */
  normalScale?: number;
  /** Ambient occlusion strength in `[0, 1]` when {@link occlusionMap} is bound (default `1.0`). */
  occlusionStrength?: number;
  /** Linear RGB emissive radiance factor (default `[0, 0, 0]`). */
  emissive?: [number, number, number];
  /** Alpha discard threshold used when `alphaMode === 'mask'` (default `0.5`). */
  alphaCutoff?: number;
  /** Transparency compositing mode (default `'opaque'`). */
  alphaMode?: AlphaMode;
  /** Face culling mode (default `'back'`). */
  cullMode?: CullMode;
  /** Optional sRGB base color (albedo) texture. */
  baseColorMap?: Texture | null;
  /** Optional linear tangent-space normal map texture. */
  normalMap?: Texture | null;
  /** Optional linear texture with roughness in `G` and metallic in `B` (glTF 2.0 convention). */
  metallicRoughnessMap?: Texture | null;
  /** Optional linear ambient occlusion texture sampled from the `R` channel. */
  occlusionMap?: Texture | null;
  /** Optional sRGB emissive texture. */
  emissiveMap?: Texture | null;
}

let nextMaterialId = 1;

/** Encodes {@link CullMode} into its wire `u32` tag (`0` = back, `1` = front, `2` = none). */
function cullModeToU32(mode: CullMode): number {
  if (mode === 'front') return 1;
  if (mode === 'none') return 2;
  return 0;
}

/** Encodes {@link AlphaMode} into its wire `u32` tag (`0` = opaque, `1` = mask, `2` = blend). */
function alphaModeToU32(mode: AlphaMode): number {
  if (mode === 'mask') return 1;
  if (mode === 'blend') return 2;
  return 0;
}

/**
 * Unlit constant-color material suitable for debug visualization, UI geometry,
 * and lightweight flat-shaded scenes.
 */
export class BasicMaterial {
  /** Unique monotonic client resource ID referenced in binary commands. */
  public readonly id: number;
  /** Linear RGBA color `[r, g, b, a]`. */
  public readonly color: [number, number, number, number];
  /** Rasterizer face culling mode. */
  public readonly cullMode: CullMode;
  /** `true` once {@link dispose} has been called; disposed materials cannot be rendered. */
  public disposed = false;

  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  /**
   * Creates an unlit basic material.
   *
   * @param options - Optional color and culling configuration.
   */
  constructor(options: BasicMaterialOptions = {}) {
    this.id = nextMaterialId++;
    const c = options.color ?? [1, 1, 1, 1];
    this.color = [c[0], c[1], c[2], c[3] ?? 1];
    this.cullMode = options.cullMode ?? 'back';
  }

  /** @internal */
  public _cullModeU32(): number {
    return cullModeToU32(this.cullMode);
  }

  /**
   * Marks this material disposed and enqueues `DESTROY_MATERIAL` to release its GPU uniform buffer.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/**
 * Metallic-Roughness PBR material supporting HDR IBL, multi-lights, normal maps, AO, emissive,
 * alpha cutoff/blending, and zero-stutter runtime scalar parameter updates.
 *
 * Mutating any reactive property setter (`baseColor`, `metallic`, `roughness`, etc.) sets an
 * internal dirty flag so the renderer emits a compact `UPDATE_PBR_MATERIAL` command on the
 * next frame without rebuilding render pipelines.
 */
export class PbrMaterial {
  /** Unique monotonic client resource ID referenced in binary commands. */
  public readonly id: number;
  /** `true` once {@link dispose} has been called; disposed materials cannot be rendered. */
  public disposed = false;

  private _baseColor: [number, number, number, number];
  private _metallic: number;
  private _roughness: number;
  private _normalScale: number;
  private _occlusionStrength: number;
  private _emissive: [number, number, number];
  private _alphaCutoff: number;
  private _alphaMode: AlphaMode;
  private _cullMode: CullMode;

  /** Optional sRGB base color (albedo) texture. */
  public baseColorMap: Texture | null;
  /** Optional linear tangent-space normal map texture. */
  public normalMap: Texture | null;
  /** Optional linear metallic (`B`) + roughness (`G`) texture. */
  public metallicRoughnessMap: Texture | null;
  /** Optional linear ambient occlusion (`R`) texture. */
  public occlusionMap: Texture | null;
  /** Optional sRGB emissive texture. */
  public emissiveMap: Texture | null;

  /** @internal */
  public _dirty = true;
  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  /**
   * Creates a Metallic-Roughness PBR material.
   *
   * @param options - Optional PBR scalar factors, modes, and texture maps.
   */
  constructor(options: PbrMaterialOptions = {}) {
    this.id = nextMaterialId++;
    const c = options.baseColor ?? [1, 1, 1, 1];
    this._baseColor = [c[0], c[1], c[2], c[3] ?? 1];
    this._metallic = options.metallic ?? 0.0;
    this._roughness = options.roughness ?? 0.5;
    this._normalScale = options.normalScale ?? 1.0;
    this._occlusionStrength = options.occlusionStrength ?? 1.0;
    this._emissive = options.emissive ?? [0, 0, 0];
    this._alphaCutoff = options.alphaCutoff ?? 0.5;
    this._alphaMode = options.alphaMode ?? 'opaque';
    this._cullMode = options.cullMode ?? 'back';
    this.baseColorMap = options.baseColorMap ?? null;
    this.normalMap = options.normalMap ?? null;
    this.metallicRoughnessMap = options.metallicRoughnessMap ?? null;
    this.occlusionMap = options.occlusionMap ?? null;
    this.emissiveMap = options.emissiveMap ?? null;
  }

  /** Linear RGBA base color factor (accepts RGB or RGBA on assignment). */
  get baseColor(): [number, number, number, number] {
    return this._baseColor;
  }
  set baseColor(c: [number, number, number] | [number, number, number, number]) {
    this._baseColor = [c[0], c[1], c[2], c[3] ?? 1];
    this._dirty = true;
  }

  /** Metallic factor in `[0, 1]`. */
  get metallic(): number {
    return this._metallic;
  }
  set metallic(v: number) {
    this._metallic = v;
    this._dirty = true;
  }

  /** Perceptual roughness factor in `[0, 1]`. */
  get roughness(): number {
    return this._roughness;
  }
  set roughness(v: number) {
    this._roughness = v;
    this._dirty = true;
  }

  /** Normal map strength multiplier. */
  get normalScale(): number {
    return this._normalScale;
  }
  set normalScale(v: number) {
    this._normalScale = v;
    this._dirty = true;
  }

  /** Ambient occlusion strength in `[0, 1]`. */
  get occlusionStrength(): number {
    return this._occlusionStrength;
  }
  set occlusionStrength(v: number) {
    this._occlusionStrength = v;
    this._dirty = true;
  }

  /** Linear RGB emissive radiance factor. */
  get emissive(): [number, number, number] {
    return this._emissive;
  }
  set emissive(v: [number, number, number]) {
    this._emissive = [v[0], v[1], v[2]];
    this._dirty = true;
  }

  /** Alpha cutoff threshold used when {@link alphaMode} is `'mask'`. */
  get alphaCutoff(): number {
    return this._alphaCutoff;
  }
  set alphaCutoff(v: number) {
    this._alphaCutoff = v;
    this._dirty = true;
  }

  /** Alpha compositing mode (`'opaque'`, `'mask'`, or `'blend'`). */
  get alphaMode(): AlphaMode {
    return this._alphaMode;
  }
  set alphaMode(v: AlphaMode) {
    this._alphaMode = v;
    this._dirty = true;
  }

  /** Face culling mode (`'back'`, `'front'`, or `'none'`). */
  get cullMode(): CullMode {
    return this._cullMode;
  }
  set cullMode(v: CullMode) {
    this._cullMode = v;
    this._dirty = true;
  }

  /** @internal */
  public _alphaModeU32(): number {
    return alphaModeToU32(this._alphaMode);
  }

  /** @internal */
  public _cullModeU32(): number {
    return cullModeToU32(this._cullMode);
  }

  /**
   * Marks this material disposed and enqueues `DESTROY_MATERIAL` to free its GPU uniform/bind group state.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/** Union of all supported material types accepted by {@link Mesh} and {@link InstancedPool}. */
export type Material = BasicMaterial | PbrMaterial | CustomShaderMaterial;

export {
  CustomShaderMaterial,
  type CustomShaderMaterialOptions,
  type CustomShaderMode,
  type CustomUniformValue,
} from './custom-shader-material.js';
