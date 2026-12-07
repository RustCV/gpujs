/**
 * Metadata for a single scene node created inside Rust during a `.glb` import.
 * Used by {@link Scene.loadGLB} to mirror the imported hierarchy as lightweight JS `ObjectNode` handles.
 */
export interface JsImportedNode {
  /** Client-space node ID assigned in Rust starting from `startClientId`. */
  clientId: number;
  /** Parent node's client ID, or `null` for the imported root node. */
  parentClientId: number | null;
  /** Optional glTF node name preserved for {@link ObjectNode.findByName}. */
  name: string | null;
}

/**
 * Result returned by `WasmEngineHandle.load_glb_bytes` after parsing and uploading
 * a binary glTF 2.0 asset directly inside Rust.
 */
export interface JsGltfImportResult {
  /** Client ID of the root `ObjectNode` representing the imported glTF scene. */
  rootClientId: number;
  /** Next unused client node ID so JS can advance its monotonic ID allocator without collisions. */
  nextClientId: number;
  /** Flat list of imported nodes with parent links to reconstruct the JS tree. */
  nodes: JsImportedNode[];
}

/**
 * Non-blocking GPU telemetry snapshot returned from Rust's staging readback ring.
 */
export interface JsFrameStats {
  /** Total active instances across all instanced pools in the frame. */
  totalInstances: number;
  /** Number of instances that survived GPU frustum culling. */
  visibleInstances: number;
  /** Fraction of instances culled (`(total - visible) / total`, in `[0, 1]`). */
  culledRatio: number;
  /** Total render draw calls (including indirect draws and skybox pass). */
  drawCalls: number;
}

/** Synchronous CPU BVH raycast intersection returned from Rust. */
export interface JsRaycastHit {
  nodeId: number;
  distance: number;
  point: [number, number, number];
  normal: [number, number, number];
  uv: [number, number];
  triangleIndex: number;
}

/** Single-pixel GPU ID-Buffer pick hit returned from Rust. */
export interface JsPickHit {
  nodeId: number;
  instanceId: number;
  worldPosition: [number, number, number];
}

/** Unique `(nodeId, instanceId)` pair returned by marquee `pickRect`. */
export interface JsPickId {
  nodeId: number;
  instanceId: number;
}

/**
 * Typed FFI contract for the `wasm-bindgen`-generated `WasmEngine` instance.
 *
 * Notice the split between:
 * - **Batched command submission** (`submit_commands`) for routine scene graph updates.
 * - **Bulk binary transfers** (`upload_texture_rgba`, `load_hdr_environment`, `load_glb_bytes`)
 *   for large assets that bypass the command encoder.
 * - **Zero-copy linear memory pointer/length accessors** (`pool_*_ptr`, `pool_*_len`) that
 *   expose raw byte offsets inside `WebAssembly.Memory.buffer` so JS can write `InstancedPool`
 *   transforms, colors, userData, and flags in place without copying across FFI.
 */
