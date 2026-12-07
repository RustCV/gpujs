import { CommandEncoder, NO_PARENT_ID, NO_TEXTURE_ID, Opcode } from '../core/command-encoder.js';
import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { DirectionalLight, Light } from '../lights/index.js';
import {
  BasicMaterial,
  CustomShaderMaterial,
  type Material,
  PbrMaterial,
} from '../material/index.js';
import {
  Camera,
  Mesh,
  ObjectNode,
  PerspectiveCamera,
  type Ray,
  type RaycastOptions,
  Scene,
  setActiveSceneAssetBridge,
} from '../scene/index.js';
import { InstancedPool, type InstancedPoolBridge } from '../scene/instanced-pool.js';
import { Texture } from '../texture/index.js';
import {
  type JsPickHit,
  type JsPickId,
  loadWasmModule,
  type WasmEngineHandle,
} from '../wasm-loader.js';

/** Single-pixel GPU ID-Buffer pick hit returned by {@link WebGPURenderer.pick}. */
export type GpuPickHit = JsPickHit;

/** Deduplicated `(nodeId, instanceId)` pair returned by {@link WebGPURenderer.pickRect}. */
export type GpuPickId = JsPickId;

/**
 * Combined GPU culling/draw-call counters (from Rust's non-blocking readback ring)
 * and CPU-side frame timing metrics returned by {@link WebGPURenderer.getFrameStats}.
 */
export interface FrameStats {
  /** Total active instances across all rendered {@link InstancedPool}s. */
  totalInstances: number;
  /** Number of instances passing GPU frustum culling. */
  visibleInstances: number;
  /** Culled fraction in `[0, 1]` (`(totalInstances - visibleInstances) / totalInstances`). */
  culledRatio: number;
  /** Total draw calls submitted in the last frame (indirect draws + skybox/meshes). */
  drawCalls: number;
  /** Exponentially smoothed JS/WASM CPU time spent inside the animation callback (milliseconds). */
  cpuFrameTimeMs: number;
  /** Exponentially smoothed presentation framerate (frames per second). */
  fps: number;
}

/** Selectable HDR-to-display tone mapping curve applied in `ToneMapCompositePass`. */
export type ToneMappingMode = 'aces' | 'agx' | 'none';

/** Configuration options for the physical Mipmap Bloom post-processing pass. */
export interface BloomOptions {
  /** Enables or bypasses the Bloom pass (default `true`). */
  enabled?: boolean;
  /** Linear HDR luminance threshold above which pixels bloom (default `1.0`). */
  threshold?: number;
  /** Soft quadratic knee width around `threshold` (default `0.5`). */
  knee?: number;
  /** Additive bloom intensity weight (default `0.35`). */
  intensity?: number;
  /** 9-tap tent upsample filter radius in texels (default `1.0`). */
  radius?: number;
}

/** Resolved runtime HDR/MSAA/Bloom/ToneMapping configuration snapshot. */
export interface RenderConfigSnapshot {
  msaa: 1 | 4;
  toneMapping: ToneMappingMode;
  exposure: number;
  bloom: Required<BloomOptions>;
}

/** Configuration options for {@link WebGPURenderer.create}. */
export interface WebGPURendererOptions {
  /** Automatically observe canvas size changes with ResizeObserver (default: true). */
  autoResize?: boolean;
  /** Cap devicePixelRatio for performance (default: 2). */
  maxDevicePixelRatio?: number;
  /** Optional custom URL for the `.wasm` binary when self-hosting. */
  wasmUrl?: string | URL;
  /** MSAA sample count for the HDR main pass (`4` default, or `1` for off). */
  msaa?: 1 | 4;
  /** Active HDR tone mapping curve (`'aces'` default, `'agx'`, or `'none'`). */
  toneMapping?: ToneMappingMode;
  /** Linear exposure multiplier applied prior to tone mapping (default `1.0`). */
  exposure?: number;
  /** Physical Mipmap Bloom parameters. */
  bloom?: BloomOptions;
}

/** Payload held by `FinalizationRegistry` to enqueue a deferred GPU `DESTROY_*` opcode on GC. */
interface FinalizerToken {
  opcode: number;
  id: number;
}

/**
 * High-performance WebGPU renderer backed by the Rust/WASM `gpujs-core` engine.
 *
 * ## Architecture Overview
 * - **Batched Binary Command Buffer**: All scene graph, material, light, camera, and pool
 *   mutations are accumulated in a 4-byte-aligned {@link CommandEncoder} and submitted via a
 *   single `wasm.submit_commands()` call inside {@link render}.
 * - **Zero-Copy Instancing**: Exposes an {@link InstancedPoolBridge} that binds typed array
 *   views directly into `WebAssembly.Memory.buffer`, defending against `WebAssembly.Memory.grow()`
 *   buffer detachment (`buffer.byteLength === 0`) and Rust `Vec` pointer relocation.
 * - **Dual-Layer GPU Lifetime Safety**: Resources support deterministic {@link dispose} calls
 *   (preferred) while registering a `FinalizationRegistry` safety net so forgotten objects still
 *   enqueue `DESTROY_*` opcodes when garbage collected.
 */
