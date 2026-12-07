import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { type Material } from '../material/index.js';

/**
 * Per-instance transform storage layout in an {@link InstancedPool}:
 * - `'trs'`: Compact 12-float (48-byte) layout per instance:
 *   `[px, py, pz, pad, qx, qy, qz, qw, sx, sy, sz, pad]`. The GPU compute shader
 *   expands TRS into a 4x4 matrix in parallel, eliminating CPU `Matrix4.compose()` cost
 *   and cutting PCIe/upload bandwidth by 25%.
 * - `'mat4'`: Full 16-float (64-byte) column-major 4x4 world transform matrix per instance.
 */
export type TransformMode = 'trs' | 'mat4';

/** Constructor options for {@link InstancedPool} (typically passed to {@link Scene.createInstancedPool}). */
export interface InstancedPoolOptions {
  /** Shared geometry drawn for every active visible instance in the pool. */
  geometry: Geometry;
  /** Shared material (`BasicMaterial` or `PbrMaterial`) used to shade all instances. */
  material: Material;
  /** Initial maximum instance capacity (must be finite and `> 0`). Growable via {@link InstancedPool.reserve}. */
  capacity: number;
  /** Per-instance transform encoding (`'trs'` recommended default, or `'mat4'`). */
  transformMode?: TransformMode;
  /** Enables GPU compute frustum culling + indirect draw compaction (default `true`). */
  gpuCulling?: boolean;
}

/**
 * Bitmask identifying which per-instance staging buffers were modified in a
 * {@link InstancedPool.markDirtyRange} call so Rust uploads only changed byte slices to the GPU.
 */
export const DirtyMask = {
  /** Per-instance transforms buffer (`12` or `16` `f32`s per instance). */
  TRANSFORMS: 1,
  /** Per-instance linear RGBA tint buffer (`4` `f32`s per instance). */
  COLORS: 2,
  /** Per-instance custom Vec4 payload buffer (`4` `f32`s per instance). */
  USER_DATA: 4,
  /** Per-instance `u32` flags buffer (bit `0` = visible). */
  FLAGS: 8,
  /** All four per-instance buffers combined (`TRANSFORMS | COLORS | USER_DATA | FLAGS`). */
  ALL: 15,
} as const;

/**
 * Internal renderer bridge providing safe, auto-rebinding WASM linear memory views
 * and command-buffer enqueue hooks for an {@link InstancedPool}.
 */
export interface InstancedPoolBridge {
  /** Lazily allocates the pool's WASM staging vectors and GPU storage buffers if not yet created. */
  ensurePoolAllocated(pool: InstancedPool): void;
  /** Synchronously grows the pool in WASM/GPU to `newCapacity`, preserving `[0..oldCapacity)`. */
  reservePoolNow(pool: InstancedPool, newCapacity: number): void;
  /** Returns a fresh/validated zero-copy `Float32Array` view over WASM transform memory. */
  getTransformsView(pool: InstancedPool): Float32Array;
  /** Returns a fresh/validated zero-copy `Float32Array` view over WASM RGBA color memory. */
  getColorsView(pool: InstancedPool): Float32Array;
  /** Returns a fresh/validated zero-copy `Float32Array` view over WASM custom `userData` memory. */
  getUserDataView(pool: InstancedPool): Float32Array;
  /** Returns a fresh/validated zero-copy `Uint32Array` view over WASM per-instance flags memory. */
  getFlagsView(pool: InstancedPool): Uint32Array;
  /** Queues a `MARK_POOL_DIRTY_RANGE` command for incremental `queue.writeBuffer` upload. */
  enqueueDirtyRange(poolId: number, start: number, count: number, mask: number): void;
  /** Queues a `SET_POOL_COUNT` command updating the active instance count. */
  enqueueSetCount(poolId: number, count: number): void;
  /** Queues a `DESTROY_INSTANCED_POOL` command freeing WASM + GPU storage buffers. */
  enqueueDestroyPool(poolId: number): void;
}

let nextPoolId = 1;

/**
 * Zero-copy GPU-Driven instanced object pool backed directly by WASM linear memory views.
 *
 * ## Zero-Copy WASM Linear Memory Safety
 * Rather than copying typed arrays across FFI on every frame, `InstancedPool` exposes
 * direct `Float32Array`/`Uint32Array` views into Rust's `WebAssembly.Memory.buffer`.
 *
 * Because **any** WASM heap allocation (such as calling {@link reserve}, creating another pool,
 * or importing a `.glb`) can trigger `WebAssembly.Memory.grow()`, which **detaches** every
 * previously created `ArrayBuffer` (`view.buffer.byteLength === 0`), all mutations are scoped
 * inside synchronous writer callbacks ({@link writeTransforms}, {@link writeColors},
 * {@link writeUserData}). On every entry, the bridge validates both the live `memory.buffer`
 * identity and the current Rust `Vec` byte pointer—automatically rebinding the view if memory
 * grew or reallocated. **Do not retain the `buf` parameter beyond the callback invocation.**
 *
 * ## GPU Lifetime Management
 * Call {@link dispose} when done to deterministically enqueue `DESTROY_INSTANCED_POOL` and
 * clear cached views; a `FinalizationRegistry` in {@link WebGPURenderer} also acts as a
 * garbage-collection safety net if `dispose()` is forgotten.
 */
