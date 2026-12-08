/**
 * Shared Dual-Backend Contract (`ADR-011`, Constitution v1.2).
 *
 * Defines the strict architectural boundary separating the user-facing TypeScript SDK
 * (`WebGPURenderer`, `Scene`, `InstancedPool`, etc.) from the two physically isolated
 * concrete rendering engines:
 * - {@link WasmWebGpuBackend}: Primary Rust + `wgpu` WebGPU engine (`gpujs-wasm`).
 * - `WebGl2Backend`: Dynamically lazy-loaded pure-TypeScript WebGL2 compatibility backend
 *   (`packages/gpujs/src/backends/webgl2/`), never fetched on WebGPU-capable browsers.
 *
 * Both implementations decode the exact same 4-byte-aligned little-endian binary Command
 * Buffer emitted by {@link CommandEncoder}, preserving 100% SDK API parity.
 */
import type {
  JsFrameStats,
  JsGltfImportResult,
  JsPickHit,
  JsPickId,
  JsRaycastHit,
} from '../wasm-loader.js';

/** Active rendering backend selected by {@link WebGPURenderer.create} (`renderer.backend`). */
export type RendererBackendKind = 'webgpu' | 'webgl2';

/** Fallback behavior when WebGPU is unavailable or cannot acquire an adapter (`'webgl2'` default). */
export type RendererFallbackMode = 'webgl2' | 'none';

/** Explicit backend selection preference for {@link WebGPURendererOptions.backend} (`'auto'` default). */
export type RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2';

/**
 * Normalized shader compilation payload passed from {@link WebGPURenderer.compileCustomMaterial}
 * to {@link RenderBackend.createCustomMaterialAsync}.
 *
 * - On WebGPU (`WasmWebGpuBackend`): compiles `vertexWgsl` / `fragmentWgsl` inside a
 *   non-destructive validation error scope (`push_error_scope`).
 * - On WebGL2 (`WebGl2Backend`): compiles optional GLSL ES 3.00 `vertexGlsl` / `fragmentGlsl`
 *   overrides when both are provided, or gracefully falls back to built-in PBR shading.
 */
export interface CustomMaterialCompileInput {
  /** Monotonic client material ID assigned by {@link CustomShaderMaterial}. */
  readonly matId: number;
  /** Numeric authoring mode (`0 = 'raw'`, `1 = 'pbr-hook'`). */
  readonly mode: number;
  /** Vertex WGSL source (full `@vertex` in raw mode, `hook_vertex` in pbr-hook mode). */
  readonly vertexWgsl: string;
  /** Fragment WGSL source (full `@fragment` in raw mode, `hook_fragment` in pbr-hook mode). */
  readonly fragmentWgsl: string;
  /** Optional GLSL ES 3.00 vertex shader override used exclusively on the WebGL2 backend. */
  readonly vertexGlsl?: string;
  /** Optional GLSL ES 3.00 fragment shader override used exclusively on the WebGL2 backend. */
  readonly fragmentGlsl?: string;
  /** Base linear RGBA color (`length === 4`) used in `'pbr-hook'` mode and WebGL2 fallback. */
  readonly baseColor: Float32Array;
  /** Base metallic factor in `[0, 1]`. */
  readonly metallic: number;
  /** Base roughness factor in `[0.04, 1]`. */
  readonly roughness: number;
  /** Encoded alpha mode (`0 = opaque`, `1 = mask`, `2 = blend`). */
  readonly alphaMode: number;
  /** Encoded face culling mode (`0 = back`, `1 = front`, `2 = none`). */
  readonly cullMode: number;
  /** Contiguous 64-float (`16 × vec4<f32>`) initial custom uniform staging buffer. */
  readonly uniforms: Float32Array;
}

/**
 * Unified backend contract implemented independently by:
 * 1. `WasmWebGpuBackend` — the primary Rust + `wgpu` WebGPU engine.
 * 2. `WebGl2Backend` — the isolated, lazy-loaded pure-TypeScript WebGL2 compatibility engine.
 */
export interface RenderBackend {
  /** Identifies which isolated backend implementation is active. */
  readonly kind: RendererBackendKind;

  /** Decodes and executes a batch of 4-byte-aligned little-endian binary commands. */
  submitCommands(bytes: Uint8Array): void;

  /** Uploads raw RGBA8 pixels for `texId` and optionally generates mipmaps. */
  uploadTextureRgba(
    texId: number,
    width: number,
    height: number,
    srgb: boolean,
    generateMipmaps: boolean,
    rgba: Uint8Array,
  ): void;

  /** Decodes a Radiance `.hdr` equirectangular image and builds environment lighting maps. */
  loadHdrEnvironment(bytes: Uint8Array): void;

  /** Parses a binary `.glb` asset, allocating node IDs starting at `startClientId`. */
  loadGlbBytes(
    bytes: Uint8Array,
    startClientId: number,
  ): JsGltfImportResult | Promise<JsGltfImportResult>;

  /** Returns the latest non-blocking culling and draw-call counters. */
  getFrameStats(): JsFrameStats;

  /** Performs synchronous CPU BVH raycasting across the active scene. */
  raycastSync(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    layers: number,
    maxDistance: number,
    includeHidden: boolean,
  ): JsRaycastHit[];

  /** Executes a single-pixel GPU ID-Buffer pick. */
  pickAsync(cameraId: number, x: number, y: number, timeSec: number): Promise<JsPickHit | null>;

  /** Executes a deduplicated marquee GPU ID-Buffer pick. */
  pickRectAsync(
    cameraId: number,
    x: number,
    y: number,
    w: number,
    h: number,
    timeSec: number,
  ): Promise<JsPickId[]>;

  /** Compiles and validates a custom shader material asynchronously. */
  createCustomMaterialAsync(input: CustomMaterialCompileInput): Promise<void>;

  /** Returns a live writable `Float32Array` view for the pool's transform staging buffer. */
  getPoolTransformsView(poolId: number, cached: Float32Array | null): Float32Array;

  /** Returns a live writable `Float32Array` view for the pool's RGBA color staging buffer. */
  getPoolColorsView(poolId: number, cached: Float32Array | null): Float32Array;

  /** Returns a live writable `Float32Array` view for the pool's Vec4 userData staging buffer. */
  getPoolUserDataView(poolId: number, cached: Float32Array | null): Float32Array;

  /** Returns a live writable `Uint32Array` view for the pool's per-instance flags buffer. */
  getPoolFlagsView(poolId: number, cached: Uint32Array | null): Uint32Array;

  /** Resizes the rendering surface / swapchain attachments to physical pixels `(width, height)`. */
  resize(width: number, height: number): void;

  /** Renders one frame from `cameraClientId` at `timeSec`. */
  render(cameraClientId: number, timeSec: number): void;

  /** Immediately releases all GPU resources held by this backend. */
  dispose(): void;
}