export class WebGPURenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly wasm: WasmEngineHandle;
  /** Live `WebAssembly.Memory` reference; always read `.buffer` dynamically in case of `memory.grow()`. */
  private readonly wasmMemory: WebAssembly.Memory;
  private readonly encoder = new CommandEncoder();
  /** Unique per-renderer WeakSet token used to track whether resources have been uploaded to this session. */
  private readonly sessionTag = {};
  private readonly maxDpr: number;
  private readonly deviceLostListeners = new Set<(err: GpuJsError) => void>();
  /** GC safety net that enqueues `DESTROY_*` commands if a resource is collected without `.dispose()`. */
  private readonly finalizer: FinalizationRegistry<FinalizerToken> | null;
  private readonly poolBridge: InstancedPoolBridge;

  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private loopCallback: ((dt: number, elapsed: number) => void) | null = null;
  private startTimeMs = 0;
  private lastFrameMs = 0;
  private smoothedCpuMs = 0;
  private smoothedFps = 60;
  private width = 0;
  private height = 0;
  private disposed = false;
  private lastRenderedScene: Scene | null = null;
  private lastRenderedCamera: Camera | null = null;
  private readonly activePoolVis = new Map<InstancedPool, boolean>();
  private pickQueue: Promise<unknown> = Promise.resolve();
  private compilingShaderCount = 0;
  private renderConfig: RenderConfigSnapshot;
  private dirtyRenderConfig = true;

  private constructor(
    canvas: HTMLCanvasElement,
    wasm: WasmEngineHandle,
    wasmMemory: WebAssembly.Memory,
    width: number,
    height: number,
    options: WebGPURendererOptions,
  ) {
    this.canvas = canvas;
    this.wasm = wasm;
    this.wasmMemory = wasmMemory;
    this.width = width;
    this.height = height;
    this.maxDpr = options.maxDevicePixelRatio ?? 2;
    this.renderConfig = {
      msaa: options.msaa === 1 ? 1 : 4,
      toneMapping: options.toneMapping ?? 'aces',
      exposure: options.exposure ?? 1.0,
      bloom: {
        enabled: options.bloom?.enabled ?? true,
        threshold: options.bloom?.threshold ?? 1.0,
        knee: options.bloom?.knee ?? 0.5,
        intensity: options.bloom?.intensity ?? 0.35,
        radius: options.bloom?.radius ?? 1.0,
      },
    };

    // Register a GC finalizer as a fallback leak guard; explicit `.dispose()` remains the primary path.
    this.finalizer =
      typeof FinalizationRegistry !== 'undefined'
        ? new FinalizationRegistry<FinalizerToken>((token) => {
            if (this.disposed) return;
            this.encoder.beginCommand(token.opcode, 4);
            this.encoder.writeU32(token.id);
          })
        : null;

    this.poolBridge = this.createPoolBridge();

    setActiveSceneAssetBridge({
      loadGlbBytes: (bytes, startClientId) => {
        try {
          return this.wasm.load_glb_bytes(bytes, startClientId);
        } catch (err) {
          throw GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
        }
      },
      loadHdrEnvironmentBytes: (bytes) => {
        try {
          this.wasm.load_hdr_environment(bytes);
        } catch (err) {
          throw GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
        }
      },
      markImportedNodeCreated: (node) => {
        node._createdSessions.add(this.sessionTag);
        node._onDispose = (id) => {
          this.encoder.beginCommand(Opcode.DESTROY_NODE, 4);
          this.encoder.writeU32(id);
        };
        this.finalizer?.register(node, { opcode: Opcode.DESTROY_NODE, id: node.id });
      },
      raycastSync: (ray: Ray, opts: RaycastOptions) => {
        if (this.disposed) return [];
        this.flushNow();
        return this.wasm.raycast_sync(
          ray.origin[0],
          ray.origin[1],
          ray.origin[2],
          ray.direction[0],
          ray.direction[1],
          ray.direction[2],
          (opts.layers ?? 0xffff_ffff) >>> 0,
          opts.maxDistance ?? Number.POSITIVE_INFINITY,
          opts.includeHidden ?? false,
        );
      },
      poolBridge: this.poolBridge,
    });

    if (options.autoResize ?? true) {
      this.setupAutoResize();
    }
  }

  /** Immediately flushes queued commands to WASM (used before querying newly allocated pool pointers). */
  private flushNow(): void {
    const bytes = this.encoder.takeBytes();
    if (bytes.byteLength > 0) {
      this.wasm.submit_commands(bytes);
    }
  }

  /**
   * Builds the zero-copy WASM linear memory bridge shared by all {@link InstancedPool}s
   * attached to this renderer session.
   */
  private createPoolBridge(): InstancedPoolBridge {
    const ensureAllocated = (pool: InstancedPool) => {
      if (pool._createdSessions.has(this.sessionTag)) return;
      pool._createdSessions.add(this.sessionTag);
      this.finalizer?.register(pool, { opcode: Opcode.DESTROY_INSTANCED_POOL, id: pool.id });
      this.syncGeometry(pool.geometry);
      this.syncMaterial(pool.material);
      this.encoder.beginCommand(Opcode.CREATE_INSTANCED_POOL, 24);
      this.encoder.writeU32(pool.id);
      this.encoder.writeU32(pool.geometry.id);
      this.encoder.writeU32(pool.material.id);
      this.encoder.writeU32(pool.capacity);
      this.encoder.writeU32(pool.transformMode === 'mat4' ? 1 : 0);
      this.encoder.writeU32(pool.gpuCulling ? 1 : 0);
      // Flush synchronously so `pool_*_ptr()` queries immediately return valid WASM heap addresses.
      this.flushNow();
      this.activePoolVis.set(pool, true);
    };

    // Reuses a cached Float32Array only when the live `WebAssembly.Memory.buffer` has not been
    // replaced/detached by `memory.grow()` (`byteLength === 0`) AND Rust's Vec pointer/length match.
    const getF32View = (
      cached: Float32Array | null,
      ptr: number,
      len: number,
    ): Float32Array => {
      const memBuf = this.wasmMemory.buffer;
      if (
        cached &&
        cached.buffer === memBuf &&
        cached.buffer.byteLength > 0 &&
        cached.byteOffset === ptr &&
        cached.length === len
      ) {
        return cached;
      }
      return new Float32Array(memBuf, ptr, len);
    };

    // Same detachment + pointer-relocation guard for per-instance `u32` flags views.
    const getU32View = (
      cached: Uint32Array | null,
      ptr: number,
      len: number,
    ): Uint32Array => {
      const memBuf = this.wasmMemory.buffer;
      if (
        cached &&
        cached.buffer === memBuf &&
        cached.buffer.byteLength > 0 &&
        cached.byteOffset === ptr &&
        cached.length === len
      ) {
        return cached;
      }
      return new Uint32Array(memBuf, ptr, len);
    };

    return {
      ensurePoolAllocated: ensureAllocated,
      reservePoolNow: (pool, newCapacity) => {
        ensureAllocated(pool);
        this.encoder.beginCommand(Opcode.RESERVE_INSTANCED_POOL, 8);
        this.encoder.writeU32(pool.id);
        this.encoder.writeU32(newCapacity);
        // Synchronous flush ensures the new Rust staging Vecs exist before subsequent writes.
        this.flushNow();
      },
      getTransformsView: (pool) => {
        ensureAllocated(pool);
        const ptr = this.wasm.pool_transforms_ptr(pool.id);
        const len = this.wasm.pool_transforms_len(pool.id);
        const v = getF32View(pool._cachedTransformsView, ptr, len);
        pool._cachedTransformsView = v;
        return v;
      },
      getColorsView: (pool) => {
        ensureAllocated(pool);
        const ptr = this.wasm.pool_colors_ptr(pool.id);
        const len = this.wasm.pool_colors_len(pool.id);
        const v = getF32View(pool._cachedColorsView, ptr, len);
        pool._cachedColorsView = v;
        return v;
      },
      getUserDataView: (pool) => {
        ensureAllocated(pool);
        const ptr = this.wasm.pool_user_data_ptr(pool.id);
        const len = this.wasm.pool_user_data_len(pool.id);
        const v = getF32View(pool._cachedUserDataView, ptr, len);
        pool._cachedUserDataView = v;
        return v;
      },
      getFlagsView: (pool) => {
        ensureAllocated(pool);
        const ptr = this.wasm.pool_flags_ptr(pool.id);
        const len = this.wasm.pool_flags_len(pool.id);
        const v = getU32View(pool._cachedFlagsView, ptr, len);
        pool._cachedFlagsView = v;
        return v;
      },
      enqueueDirtyRange: (poolId, start, count, mask) => {
        this.encoder.beginCommand(Opcode.MARK_POOL_DIRTY_RANGE, 16);
        this.encoder.writeU32(poolId);
        this.encoder.writeU32(start);
        this.encoder.writeU32(count);
        this.encoder.writeU32(mask);
      },
      enqueueSetCount: (poolId, count) => {
        this.encoder.beginCommand(Opcode.SET_POOL_COUNT, 8);
        this.encoder.writeU32(poolId);
        this.encoder.writeU32(count);
      },
      enqueueDestroyPool: (poolId) => {
        this.encoder.beginCommand(Opcode.DESTROY_INSTANCED_POOL, 4);
        this.encoder.writeU32(poolId);
      },
    };
  }

  /**
   * Asynchronously loads the WASM engine, acquires a WebGPU adapter and device,
   * configures the canvas swapchain at physical pixel resolution, and activates the scene bridge.
   *
   * @param canvas - Target HTML `<canvas>` element to present WebGPU frames onto.
   * @param options - Optional auto-resize, DPR clamp, and custom `.wasm` URL settings.
   * @returns Promise resolving to an initialized {@link WebGPURenderer}.
   * @throws {GpuJsError} With code `WEBGPU_UNAVAILABLE`, `ADAPTER_NOT_FOUND`, or `DEVICE_LOST` on failure.
   */
  static async create(
    canvas: HTMLCanvasElement,
    options: WebGPURendererOptions = {},
  ): Promise<WebGPURenderer> {
    if (
      typeof navigator === 'undefined' ||
      !('gpu' in navigator) ||
      !(navigator as Navigator & { gpu?: unknown }).gpu
    ) {
      throw new GpuJsError(
        'WEBGPU_UNAVAILABLE',
        'WebGPU (navigator.gpu) is not available in this browser environment.',
      );
    }

    const maxDpr = options.maxDevicePixelRatio ?? 2;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, maxDpr);
    const rect = canvas.getBoundingClientRect();
    const cssW = rect.width || canvas.clientWidth || canvas.width || 300;
    const cssH = rect.height || canvas.clientHeight || canvas.height || 150;
    const width = Math.max(1, Math.round(cssW * dpr));
    const height = Math.max(1, Math.round(cssH * dpr));
    canvas.width = width;
    canvas.height = height;

    // Indirection box so the async device-lost callback created inside WASM can forward into the
    // constructed `WebGPURenderer` instance once `WasmEngine.create` resolves.
    const deviceLostForwarder: { target?: WebGPURenderer } = {};
    try {
      const { module: wasmMod, memory: wasmMemory } = await loadWasmModule(options.wasmUrl);
      const handle = await wasmMod.WasmEngine.create(canvas, width, height, (rawErr) => {
        const err = GpuJsError.fromUnknown(rawErr, 'DEVICE_LOST');
        deviceLostForwarder.target?.emitDeviceLost(err);
      });
      const renderer = new WebGPURenderer(canvas, handle, wasmMemory, width, height, options);
      deviceLostForwarder.target = renderer;
      return renderer;
    } catch (err) {
      throw GpuJsError.fromUnknown(err, 'WEBGPU_UNAVAILABLE');
    }
  }

  /** Current backing swapchain width in physical device pixels (`cssWidth * clampedDpr`). */
  get pixelWidth(): number {
    return this.width;
  }

  /** Current backing swapchain height in physical device pixels (`cssHeight * clampedDpr`). */
  get pixelHeight(): number {
    return this.height;
  }

  /**
   * Freezes the GPU culling frustum at the current camera pose and draws its wireframe overlay.
   *
   * While frozen, moving the render camera away lets you visually inspect which instances
   * were kept inside the frozen frustum wedge versus culled outside it.
   *
   * @param enabled - `true` to freeze the culling frustum and draw its debug wireframe; `false` to resume normal culling.
   */
  setFreezeCullingFrustum(enabled: boolean): void {
    if (this.disposed) return;
    this.encoder.beginCommand(Opcode.SET_FREEZE_CULLING, 4);
    this.encoder.writeU32(enabled ? 1 : 0);
  }

  /**
   * Returns live non-blocking GPU culling & draw-call telemetry combined with CPU frame timing.
   *
   * @returns Current {@link FrameStats} snapshot (zeroed if the renderer has been disposed).
   */
  getFrameStats(): FrameStats {
    if (this.disposed) {
      return {
        totalInstances: 0,
        visibleInstances: 0,
        culledRatio: 0,
        drawCalls: 0,
        cpuFrameTimeMs: 0,
        fps: 0,
      };
    }
    const gpu = this.wasm.get_frame_stats();
    return {
      totalInstances: gpu.totalInstances ?? 0,
      visibleInstances: gpu.visibleInstances ?? 0,
      culledRatio: gpu.culledRatio ?? 0,
      drawCalls: gpu.drawCalls ?? 0,
      cpuFrameTimeMs: this.smoothedCpuMs,
      fps: this.smoothedFps,
    };
  }

  /**
   * Subscribes to WebGPU `DEVICE_LOST` notifications emitted by the underlying GPU device.
   *
   * @param callback - Handler invoked with a structured {@link GpuJsError} when the device is lost.
   * @returns Unsubscribe function removing the listener.
   */
  onDeviceLost(callback: (err: GpuJsError) => void): () => void {
    this.deviceLostListeners.add(callback);
    return () => this.deviceLostListeners.delete(callback);
  }

  private emitDeviceLost(err: GpuJsError): void {
    for (const cb of this.deviceLostListeners) {
      cb(err);
    }
  }

  private setupAutoResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      if (this.disposed) return;
      for (const entry of entries) {
        const box = entry.contentRect;
        this.setSize(box.width, box.height);
      }
    });
    this.resizeObserver.observe(this.canvas);
  }

  /**
   * Resizes the canvas backing buffer and WebGPU swapchain surface using CSS dimensions
   * multiplied by the clamped device pixel ratio.
   *
   * @param cssWidth - Logical canvas width in CSS pixels.
   * @param cssHeight - Logical canvas height in CSS pixels.
   * @param dpr - Optional explicit pixel ratio override (still clamped by `maxDevicePixelRatio`).
   */
  setSize(cssWidth: number, cssHeight: number, dpr?: number): void {
    if (this.disposed) return;
    const ratio = Math.min(
      dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1),
      this.maxDpr,
    );
    const w = Math.max(0, Math.round(cssWidth * ratio));
    const h = Math.max(0, Math.round(cssHeight * ratio));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    if (w > 0 && h > 0) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.wasm.resize(w, h);
  }

  /**
   * Starts or stops a `requestAnimationFrame` render loop with clamped delta time (`dt <= 0.1s`)
   * and exponentially smoothed FPS / CPU frame-time telemetry.
   *
   * @param callback - Per-frame callback receiving `(dtSeconds, elapsedSeconds)`, or `null` to stop.
   */
  setAnimationLoop(callback: ((dt: number, elapsed: number) => void) | null): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.loopCallback = callback;
    if (!callback || this.disposed) return;

    this.startTimeMs = performance.now();
    this.lastFrameMs = this.startTimeMs;
    const tick = (now: number) => {
      if (this.disposed || !this.loopCallback) return;
      const rawDtMs = now - this.lastFrameMs;
      // Clamp dt to 100ms so returning from a background tab never explodes physics/animations.
      const dt = Math.min(rawDtMs * 0.001, 0.1);
      const elapsed = (now - this.startTimeMs) * 0.001;
      this.lastFrameMs = now;
      if (rawDtMs > 0.1) {
        const instFps = 1000 / rawDtMs;
        this.smoothedFps = this.smoothedFps * 0.9 + instFps * 0.1;
      }
      const cpuStart = performance.now();
      this.loopCallback(dt, elapsed);
      const cpuMs = performance.now() - cpuStart;
      this.smoothedCpuMs = this.smoothedCpuMs * 0.85 + cpuMs * 0.15;
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /** Lazily uploads a {@link Texture} once per renderer session and wires disposal + GC finalizer hooks. */
  private syncTexture(tex: Texture | null): number {
    if (!tex) return NO_TEXTURE_ID;
    if (tex.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Texture ${tex.id} has been disposed`);
    }
    if (!tex._uploadedSessions.has(this.sessionTag)) {
      tex._uploadedSessions.add(this.sessionTag);
      tex._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_TEXTURE, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(tex, { opcode: Opcode.DESTROY_TEXTURE, id: tex.id });
      this.wasm.upload_texture_rgba(
        tex.id,
        tex.width,
        tex.height,
        tex.colorSpace === 'srgb',
        tex.generateMipmaps,
        tex.data,
      );
    }
    return tex.id;
  }

  /** Lazily encodes a `CREATE_GEOMETRY` command (48B interleaved `VertexPbr` + `u32` indices) once per session. */
  private syncGeometry(geo: Geometry): void {
    if (geo.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Geometry ${geo.id} has been disposed`);
    }
    if (geo._uploadedSessions.has(this.sessionTag)) return;
    geo._uploadedSessions.add(this.sessionTag);
    geo._onDispose = (id) => {
      this.encoder.beginCommand(Opcode.DESTROY_GEOMETRY, 4);
      this.encoder.writeU32(id);
    };
    this.finalizer?.register(geo, { opcode: Opcode.DESTROY_GEOMETRY, id: geo.id });

    const vertBytes = new Uint8Array(
      geo.vertexData.buffer,
      geo.vertexData.byteOffset,
      geo.vertexData.byteLength,
    );
    const idxBytes = new Uint8Array(
      geo.indices.buffer,
      geo.indices.byteOffset,
      geo.indices.byteLength,
    );
    const payloadBytes = 12 + vertBytes.byteLength + idxBytes.byteLength;
    this.encoder.beginCommand(Opcode.CREATE_GEOMETRY, payloadBytes);
    this.encoder.writeU32(geo.id);
    this.encoder.writeU32(geo.vertexCount);
    this.encoder.writeU32(geo.indices.length);
    this.encoder.writeBytes(vertBytes);
    this.encoder.writeBytes(idxBytes);
  }

  /** Lazily creates or incrementally updates a Basic/PBR material and any bound textures. */
  private syncMaterial(mat: Material): void {
    if (mat.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Material ${mat.id} has been disposed`);
    }

    if (mat instanceof BasicMaterial) {
      if (mat._uploadedSessions.has(this.sessionTag)) return;
      mat._uploadedSessions.add(this.sessionTag);
      mat._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_MATERIAL, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(mat, { opcode: Opcode.DESTROY_MATERIAL, id: mat.id });

      this.encoder.beginCommand(Opcode.CREATE_BASIC_MATERIAL, 24);
      this.encoder.writeU32(mat.id);
      this.encoder.writeF32(mat.color[0]);
      this.encoder.writeF32(mat.color[1]);
      this.encoder.writeF32(mat.color[2]);
      this.encoder.writeF32(mat.color[3]);
      this.encoder.writeU32(mat._cullModeU32());
      return;
    }

    if (mat instanceof PbrMaterial) {
      const isNew = !mat._uploadedSessions.has(this.sessionTag);
      if (!isNew && !mat._dirty) return;

      if (isNew) {
        mat._uploadedSessions.add(this.sessionTag);
        mat._onDispose = (id) => {
          this.encoder.beginCommand(Opcode.DESTROY_MATERIAL, 4);
          this.encoder.writeU32(id);
        };
        this.finalizer?.register(mat, { opcode: Opcode.DESTROY_MATERIAL, id: mat.id });
      }

      const baseTexId = this.syncTexture(mat.baseColorMap);
      const normTexId = this.syncTexture(mat.normalMap);
      const mrTexId = this.syncTexture(mat.metallicRoughnessMap);
      const aoTexId = this.syncTexture(mat.occlusionMap);
      const emTexId = this.syncTexture(mat.emissiveMap);

      // 20 * 4 = 80 bytes
      this.encoder.beginCommand(
        isNew ? Opcode.CREATE_PBR_MATERIAL : Opcode.UPDATE_PBR_MATERIAL,
        80,
      );
      this.encoder.writeU32(mat.id);
      this.encoder.writeF32(mat.baseColor[0]);
      this.encoder.writeF32(mat.baseColor[1]);
      this.encoder.writeF32(mat.baseColor[2]);
      this.encoder.writeF32(mat.baseColor[3]);
      this.encoder.writeF32(mat.metallic);
      this.encoder.writeF32(mat.roughness);
      this.encoder.writeF32(mat.normalScale);
      this.encoder.writeF32(mat.occlusionStrength);
      this.encoder.writeF32(mat.emissive[0]);
      this.encoder.writeF32(mat.emissive[1]);
      this.encoder.writeF32(mat.emissive[2]);
      this.encoder.writeF32(mat.alphaCutoff);
      this.encoder.writeU32(mat._alphaModeU32());
      this.encoder.writeU32(mat._cullModeU32());
      this.encoder.writeU32(baseTexId);
      this.encoder.writeU32(normTexId);
      this.encoder.writeU32(mrTexId);
      this.encoder.writeU32(aoTexId);
      this.encoder.writeU32(emTexId);
      mat._dirty = false;
      return;
    }

    if (mat instanceof CustomShaderMaterial) {
      if (!mat._compiledSessions.has(this.sessionTag)) {
        return;
      }
      if (mat._dirtySlots.size > 0) {
        for (const slot of mat._dirtySlots) {
          const base = slot * 4;
          this.encoder.beginCommand(Opcode.UPDATE_CUSTOM_UNIFORM, 24);
          this.encoder.writeU32(mat.id);
          this.encoder.writeU32(slot);
          this.encoder.writeF32(mat._uniformData[base]);
          this.encoder.writeF32(mat._uniformData[base + 1]);
          this.encoder.writeF32(mat._uniformData[base + 2]);
          this.encoder.writeF32(mat._uniformData[base + 3]);
        }
        mat._dirtySlots.clear();
      }
    }
  }

  /**
   * Asynchronously compiles and validates a dual-mode {@link CustomShaderMaterial} inside a
   * non-destructive WebGPU validation error scope (`FR-003`, `FR-004`, `NFR-003`).
   *
   * Rejects with `GpuJsError('SHADER_COMPILATION_ERROR')` on syntax/type errors while leaving
   * all previously compiled materials and pipelines completely intact.
   */
  async compileCustomMaterial(material: CustomShaderMaterial): Promise<void> {
    if (this.disposed || material.disposed) {
      throw new GpuJsError('INVALID_HANDLE', 'Renderer or CustomShaderMaterial has been disposed');
    }
    if (material._compiledSessions.has(this.sessionTag)) {
      return;
    }
    this.compilingShaderCount++;
    try {
      this.flushNow();
      await this.wasm.create_custom_material_async(
        material.id,
        material.mode === 'pbr-hook' ? 1 : 0,
        material.vertexWgsl,
        material.fragmentWgsl,
        new Float32Array(material.baseColor),
        material.metallic,
        material.roughness,
        material._alphaModeU32(),
        material._cullModeU32(),
        material._uniformData,
      );
      material._compiledSessions.add(this.sessionTag);
      material._dirtySlots.clear();
      material._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_MATERIAL, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(material, { opcode: Opcode.DESTROY_MATERIAL, id: material.id });
    } catch (err) {
      throw GpuJsError.fromUnknown(err, 'SHADER_COMPILATION_ERROR');
    } finally {
      this.compilingShaderCount--;
    }
  }

  /** Converts canvas-local CSS pixel coordinates to physical framebuffer pixel coordinates. */
  private cssToPhysicalCoord(cssX: number, cssY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? this.width / rect.width : 1;
    const scaleY = rect.height > 0 ? this.height / rect.height : 1;
    return [Math.floor(cssX * scaleX), Math.floor(cssY * scaleY)];
  }

  /**
   * Performs an O(1) on-demand GPU ID-Buffer single-pixel pick at canvas-local CSS coordinates
   * `(x, y)`, returning `null` for background/out-of-bounds or `{ nodeId, instanceId, worldPosition }`.
   *
   * Concurrent calls are serialized through an internal async FIFO queue so staging buffers
   * are never double-mapped (`FR-002`, `NFR-001`).
   */
  pick(x: number, y: number, camera?: Camera): Promise<GpuPickHit | null> {
    const task = this.pickQueue.then(async (): Promise<GpuPickHit | null> => {
      if (this.disposed) return null;
      const cam = camera ?? this.lastRenderedCamera;
      if (!cam || this.width === 0 || this.height === 0) return null;
      const [px, py] = this.cssToPhysicalCoord(x, y);
      if (px < 0 || py < 0 || px >= this.width || py >= this.height) return null;
      this.flushNow();
      const elapsedSec = this.startTimeMs > 0 ? (performance.now() - this.startTimeMs) * 0.001 : 0;
      const res = await this.wasm.pick_async(cam.id, px >>> 0, py >>> 0, elapsedSec);
      return res ?? null;
    });
    this.pickQueue = task.catch(() => null);
    return task;
  }

  /**
   * Performs an O(1) on-demand GPU ID-Buffer marquee box pick over canvas-local CSS rectangle
   * `(x, y, width, height)`, returning deduplicated `{ nodeId, instanceId }[]` hits (`FR-002`).
   */
  pickRect(
    x: number,
    y: number,
    width: number,
    height: number,
    camera?: Camera,
  ): Promise<GpuPickId[]> {
    const task = this.pickQueue.then(async (): Promise<GpuPickId[]> => {
      if (this.disposed) return [];
      const cam = camera ?? this.lastRenderedCamera;
      if (!cam || this.width === 0 || this.height === 0 || width <= 0 || height <= 0) return [];
      const [px0, py0] = this.cssToPhysicalCoord(x, y);
      const [px1, py1] = this.cssToPhysicalCoord(x + width, y + height);
      const rx = Math.max(0, Math.min(px0, px1));
      const ry = Math.max(0, Math.min(py0, py1));
      const rw = Math.max(0, Math.abs(px1 - px0));
      const rh = Math.max(0, Math.abs(py1 - py0));
      if (rw === 0 || rh === 0) return [];
      this.flushNow();
      const elapsedSec = this.startTimeMs > 0 ? (performance.now() - this.startTimeMs) * 0.001 : 0;
      return await this.wasm.pick_rect_async(
        cam.id,
        rx >>> 0,
        ry >>> 0,
        rw >>> 0,
        rh >>> 0,
        elapsedSec,
      );
    });
    this.pickQueue = task.catch(() => []);
    return task;
  }

  /**
   * Toggles MSAA sample count (`4` for 4× MSAA, `1` for off) dynamically on the next frame
   * without reloading the scene or leaking intermediate GPU textures.
   */
  setMsaa(samples: 1 | 4): void {
    const clean: 1 | 4 = samples >= 4 ? 4 : 1;
    if (this.renderConfig.msaa !== clean) {
      this.renderConfig.msaa = clean;
      this.dirtyRenderConfig = true;
    }
  }

  /** Selects the active HDR tone mapping operator (`'aces'`, `'agx'`, or `'none'`). */
  setToneMapping(mode: ToneMappingMode): void {
    if (this.renderConfig.toneMapping !== mode) {
      this.renderConfig.toneMapping = mode;
      this.dirtyRenderConfig = true;
    }
  }

  /** Sets linear exposure multiplier applied prior to HDR tone mapping (default `1.0`). */
  setExposure(exposure: number): void {
    const clean = Number.isFinite(exposure) ? Math.max(0, exposure) : 1.0;
    if (this.renderConfig.exposure !== clean) {
      this.renderConfig.exposure = clean;
      this.dirtyRenderConfig = true;
    }
  }

  /** Updates one or more physical Mipmap Bloom parameters dynamically at runtime. */
  setBloom(options: BloomOptions): void {
    const b = this.renderConfig.bloom;
    if (options.enabled !== undefined) b.enabled = options.enabled;
    if (options.threshold !== undefined) b.threshold = Math.max(0, options.threshold);
    if (options.knee !== undefined) b.knee = Math.max(0, options.knee);
    if (options.intensity !== undefined) b.intensity = Math.max(0, options.intensity);
    if (options.radius !== undefined) b.radius = Math.max(0, Math.min(4, options.radius));
    this.dirtyRenderConfig = true;
  }

  /** Returns a shallow snapshot of the active HDR/MSAA/Bloom/ToneMapping configuration. */
  getRenderConfig(): Readonly<RenderConfigSnapshot> {
    return {
      ...this.renderConfig,
      bloom: { ...this.renderConfig.bloom },
    };
  }

  /** Encodes `SET_RENDER_CONFIG` (32B) whenever MSAA, Bloom, Exposure, or ToneMapping changed. */
  private syncRenderConfig(): void {
    if (!this.dirtyRenderConfig) return;
    const c = this.renderConfig;
    const toneCode = c.toneMapping === 'agx' ? 1 : c.toneMapping === 'none' ? 2 : 0;
    this.encoder.beginCommand(Opcode.SET_RENDER_CONFIG, 32);
    this.encoder.writeU32(c.msaa);
    this.encoder.writeU32(toneCode);
    this.encoder.writeF32(c.exposure);
    this.encoder.writeU32(c.bloom.enabled ? 1 : 0);
    this.encoder.writeF32(c.bloom.threshold);
    this.encoder.writeF32(c.bloom.knee);
    this.encoder.writeF32(c.bloom.intensity);
    this.encoder.writeF32(c.bloom.radius);
    this.dirtyRenderConfig = false;
  }

  /** Encodes `CREATE_LIGHT` or `UPDATE_LIGHT` (68B) whenever a light is new or dirty. */
  private syncLight(light: Light): void {
    if (light.disposed) return;
    const isNew = !light._createdSessions.has(this.sessionTag);
    const dirDirtyShadow = light instanceof DirectionalLight && light._dirtyShadow;
    if (!isNew && !light._dirty && !dirDirtyShadow) return;

    if (isNew || light._dirty) {
      if (isNew) {
        light._createdSessions.add(this.sessionTag);
        light._onDispose = (id) => {
          this.encoder.beginCommand(Opcode.DESTROY_LIGHT, 4);
          this.encoder.writeU32(id);
        };
        this.finalizer?.register(light, { opcode: Opcode.DESTROY_LIGHT, id: light.id });
      }

      const [cosInner, cosOuter] = light._coneCos();
      // 17 * 4 = 68 bytes
      this.encoder.beginCommand(isNew ? Opcode.CREATE_LIGHT : Opcode.UPDATE_LIGHT, 68);
      this.encoder.writeU32(light.id);
      this.encoder.writeU32(light._kindTag());
      this.encoder.writeU32(light.enabled ? 1 : 0);
      this.encoder.writeU32(light._castShadow() ? 1 : 0);
      this.encoder.writeF32(light.position.x);
      this.encoder.writeF32(light.position.y);
      this.encoder.writeF32(light.position.z);
      this.encoder.writeF32(light.direction.x);
      this.encoder.writeF32(light.direction.y);
      this.encoder.writeF32(light.direction.z);
      this.encoder.writeF32(light.color[0]);
      this.encoder.writeF32(light.color[1]);
      this.encoder.writeF32(light.color[2]);
      this.encoder.writeF32(light.intensity);
      this.encoder.writeF32(light._range());
      this.encoder.writeF32(cosInner);
      this.encoder.writeF32(cosOuter);
      light._dirty = false;
    }

    if (light instanceof DirectionalLight && (isNew || light._dirtyShadow)) {
      const b = light.shadowBounds;
      // 10 * 4 = 40 bytes
      this.encoder.beginCommand(Opcode.SET_LIGHT_SHADOW, 40);
      this.encoder.writeU32(light.id);
      this.encoder.writeU32(light.shadowMapSize);
      this.encoder.writeF32(b.left);
      this.encoder.writeF32(b.right);
      this.encoder.writeF32(b.bottom);
      this.encoder.writeF32(b.top);
      this.encoder.writeF32(b.near);
      this.encoder.writeF32(b.far);
      this.encoder.writeF32(light.depthBias);
      this.encoder.writeF32(light.normalBias);
      light._dirtyShadow = false;
    }
  }

  /** Synchronizes node creation, hierarchy parent links, local TRS transforms, visibility, and mesh attachment. */
  private syncNode(node: ObjectNode, sceneRoot: Scene): void {
    if (node.disposed) return;

    if (!node._createdSessions.has(this.sessionTag)) {
      node._createdSessions.add(this.sessionTag);
      node._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_NODE, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(node, { opcode: Opcode.DESTROY_NODE, id: node.id });

      this.encoder.beginCommand(Opcode.CREATE_NODE, 12);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.layers);
      this.encoder.writeU32(node.visible ? 1 : 0);
      node._dirtyTransform = true;
      node._dirtyParent = true;
      node._dirtyState = false;
    }

    if (node._dirtyParent && node !== sceneRoot) {
      this.encoder.beginCommand(Opcode.SET_PARENT, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.parent ? node.parent.id : NO_PARENT_ID);
      node._dirtyParent = false;
    }

    if (node._dirtyTransform) {
      this.encoder.beginCommand(Opcode.SET_TRANSFORM_TRS, 44);
      this.encoder.writeU32(node.id);
      this.encoder.writeF32(node.position.x);
      this.encoder.writeF32(node.position.y);
      this.encoder.writeF32(node.position.z);
      this.encoder.writeF32(node.quaternion.x);
      this.encoder.writeF32(node.quaternion.y);
      this.encoder.writeF32(node.quaternion.z);
      this.encoder.writeF32(node.quaternion.w);
      this.encoder.writeF32(node.scale.x);
      this.encoder.writeF32(node.scale.y);
      this.encoder.writeF32(node.scale.z);
      node._dirtyTransform = false;
    }

    if (node._dirtyState) {
      this.encoder.beginCommand(Opcode.SET_VISIBLE, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.visible ? 1 : 0);

      this.encoder.beginCommand(Opcode.SET_LAYERS, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.layers);
      node._dirtyState = false;
    }

    if (node instanceof Mesh) {
      this.syncMaterial(node.material);
      if (!node._meshAttachedSessions.has(this.sessionTag)) {
        this.syncGeometry(node.geometry);
        node._meshAttachedSessions.add(this.sessionTag);
        const flags = (node.castShadow ? 1 : 0) | (node.receiveShadow ? 2 : 0);
        this.encoder.beginCommand(Opcode.ATTACH_MESH, 16);
        this.encoder.writeU32(node.id);
        this.encoder.writeU32(node.geometry.id);
        this.encoder.writeU32(node.material.id);
        this.encoder.writeU32(flags);
        node._dirtyMeshFlags = false;
      } else if (node._dirtyMeshFlags) {
        const flags = (node.castShadow ? 1 : 0) | (node.receiveShadow ? 2 : 0);
        this.encoder.beginCommand(Opcode.SET_MESH_FLAGS, 8);
        this.encoder.writeU32(node.id);
        this.encoder.writeU32(flags);
        node._dirtyMeshFlags = false;
      }
    }
  }

  /** Encodes `CREATE_CAMERA` or `UPDATE_CAMERA` (64B) whenever camera pose or projection changes. */
  private syncCamera(camera: Camera): void {
    if (camera.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Camera ${camera.id} has been disposed`);
    }
    const isNew = !camera._createdSessions.has(this.sessionTag);
    if (isNew) {
      camera._createdSessions.add(this.sessionTag);
      camera._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_CAMERA, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(camera, { opcode: Opcode.DESTROY_CAMERA, id: camera.id });
    }

    if (isNew || camera._dirty) {
      const p = camera._projectionParams();
      this.encoder.beginCommand(isNew ? Opcode.CREATE_CAMERA : Opcode.UPDATE_CAMERA, 64);
      this.encoder.writeU32(camera.id);
      this.encoder.writeU32(camera._kindTag());
      this.encoder.writeU32(camera.layers);
      this.encoder.writeF32(camera.position.x);
      this.encoder.writeF32(camera.position.y);
      this.encoder.writeF32(camera.position.z);
      this.encoder.writeF32(camera.quaternion.x);
      this.encoder.writeF32(camera.quaternion.y);
      this.encoder.writeF32(camera.quaternion.z);
      this.encoder.writeF32(camera.quaternion.w);
      for (let i = 0; i < 6; i++) {
        this.encoder.writeF32(p[i]);
      }
      camera._dirty = false;
    }
  }

  /** Encodes `SET_BACKGROUND_MODE` (28B) whenever `scene.background` changes. */
  private syncBackground(scene: Scene): void {
    if (!scene._dirtyBackground) return;
    const bg = scene.background;
    // tag(u32) + color(4xf32) + blur(f32) + intensity(f32) = 28 bytes
    this.encoder.beginCommand(Opcode.SET_BACKGROUND_MODE, 28);
    if (bg === 'transparent') {
      this.encoder.writeU32(2);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
    } else if (Array.isArray(bg)) {
      this.encoder.writeU32(0);
      this.encoder.writeF32(bg[0]);
      this.encoder.writeF32(bg[1]);
      this.encoder.writeF32(bg[2]);
      this.encoder.writeF32(bg[3] ?? 1.0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
    } else {
      this.encoder.writeU32(1);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
      this.encoder.writeF32(bg.blur ?? 0.25);
      this.encoder.writeF32(bg.intensity ?? 1.0);
    }
    scene._dirtyBackground = false;
  }

  /**
   * Synchronizes all dirty scene state into the Binary Command Buffer, flushes it in one
   * WASM FFI submission, and renders `scene` from the viewpoint of `camera`.
   *
   * @param scene - Scene containing nodes, lights, environment settings, and instanced pools.
   * @param camera - Active perspective or orthographic camera.
   * @throws {GpuJsError} With code `INVALID_HANDLE` if the renderer, camera, or a referenced resource is disposed.
   * @throws {GpuJsError} With code `DEVICE_LOST` (or propagated Rust error code) if submission/rendering fails.
   */
  render(scene: Scene, camera: Camera): void {
    if (this.disposed) {
      throw new GpuJsError('INVALID_HANDLE', 'WebGPURenderer has been disposed');
    }
    if (this.compilingShaderCount > 0) {
      return;
    }
    this.lastRenderedCamera = camera;

    // Keep perspective camera aspect locked to the current surface dimensions automatically.
    if (camera instanceof PerspectiveCamera && this.width > 0 && this.height > 0) {
      const aspect = this.width / this.height;
      if (Math.abs(camera.aspect - aspect) > 1e-4) {
        camera.aspect = aspect;
      }
    }

    // Isolate multiple JS `Scene` instances sharing one underlying Rust Engine:
    // when switching scenes, hide the previous scene's root, lights, and instanced pools,
    // and mark the newly active scene dirty so its state is restored cleanly.
    if (this.lastRenderedScene && this.lastRenderedScene !== scene) {
      const prev = this.lastRenderedScene;
      if (prev._createdSessions.has(this.sessionTag)) {
        this.encoder.beginCommand(Opcode.SET_VISIBLE, 8);
        this.encoder.writeU32(prev.id);
        this.encoder.writeU32(0);
      }
      for (const light of prev.lights) {
        if (!light.disposed && light._createdSessions.has(this.sessionTag)) {
          const [cosInner, cosOuter] = light._coneCos();
          this.encoder.beginCommand(Opcode.UPDATE_LIGHT, 68);
          this.encoder.writeU32(light.id);
          this.encoder.writeU32(light._kindTag());
          this.encoder.writeU32(0); // temporarily disabled while inactive
          this.encoder.writeU32(light._castShadow() ? 1 : 0);
          this.encoder.writeF32(light.position.x);
          this.encoder.writeF32(light.position.y);
          this.encoder.writeF32(light.position.z);
          this.encoder.writeF32(light.direction.x);
          this.encoder.writeF32(light.direction.y);
          this.encoder.writeF32(light.direction.z);
          this.encoder.writeF32(light.color[0]);
          this.encoder.writeF32(light.color[1]);
          this.encoder.writeF32(light.color[2]);
          this.encoder.writeF32(light.intensity);
          this.encoder.writeF32(light._range());
          this.encoder.writeF32(cosInner);
          this.encoder.writeF32(cosOuter);
        }
      }
      for (const pool of prev.instancedPools) {
        if (!pool.disposed && pool._createdSessions.has(this.sessionTag)) {
          const shadowFlags = (pool.castShadow ? 1 : 0) | (pool.receiveShadow ? 2 : 0);
          this.encoder.beginCommand(Opcode.SET_POOL_FLAGS, 20);
          this.encoder.writeU32(pool.id);
          this.encoder.writeU32(pool.gpuCulling ? 1 : 0);
          this.encoder.writeU32(0); // temporarily hidden while inactive
          this.encoder.writeU32(pool.layers);
          this.encoder.writeU32(shadowFlags);
        }
      }

      scene._dirtyState = true;
      scene._dirtyBackground = true;
      scene._dirtyEnv = true;
      for (const light of scene.lights) {
        light._dirty = true;
        if (light instanceof DirectionalLight) light._dirtyShadow = true;
      }
      for (const pool of scene.instancedPools) {
        pool._dirtyFlags = true;
      }
    }
    this.lastRenderedScene = scene;

    this.syncRenderConfig();
    this.syncBackground(scene);
    if (scene._dirtyEnv) {
      this.encoder.beginCommand(Opcode.SET_ENV_PARAMS, 8);
      this.encoder.writeF32(scene.environmentIntensity);
      this.encoder.writeF32(scene.environmentRotation);
      scene._dirtyEnv = false;
    }

    for (const light of scene.lights) {
      this.syncLight(light);
    }
    for (const [pool, gpuVisible] of this.activePoolVis) {
      if (pool.disposed) {
        this.activePoolVis.delete(pool);
        continue;
      }
      if (!scene.instancedPools.includes(pool) && gpuVisible) {
        const shadowFlags = (pool.castShadow ? 1 : 0) | (pool.receiveShadow ? 2 : 0);
        this.encoder.beginCommand(Opcode.SET_POOL_FLAGS, 20);
        this.encoder.writeU32(pool.id);
        this.encoder.writeU32(pool.gpuCulling ? 1 : 0);
        this.encoder.writeU32(0);
        this.encoder.writeU32(pool.layers);
        this.encoder.writeU32(shadowFlags);
        this.activePoolVis.set(pool, false);
      }
    }
    for (const pool of scene.instancedPools) {
      if (pool.disposed) continue;
      if (!pool._bridge) pool._bridge = this.poolBridge;
      this.poolBridge.ensurePoolAllocated(pool);
      this.syncMaterial(pool.material);
      if (pool._dirtyFlags || this.activePoolVis.get(pool) !== pool.visible) {
        const shadowFlags = (pool.castShadow ? 1 : 0) | (pool.receiveShadow ? 2 : 0);
        this.encoder.beginCommand(Opcode.SET_POOL_FLAGS, 20);
        this.encoder.writeU32(pool.id);
        this.encoder.writeU32(pool.gpuCulling ? 1 : 0);
        this.encoder.writeU32(pool.visible ? 1 : 0);
        this.encoder.writeU32(pool.layers);
        this.encoder.writeU32(shadowFlags);
        this.activePoolVis.set(pool, pool.visible);
        pool._dirtyFlags = false;
      }
    }
    scene.traverse((node) => this.syncNode(node, scene));
    this.syncCamera(camera);

    // Flush the entire frame's batched mutations in a single JS -> WASM boundary crossing.
    const cmdBytes = this.encoder.takeBytes();
    try {
      if (cmdBytes.byteLength > 0) {
        this.wasm.submit_commands(cmdBytes);
      }
      const elapsedSec = this.startTimeMs > 0 ? (performance.now() - this.startTimeMs) * 0.001 : 0;
      this.wasm.render(camera.id, elapsedSec);
    } catch (err) {
      throw GpuJsError.fromUnknown(err, 'DEVICE_LOST');
    }
  }

  /**
   * Stops any active animation loop, disconnects `ResizeObserver`, clears the global scene bridge,
   * and immediately destroys the underlying Rust/WebGPU engine and all GPU resources. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.setAnimationLoop(null);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    setActiveSceneAssetBridge(null);
    this.wasm.dispose();
  }
}