export class InstancedPool {
  /** Unique monotonic client pool ID referenced in binary commands and WASM pointer queries. */
  public readonly id: number;
  /** Shared geometry drawn for every visible instance. */
  public readonly geometry: Geometry;
  /** Shared material shading every visible instance. */
  public readonly material: Material;
  /** Per-instance transform format (`'trs'` = 12 floats, `'mat4'` = 16 floats). */
  public readonly transformMode: TransformMode;
  /** `true` once {@link dispose} has been called; disposed pools throw `INVALID_HANDLE` on use. */
  public disposed = false;

  private _capacity: number;
  private _count = 0;
  private _gpuCulling: boolean;
  private _visible = true;
  private _layers = 1;
  private _castShadow = true;
  private _receiveShadow = true;

  /** @internal */
  public _dirtyFlags = true;
  /** @internal */
  public _createdSessions = new WeakSet<object>();
  /** @internal */
  public _bridge: InstancedPoolBridge | null = null;
  /** @internal Cached zero-copy view; auto-rebound whenever `wasmMemory.buffer` detaches or `ptr` moves. */
  public _cachedTransformsView: Float32Array | null = null;
  /** @internal Cached zero-copy view; auto-rebound whenever `wasmMemory.buffer` detaches or `ptr` moves. */
  public _cachedColorsView: Float32Array | null = null;
  /** @internal Cached zero-copy view; auto-rebound whenever `wasmMemory.buffer` detaches or `ptr` moves. */
  public _cachedUserDataView: Float32Array | null = null;
  /** @internal Cached zero-copy view; auto-rebound whenever `wasmMemory.buffer` detaches or `ptr` moves. */
  public _cachedFlagsView: Uint32Array | null = null;

  /**
   * Creates an `InstancedPool`. Prefer {@link Scene.createInstancedPool} so the pool is
   * automatically registered with the scene and bound to the active renderer bridge.
   *
   * @param options - Pool geometry, material, capacity, transform mode, and culling options.
   * @param bridge - Internal renderer bridge (auto-attached by `Scene.createInstancedPool`).
   * @throws {GpuJsError} With code `OUT_OF_BOUNDS` if `options.capacity` is not a finite number `> 0`.
   */
  constructor(options: InstancedPoolOptions, bridge: InstancedPoolBridge | null = null) {
    if (!Number.isFinite(options.capacity) || options.capacity <= 0) {
      throw new GpuJsError('OUT_OF_BOUNDS', 'InstancedPool capacity must be > 0');
    }
    this.id = nextPoolId++;
    this.geometry = options.geometry;
    this.material = options.material;
    this.transformMode = options.transformMode ?? 'trs';
    this._capacity = Math.floor(options.capacity);
    this._gpuCulling = options.gpuCulling ?? true;
    this._bridge = bridge;
  }

  /** Maximum number of instances currently allocated in WASM and GPU storage buffers. */
  get capacity(): number {
    return this._capacity;
  }

  /** Number of active instances `[0..count)` evaluated by GPU culling and rendering. */
  get count(): number {
    return this._count;
  }

  /** Number of floats per instance (`12` for TRS mode, `16` for Mat4 mode). */
  get transformStride(): number {
    return this.transformMode === 'mat4' ? 16 : 12;
  }

  /** Enables or disables GPU compute frustum culling for this pool. */
  get gpuCulling(): boolean {
    return this._gpuCulling;
  }
  set gpuCulling(v: boolean) {
    if (this._gpuCulling !== v) {
      this._gpuCulling = v;
      this._dirtyFlags = true;
    }
  }

  /** Controls whether the entire pool is rendered. */
  get visible(): boolean {
    return this._visible;
  }
  set visible(v: boolean) {
    if (this._visible !== v) {
      this._visible = v;
      this._dirtyFlags = true;
    }
  }

  /** 32-bit unsigned visibility layer mask tested against `camera.layers`. */
  get layers(): number {
    return this._layers;
  }
  set layers(mask: number) {
    const m = mask >>> 0;
    if (this._layers !== m) {
      this._layers = m;
      this._dirtyFlags = true;
    }
  }

