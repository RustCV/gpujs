import type {
  JsFrameStats,
  JsGltfImportResult,
  JsPickHit,
  JsPickId,
  JsRaycastHit,
} from '../wasm-loader.js';

/** Active rendering backend selected by {@link WebGPURenderer.create}. */
export type RendererBackendKind = 'webgpu' | 'webgl2';

/** Fallback behavior when WebGPU is unavailable or cannot acquire an adapter. */
export type RendererFallbackMode = 'webgl2' | 'none';

/** Explicit backend selection preference for {@link WebGPURendererOptions.backend}. */
export type RendererBackendPreference = 'auto' | 'webgpu' | 'webgl2';

/** Parameters passed to {@link RenderBackend.createCustomMaterialAsync}. */
export interface CustomMaterialCompileInput {
  readonly matId: number;
  readonly mode: number;
  readonly vertexWgsl: string;
  readonly fragmentWgsl: string;
  readonly vertexGlsl?: string;
  readonly fragmentGlsl?: string;
  readonly baseColor: Float32Array;
  readonly metallic: number;
  readonly roughness: number;
  readonly alphaMode: number;
  readonly cullMode: number;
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