export interface WasmEngineHandle {
  /** Decodes and executes a batch of 4-byte-aligned little-endian binary commands. */
  submit_commands(bytes: Uint8Array): void;
  /** Uploads raw RGBA8 pixels for `texId` and optionally generates mipmaps via a GPU compute pass. */
  upload_texture_rgba(
    texId: number,
    width: number,
    height: number,
    srgb: boolean,
    generateMipmaps: boolean,
    rgba: Uint8Array,
  ): void;
  /** Decodes a Radiance `.hdr` equirectangular image and builds GPU IBL cubemaps/BRDF LUT. */
  load_hdr_environment(bytes: Uint8Array): void;
  /** Parses a binary `.glb` asset in Rust, allocating node IDs starting at `startClientId`. */
  load_glb_bytes(bytes: Uint8Array, startClientId: number): JsGltfImportResult;
  /** Returns the latest non-blocking GPU culling and draw-call counters. */
  get_frame_stats(): JsFrameStats;
  /** Performs synchronous CPU SAH BVH raycasting across the active scene. */
  raycast_sync(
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
  /** Encodes and asynchronously reads back a single-pixel GPU ID-Buffer pick. */
  pick_async(cameraId: number, x: number, y: number, timeSec: number): Promise<JsPickHit | null>;
  /** Encodes and asynchronously reads back a deduplicated marquee GPU ID-Buffer pick. */
  pick_rect_async(
    cameraId: number,
    x: number,
    y: number,
    w: number,
    h: number,
    timeSec: number,
  ): Promise<JsPickId[]>;
  /** Asynchronously compiles and validates a dual-mode CustomShaderMaterial. */
  create_custom_material_async(
    matId: number,
    mode: number,
    vertexWgsl: string,
    fragmentWgsl: string,
    baseColor: Float32Array,
    metallic: number,
    roughness: number,
    alphaMode: number,
    cullMode: number,
    uniforms: Float32Array,
  ): Promise<void>;
  /** Byte offset into `WebAssembly.Memory.buffer` of the pool's `f32` transform staging buffer. */
  pool_transforms_ptr(poolId: number): number;
  /** Element count (`f32` length) of the pool's transform staging buffer. */
  pool_transforms_len(poolId: number): number;
  /** Byte offset into `WebAssembly.Memory.buffer` of the pool's `f32` RGBA color staging buffer. */
  pool_colors_ptr(poolId: number): number;
  /** Element count (`f32` length) of the pool's color staging buffer. */
  pool_colors_len(poolId: number): number;
  /** Byte offset into `WebAssembly.Memory.buffer` of the pool's `f32` Vec4 userData staging buffer. */
  pool_user_data_ptr(poolId: number): number;
  /** Element count (`f32` length) of the pool's userData staging buffer. */
  pool_user_data_len(poolId: number): number;
  /** Byte offset into `WebAssembly.Memory.buffer` of the pool's `u32` per-instance flags buffer. */
  pool_flags_ptr(poolId: number): number;
  /** Element count (`u32` length) of the pool's flags buffer. */
  pool_flags_len(poolId: number): number;
  /** Reconfigures the WebGPU swapchain surface and Reverse-Z depth attachment to `(width, height)`. */
  resize(width: number, height: number): void;
  /** Runs GPU culling, indirect draw submission, and PBR rendering for `cameraClientId`. */
  render(cameraClientId: number, timeSec: number): void;
  /** Immediately releases all WebGPU resources and internal Rust engine state. */
  dispose(): void;
}

/**
 * Shape of the ES module emitted by `wasm-pack --target web` (`gpujs_wasm.js`).
 */
export interface WasmModule {
  /** Instantiates the `.wasm` binary and returns its exported `WebAssembly.Memory`. */
  default: (
    input?: string | URL | { module_or_path: string | URL },
  ) => Promise<{ memory: WebAssembly.Memory }>;
  WasmEngine: {
    /** Asynchronously initializes the WebGPU adapter, device, surface, and engine pipelines. */
    create(
      canvas: HTMLCanvasElement,
      width: number,
      height: number,
      onDeviceLost?: (err: unknown) => void,
    ): Promise<WasmEngineHandle>;
  };
}

/**
 * Singleton container holding both the initialized WASM bindings and the live
 * `WebAssembly.Memory` object.
 *
 * IMPORTANT: Consumers must always read `memory.buffer` dynamically rather than caching
 * the underlying `ArrayBuffer`, because any `WebAssembly.Memory.grow()` call replaces
 * `memory.buffer` and detaches all previously created typed array views (`byteLength === 0`).
 */
export interface LoadedWasm {
  /** Initialized `wasm-bindgen` module exports. */
  module: WasmModule;
  /** Live WASM linear memory handle used to construct zero-copy `TypedArray` views. */
  memory: WebAssembly.Memory;
}

/** Process-wide memoized initialization promise so the `.wasm` binary is fetched and compiled once. */
let wasmInitPromise: Promise<LoadedWasm> | null = null;

/**
 * Lazily loads and initializes the compiled `gpujs-wasm` WebAssembly module once per page,
 * capturing its `WebAssembly.Memory` for zero-copy `InstancedPool` typed array views.
 *
 * @param wasmUrl - Optional custom URL pointing to the `.wasm` binary when self-hosting.
 * @returns Promise resolving to the initialized module exports and live WASM linear memory.
 */
export function loadWasmModule(wasmUrl?: string | URL): Promise<LoadedWasm> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const mod = (await import('../wasm/gpujs_wasm.js')) as unknown as WasmModule;
      const initOut = await (wasmUrl !== undefined
        ? mod.default({ module_or_path: wasmUrl })
        : mod.default());
      return { module: mod, memory: initOut.memory };
    })();
  }
  return wasmInitPromise;
}
