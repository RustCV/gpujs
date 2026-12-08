import { GpuJsError } from '../errors.js';
import {
  type JsFrameStats,
  type JsGltfImportResult,
  type JsPickHit,
  type JsPickId,
  type JsRaycastHit,
  loadWasmModule,
  type WasmEngineHandle,
} from '../wasm-loader.js';
import type { CustomMaterialCompileInput, RenderBackend } from './types.js';

/**
 * Primary Rust + `wgpu` WebGPU backend wrapping `WasmEngineHandle` and its live
 * `WebAssembly.Memory` linear buffer for zero-copy `InstancedPool` writes.
 */
export class WasmWebGpuBackend implements RenderBackend {
  public readonly kind = 'webgpu' as const;
  private readonly wasm: WasmEngineHandle;
  private readonly wasmMemory: WebAssembly.Memory;

  private constructor(wasm: WasmEngineHandle, wasmMemory: WebAssembly.Memory) {
    this.wasm = wasm;
    this.wasmMemory = wasmMemory;
  }

  /**
   * Loads the compiled `gpujs-wasm` module, creates the underlying Rust `WasmEngine` bound to
   * `canvas`, and wires asynchronous `DEVICE_LOST` forwarding into structured {@link GpuJsError}.
   *
   * @param canvas - Target HTML `<canvas>` element whose WebGPU context will be configured.
   * @param width - Initial physical swapchain width in device pixels.
   * @param height - Initial physical swapchain height in device pixels.
   * @param wasmUrl - Optional custom URL for self-hosted `gpujs_wasm_bg.wasm`.
   * @param onDeviceLost - Callback invoked if the WebGPU device resets or is lost.
   */
  static async create(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    wasmUrl: string | URL | undefined,
    onDeviceLost: (err: GpuJsError) => void,
  ): Promise<WasmWebGpuBackend> {
    const { module: wasmMod, memory: wasmMemory } = await loadWasmModule(wasmUrl);
    const handle = await wasmMod.WasmEngine.create(canvas, width, height, (rawErr) => {
      onDeviceLost(GpuJsError.fromUnknown(rawErr, 'DEVICE_LOST'));
    });
    return new WasmWebGpuBackend(handle, wasmMemory);
  }

  /**
   * Returns a live `Float32Array` view directly over Rust's `WebAssembly.Memory.buffer`.
   *
   * Constitutional safety invariant (`specs/constitution.md` §5):
   * Whenever Rust allocates or calls `pool.reserve()`, `WebAssembly.Memory.grow()` detaches
   * the previous `ArrayBuffer` OR reallocates the underlying `Vec` pointer. Checking BOTH
   * `cached.buffer === memBuf` AND `(byteOffset, len)` guarantees zero stale/detached views.
   */
  private getF32View(cached: Float32Array | null, byteOffset: number, len: number): Float32Array {
    const memBuf = this.wasmMemory.buffer;
    if (
      cached &&
      cached.buffer === memBuf &&
      cached.byteOffset === byteOffset &&
      cached.length === len
    ) {
      return cached;
    }
    return new Float32Array(memBuf, byteOffset, len);
  }

  /**
   * Returns a live `Uint32Array` view over `WebAssembly.Memory.buffer` with detached-buffer
   * and pointer-reallocation protection identical to {@link getF32View}.
   */
  private getU32View(cached: Uint32Array | null, byteOffset: number, len: number): Uint32Array {
    const memBuf = this.wasmMemory.buffer;
    if (
      cached &&
      cached.buffer === memBuf &&
      cached.byteOffset === byteOffset &&
      cached.length === len
    ) {
      return cached;
    }
    return new Uint32Array(memBuf, byteOffset, len);
  }

  submitCommands(bytes: Uint8Array): void {
    this.wasm.submit_commands(bytes);
  }

  uploadTextureRgba(
    texId: number,
    width: number,
    height: number,
    srgb: boolean,
    generateMipmaps: boolean,
    rgba: Uint8Array,
  ): void {
    this.wasm.upload_texture_rgba(texId, width, height, srgb, generateMipmaps, rgba);
  }

  loadHdrEnvironment(bytes: Uint8Array): void {
    this.wasm.load_hdr_environment(bytes);
  }

  loadGlbBytes(bytes: Uint8Array, startClientId: number): JsGltfImportResult {
    return this.wasm.load_glb_bytes(bytes, startClientId);
  }

  getFrameStats(): JsFrameStats {
    return this.wasm.get_frame_stats();
  }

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
  ): JsRaycastHit[] {
    return this.wasm.raycast_sync(ox, oy, oz, dx, dy, dz, layers, maxDistance, includeHidden);
  }

  pickAsync(cameraId: number, x: number, y: number, timeSec: number): Promise<JsPickHit | null> {
    return this.wasm.pick_async(cameraId, x, y, timeSec);
  }

  pickRectAsync(
    cameraId: number,
    x: number,
    y: number,
    w: number,
    h: number,
    timeSec: number,
  ): Promise<JsPickId[]> {
    return this.wasm.pick_rect_async(cameraId, x, y, w, h, timeSec);
  }

  createCustomMaterialAsync(input: CustomMaterialCompileInput): Promise<void> {
    return this.wasm.create_custom_material_async(
      input.matId,
      input.mode,
      input.vertexWgsl,
      input.fragmentWgsl,
      input.baseColor,
      input.metallic,
      input.roughness,
      input.alphaMode,
      input.cullMode,
      input.uniforms,
    );
  }

  getPoolTransformsView(poolId: number, cached: Float32Array | null): Float32Array {
    const ptr = this.wasm.pool_transforms_ptr(poolId);
    const len = this.wasm.pool_transforms_len(poolId);
    return this.getF32View(cached, ptr, len);
  }

  getPoolColorsView(poolId: number, cached: Float32Array | null): Float32Array {
    const ptr = this.wasm.pool_colors_ptr(poolId);
    const len = this.wasm.pool_colors_len(poolId);
    return this.getF32View(cached, ptr, len);
  }

  getPoolUserDataView(poolId: number, cached: Float32Array | null): Float32Array {
    const ptr = this.wasm.pool_user_data_ptr(poolId);
    const len = this.wasm.pool_user_data_len(poolId);
    return this.getF32View(cached, ptr, len);
  }

  getPoolFlagsView(poolId: number, cached: Uint32Array | null): Uint32Array {
    const ptr = this.wasm.pool_flags_ptr(poolId);
    const len = this.wasm.pool_flags_len(poolId);
    return this.getU32View(cached, ptr, len);
  }

  resize(width: number, height: number): void {
    this.wasm.resize(width, height);
  }

  render(cameraClientId: number, timeSec: number): void {
    this.wasm.render(cameraClientId, timeSec);
  }

  dispose(): void {
    this.wasm.dispose();
  }
}