  /** Whether instances in this pool cast shadows. */
  get castShadow(): boolean {
    return this._castShadow;
  }
  set castShadow(v: boolean) {
    if (this._castShadow !== v) {
      this._castShadow = v;
      this._dirtyFlags = true;
    }
  }

  /** Whether instances in this pool receive shadows. */
  get receiveShadow(): boolean {
    return this._receiveShadow;
  }
  set receiveShadow(v: boolean) {
    if (this._receiveShadow !== v) {
      this._receiveShadow = v;
      this._dirtyFlags = true;
    }
  }

  private requireBridge(): InstancedPoolBridge {
    if (this.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `InstancedPool ${this.id} has been disposed`);
    }
    if (!this._bridge) {
      throw new GpuJsError(
        'INVALID_HANDLE',
        'No active WebGPURenderer found; call await WebGPURenderer.create(canvas) before creating InstancedPool',
      );
    }
    return this._bridge;
  }

  /**
   * Grows capacity synchronously while preserving all existing instance data `[0..capacity)`.
   *
   * Because growing Rust's staging `Vec`s may both relocate their heap pointers and invoke
   * `WebAssembly.Memory.grow()` (detaching old `ArrayBuffer`s), all cached typed array views
   * are invalidated immediately so subsequent write callbacks rebind cleanly.
   *
   * @param newCapacity - Desired minimum instance capacity (no-op if `<= capacity`).
   * @throws {GpuJsError} With code `INVALID_HANDLE` if the pool is disposed or unbound.
   */
  reserve(newCapacity: number): void {
    const cap = Math.floor(newCapacity);
    if (cap <= this._capacity) return;
    const bridge = this.requireBridge();
    bridge.reservePoolNow(this, cap);
    this._capacity = cap;
    // Drop cached views immediately; Rust Vec reallocation / WASM memory.grow() invalidates old pointers.
    this._cachedTransformsView = null;
    this._cachedColorsView = null;
    this._cachedUserDataView = null;
    this._cachedFlagsView = null;
  }

  /**
   * Sets the number of active instances rendered from `[0..activeCount)`.
   *
   * @param activeCount - Active instance count in `[0, capacity]`.
   * @throws {GpuJsError} With code `OUT_OF_BOUNDS` if `activeCount < 0` or `> capacity`.
   * @throws {GpuJsError} With code `INVALID_HANDLE` if the pool is disposed or unbound.
   */
  setCount(activeCount: number): void {
    const c = Math.floor(activeCount);
    if (c < 0 || c > this._capacity) {
      throw new GpuJsError(
        'OUT_OF_BOUNDS',
        `Active count ${c} out of bounds for capacity ${this._capacity}`,
      );
    }
    this._count = c;
    const bridge = this.requireBridge();
    bridge.ensurePoolAllocated(this);
    bridge.enqueueSetCount(this.id, c);
  }

  /**
   * Enqueues an incremental dirty slice `[start, start + count)` for the buffers selected
   * by `mask` (from {@link DirtyMask}). During `render()`, Rust merges/uploads only dirty
   * byte ranges to the GPU instead of re-uploading the entire pool buffer.
   *
   * @param start - First modified instance index (`>= 0`).
   * @param count - Number of consecutive modified instances (`0` is a no-op).
   * @param mask - Bitmask of modified buffers (default `DirtyMask.ALL`).
   * @throws {GpuJsError} With code `OUT_OF_BOUNDS` if `[start, start + count)` exceeds `capacity`.
   * @throws {GpuJsError} With code `INVALID_HANDLE` if the pool is disposed or unbound.
   */
  markDirtyRange(start: number, count: number, mask: number = DirtyMask.ALL): void {
    if (count === 0) return;
    if (start < 0 || count < 0 || start + count > this._capacity) {
      throw new GpuJsError(
        'OUT_OF_BOUNDS',
        `Dirty range [${start}..${start + count}) exceeds capacity ${this._capacity}`,
      );
    }
    const bridge = this.requireBridge();
    bridge.ensurePoolAllocated(this);
    bridge.enqueueDirtyRange(this.id, start, count, mask);
  }

  /**
   * Provides a zero-copy `Float32Array` view directly into WASM linear memory for writing
   * per-instance transforms (`12` floats/instance in `'trs'` mode, `16` in `'mat4'` mode),
   * and automatically marks `[dirtyStart, dirtyStart + dirtyCount)` dirty for GPU upload.
   *
   * Safety: The view is verified against the live `WebAssembly.Memory.buffer` before invoking
   * `writer`. Never store `buf` outside `writer`, as future WASM allocations can detach it.
   *
   * @param writer - Synchronous callback receiving `(buf, activeCount, transformStride)`.
   * @param dirtyStart - First instance index to mark dirty after writing (default `0`).
   * @param dirtyCount - Number of instances to mark dirty (defaults to `active - dirtyStart`).
   * @throws {GpuJsError} With code `INVALID_HANDLE` or `OUT_OF_BOUNDS` on invalid pool/range state.
   */
  writeTransforms(
    writer: (buf: Float32Array, count: number, stride: number) => void,
    dirtyStart = 0,
    dirtyCount?: number,
  ): void {
    const bridge = this.requireBridge();
    const view = bridge.getTransformsView(this);
    const active = this._count || this._capacity;
    writer(view, active, this.transformStride);
    const len = dirtyCount ?? active - dirtyStart;
    if (len > 0) {
      this.markDirtyRange(dirtyStart, len, DirtyMask.TRANSFORMS);
    }
  }

  /**
   * Zero-copy linear RGBA color writer (`4` floats per instance) directly into WASM linear memory.
   * Automatically marks `[dirtyStart, dirtyStart + dirtyCount)` dirty with `DirtyMask.COLORS`.
   *
   * @param writer - Synchronous callback receiving `(buf, activeCount)`. Do not retain `buf`.
   * @param dirtyStart - First instance index to mark dirty (default `0`).
   * @param dirtyCount - Number of instances to mark dirty (defaults to `active - dirtyStart`).
   * @throws {GpuJsError} With code `INVALID_HANDLE` or `OUT_OF_BOUNDS` on invalid pool/range state.
   */
  writeColors(
    writer: (buf: Float32Array, count: number) => void,
    dirtyStart = 0,
    dirtyCount?: number,
  ): void {
    const bridge = this.requireBridge();
    const view = bridge.getColorsView(this);
    const active = this._count || this._capacity;
    writer(view, active);
    const len = dirtyCount ?? active - dirtyStart;
    if (len > 0) {
      this.markDirtyRange(dirtyStart, len, DirtyMask.COLORS);
    }
  }

  /**
   * Zero-copy custom Vec4 `userData` writer (`4` floats per instance) directly into WASM linear memory.
   * Automatically marks `[dirtyStart, dirtyStart + dirtyCount)` dirty with `DirtyMask.USER_DATA`.
   *
   * @param writer - Synchronous callback receiving `(buf, activeCount)`. Do not retain `buf`.
   * @param dirtyStart - First instance index to mark dirty (default `0`).
   * @param dirtyCount - Number of instances to mark dirty (defaults to `active - dirtyStart`).
   * @throws {GpuJsError} With code `INVALID_HANDLE` or `OUT_OF_BOUNDS` on invalid pool/range state.
   */
  writeUserData(
    writer: (buf: Float32Array, count: number) => void,
    dirtyStart = 0,
    dirtyCount?: number,
  ): void {
    const bridge = this.requireBridge();
    const view = bridge.getUserDataView(this);
    const active = this._count || this._capacity;
    writer(view, active);
    const len = dirtyCount ?? active - dirtyStart;
    if (len > 0) {
      this.markDirtyRange(dirtyStart, len, DirtyMask.USER_DATA);
    }
  }

  /**
   * Toggles per-instance visibility bit (`bit 0`) in the WASM flags buffer and marks only
   * that single instance slot dirty (`count = 1`) for minimal GPU upload overhead.
   *
   * @param index - Zero-based instance index in `[0, capacity)`.
   * @param visible - `true` to include in GPU culling/rendering, `false` to skip.
   * @throws {GpuJsError} With code `OUT_OF_BOUNDS` if `index` is outside `[0, capacity)`.
   * @throws {GpuJsError} With code `INVALID_HANDLE` if the pool is disposed or unbound.
   */
  setInstanceVisible(index: number, visible: boolean): void {
    if (index < 0 || index >= this._capacity) {
      throw new GpuJsError('OUT_OF_BOUNDS', `Instance index ${index} out of bounds`);
    }
    const bridge = this.requireBridge();
    const view = bridge.getFlagsView(this);
    // Bit 0 encodes per-instance visibility; preserve upper flag bits.
    const next = visible ? view[index] | 1 : view[index] & ~1;
    if (view[index] !== next) {
      view[index] = next;
      this.markDirtyRange(index, 1, DirtyMask.FLAGS);
    }
  }

  /**
   * Deterministically releases this pool's WASM staging vectors and GPU storage/indirect buffers
   * by enqueuing `DESTROY_INSTANCED_POOL` and clearing all cached linear-memory views. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._bridge?.enqueueDestroyPool(this.id);
    this._cachedTransformsView = null;
    this._cachedColorsView = null;
    this._cachedUserDataView = null;
    this._cachedFlagsView = null;
  }
}
