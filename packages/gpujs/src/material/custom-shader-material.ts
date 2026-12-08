import { type AlphaMode, type CullMode } from './index.js';

/** Authoring mode for {@link CustomShaderMaterial}. */
export type CustomShaderMode = 'raw' | 'pbr-hook';

/** Uniform value accepted by {@link CustomShaderMaterial.setUniform} (packed into a 16-byte `vec4<f32>` slot). */
export type CustomUniformValue =
  | number
  | [number, number]
  | [number, number, number]
  | [number, number, number, number]
  | Float32Array;

/** Constructor options for {@link CustomShaderMaterial}. */
export interface CustomShaderMaterialOptions {
  /** `'raw'` for full vertex/fragment WGSL, or `'pbr-hook'` to extend the standard PBR + IBL + Shadow shader. */
  mode: CustomShaderMode;
  /** Raw mode `@vertex fn vs_main(...)` WGSL source. */
  vertexWgsl?: string;
  /** Raw mode `@fragment fn fs_main(...)` WGSL source. */
  fragmentWgsl?: string;
  /** Optional GLSL ES 3.00 vertex shader used when running on the WebGL2 compatibility backend. */
  vertexGlsl?: string;
  /** Optional GLSL ES 3.00 fragment shader used when running on the WebGL2 compatibility backend. */
  fragmentGlsl?: string;
  /** PBR-Hook mode `fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32>` WGSL source. */
  vertexHookWgsl?: string;
  /** PBR-Hook mode `fn hook_fragment(f: PbrHookFragmentInput) -> PbrHookFragmentInput` WGSL source. */
  fragmentHookWgsl?: string;
  /** Optional initial uniform map keyed by name (assigned deterministic slots `0..15` in insertion order). */
  uniforms?: Record<string, CustomUniformValue>;
  /** Base linear RGBA albedo (used in `'pbr-hook'` mode, default `[1, 1, 1, 1]`). */
  baseColor?: [number, number, number, number];
  /** Base metallic factor in `[0, 1]` (used in `'pbr-hook'` mode, default `0.0`). */
  metallic?: number;
  /** Base roughness factor in `[0.04, 1]` (used in `'pbr-hook'` mode, default `0.5`). */
  roughness?: number;
  /** Alpha compositing mode (`'opaque'`, `'mask'`, or `'blend'`). */
  alphaMode?: AlphaMode;
  /** Face culling mode (`'back'`, `'front'`, or `'none'`). */
  cullMode?: CullMode;
}

/** Shared monotonic ID allocator imported lazily via factory to stay collision-free with Basic/Pbr materials. */
let nextCustomMaterialId = 100_000;

function packUniformVec4(v: CustomUniformValue): [number, number, number, number] {
  if (typeof v === 'number') {
    return [v, 0, 0, 0];
  }
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0];
}

/**
 * Dual-mode Custom WGSL Material (`FR-003`, `FR-004`).
 *
 * - **`mode: 'raw'`**: Author complete `@vertex fn vs_main` and `@fragment fn fs_main` WGSL while
 *   receiving engine `@group(0)` (`frame`, `lights`, IBL), `@group(1) @binding(0)`
 *   (`custom: array<vec4<f32>, 16>`), and `@group(2)` (`objects[]`, `visible_indices[]`).
 * - **`mode: 'pbr-hook'`**: Supply lightweight `hook_vertex` and/or `hook_fragment` functions
 *   spliced directly into the engine's PBR + IBL + Reverse-Z PCF Shadow pipelines.
 *
 * Compile asynchronously with `await renderer.compileCustomMaterial(mat)` to receive structured
 * non-destructive {@link GpuJsError} (`SHADER_COMPILATION_ERROR`) diagnostics with WGSL line numbers.
 */
