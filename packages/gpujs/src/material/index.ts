import { Texture } from '../texture/index.js';

export type CullMode = 'back' | 'front' | 'none';
export type AlphaMode = 'opaque' | 'mask' | 'blend';

export interface BasicMaterialOptions {
  color?: [number, number, number] | [number, number, number, number];
  cullMode?: CullMode;
}

export interface PbrMaterialOptions {
  baseColor?: [number, number, number] | [number, number, number, number];
  metallic?: number;
  roughness?: number;
  normalScale?: number;
  occlusionStrength?: number;
  emissive?: [number, number, number];
  alphaCutoff?: number;
  alphaMode?: AlphaMode;
  cullMode?: CullMode;
  baseColorMap?: Texture | null;
  normalMap?: Texture | null;
  metallicRoughnessMap?: Texture | null;
  occlusionMap?: Texture | null;
  emissiveMap?: Texture | null;
}

let nextMaterialId = 1;

function cullModeToU32(mode: CullMode): number {
  if (mode === 'front') return 1;
  if (mode === 'none') return 2;
  return 0;
}

function alphaModeToU32(mode: AlphaMode): number {
  if (mode === 'mask') return 1;
  if (mode === 'blend') return 2;
  return 0;
}

export class BasicMaterial {
  public readonly id: number;
  public readonly color: [number, number, number, number];
  public readonly cullMode: CullMode;
  public disposed = false;

  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/**
 * Metallic-Roughness PBR material supporting HDR IBL, multi-lights, normal maps, AO, emissive,
 * alpha cutoff/blending, and zero-stutter runtime scalar parameter updates.
 */
export class PbrMaterial {
  public readonly id: number;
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

  public baseColorMap: Texture | null;
  public normalMap: Texture | null;
  public metallicRoughnessMap: Texture | null;
  public occlusionMap: Texture | null;
  public emissiveMap: Texture | null;

  /** @internal */
  public _dirty = true;
  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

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

  get baseColor(): [number, number, number, number] {
    return this._baseColor;
  }
  set baseColor(c: [number, number, number] | [number, number, number, number]) {
    this._baseColor = [c[0], c[1], c[2], c[3] ?? 1];
    this._dirty = true;
  }

  get metallic(): number {
    return this._metallic;
  }
  set metallic(v: number) {
    this._metallic = v;
    this._dirty = true;
  }

  get roughness(): number {
    return this._roughness;
  }
  set roughness(v: number) {
    this._roughness = v;
    this._dirty = true;
  }

  get normalScale(): number {
    return this._normalScale;
  }
  set normalScale(v: number) {
    this._normalScale = v;
    this._dirty = true;
  }

  get occlusionStrength(): number {
    return this._occlusionStrength;
  }
  set occlusionStrength(v: number) {
    this._occlusionStrength = v;
    this._dirty = true;
  }

  get emissive(): [number, number, number] {
    return this._emissive;
  }
  set emissive(v: [number, number, number]) {
    this._emissive = [v[0], v[1], v[2]];
    this._dirty = true;
  }

  get alphaCutoff(): number {
    return this._alphaCutoff;
  }
  set alphaCutoff(v: number) {
    this._alphaCutoff = v;
    this._dirty = true;
  }

  get alphaMode(): AlphaMode {
    return this._alphaMode;
  }
  set alphaMode(v: AlphaMode) {
    this._alphaMode = v;
    this._dirty = true;
  }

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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

export type Material = BasicMaterial | PbrMaterial;