export class CustomShaderMaterial {
  /** Unique monotonic client resource ID referenced in binary commands. */
  public readonly id: number;
  /** Authoring mode (`'raw'` or `'pbr-hook'`). */
  public readonly mode: CustomShaderMode;
  /** Vertex WGSL (`vertexWgsl` in raw mode, `vertexHookWgsl` in pbr-hook mode). */
  public readonly vertexWgsl: string;
  /** Fragment WGSL (`fragmentWgsl` in raw mode, `fragmentHookWgsl` in pbr-hook mode). */
  public readonly fragmentWgsl: string;
  /** Optional GLSL ES 3.00 vertex shader override for WebGL2 compatibility mode. */
  public readonly vertexGlsl?: string;
  /** Optional GLSL ES 3.00 fragment shader override for WebGL2 compatibility mode. */
  public readonly fragmentGlsl?: string;
  /** Base linear RGBA color (used in `'pbr-hook'` mode). */
  public readonly baseColor: [number, number, number, number];
  /** Base metallic factor (used in `'pbr-hook'` mode). */
  public readonly metallic: number;
  /** Base roughness factor (used in `'pbr-hook'` mode). */
  public readonly roughness: number;
  /** Alpha compositing mode. */
  public readonly alphaMode: AlphaMode;
  /** Face culling mode. */
  public readonly cullMode: CullMode;
  /** `true` once {@link dispose} has been called. */
  public disposed = false;

  /** Contiguous 64-float (`16 × vec4<f32>`) uniform staging buffer. */
  public readonly _uniformData = new Float32Array(64);
  /** Name -> slot index (`0..15`) lookup table built from `options.uniforms`. */
  private readonly _nameToSlot = new Map<string, number>();
  /** @internal Dirty uniform slots queued for batched `UPDATE_CUSTOM_UNIFORM` flush. */
  public readonly _dirtySlots = new Set<number>();
  /** @internal Tracks renderer sessions in which this custom material compiled cleanly. */
  public _compiledSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  constructor(options: CustomShaderMaterialOptions) {
    this.id = nextCustomMaterialId++;
    this.mode = options.mode;
    this.vertexWgsl =
      options.mode === 'pbr-hook' ? (options.vertexHookWgsl ?? '') : (options.vertexWgsl ?? '');
    this.fragmentWgsl =
      options.mode === 'pbr-hook'
        ? (options.fragmentHookWgsl ?? '')
        : (options.fragmentWgsl ?? '');
    this.vertexGlsl = options.vertexGlsl;
    this.fragmentGlsl = options.fragmentGlsl;
    this.baseColor = options.baseColor ? [...options.baseColor] : [1, 1, 1, 1];
    this.metallic = options.metallic ?? 0.0;
    this.roughness = options.roughness ?? 0.5;
    this.alphaMode = options.alphaMode ?? 'opaque';
    this.cullMode = options.cullMode ?? 'back';

    if (options.uniforms) {
      let slot = 0;
      for (const [name, val] of Object.entries(options.uniforms)) {
        if (slot >= 16) break;
        this._nameToSlot.set(name, slot);
        const packed = packUniformVec4(val);
        this._uniformData.set(packed, slot * 4);
        slot++;
      }
    }
  }

  /**
   * Updates a custom `vec4<f32>` uniform slot by registered name or explicit numeric slot (`0..15`).
   * Changes are batched into the Binary Command Buffer on the next render frame (`0x37`).
   */
  setUniform(nameOrSlot: string | number, value: CustomUniformValue): this {
    const slot =
      typeof nameOrSlot === 'number' ? nameOrSlot : (this._nameToSlot.get(nameOrSlot) ?? -1);
    if (slot < 0 || slot >= 16) return this;
    const packed = packUniformVec4(value);
    this._uniformData.set(packed, slot * 4);
    this._dirtySlots.add(slot);
    return this;
  }

  /** @internal */
  public _alphaModeU32(): number {
    return this.alphaMode === 'mask' ? 1 : this.alphaMode === 'blend' ? 2 : 0;
  }

  /** @internal */
  public _cullModeU32(): number {
    return this.cullMode === 'front' ? 1 : this.cullMode === 'none' ? 2 : 0;
  }

  /** Disposes this material and enqueues `DESTROY_MATERIAL`. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}
