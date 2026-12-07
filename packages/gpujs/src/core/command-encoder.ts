/**
 * Binary Command Buffer opcode table synchronized 1:1 with `crates/gpujs-core/src/command/mod.rs`.
 *
 * ## Wire Format
 * Every command in the stream is strictly **4-byte aligned** and **little-endian**:
 * ```text
 * +--------------------+--------------------+----------------------------------+
 * | opcode: u32 (4B)   | payloadBytes: u32  | payload (payloadBytes, 4B mult.) |
 * +--------------------+--------------------+----------------------------------+
 * ```
 *
 * ## Opcode Groups
 * - `0x01–0x08`: Scene graph nodes, hierarchy, TRS transforms, visibility, layers, and background.
 * - `0x10–0x12`: Camera creation, projection/pose updates, and destruction.
 * - `0x20–0x23`: Interleaved vertex/index geometry lifecycle and mesh attachment.
 * - `0x31–0x36`: Texture destruction and Basic/PBR material creation, updates, and destruction.
 * - `0x40–0x43`: Analytic light lifecycle and HDR IBL environment parameters.
 * - `0x50–0x55`: Zero-copy `InstancedPool` allocation, capacity reserve, active count, dirty ranges, and flags.
 * - `0x61`: GPU frustum culling debug controls (Freeze Frustum).
 */
export const Opcode = {
  /** Create a scene node (`[nodeId: u32, layers: u32, visible: u32]`, 12B). */
  CREATE_NODE: 0x01,
  /** Destroy a scene node (`[nodeId: u32]`, 4B). */
  DESTROY_NODE: 0x02,
  /** Reparent a node (`[nodeId: u32, parentId: u32 | NO_PARENT_ID]`, 8B). */
  SET_PARENT: 0x03,
  /** Set local TRS transform (`[nodeId: u32, pos: f32x3, quat: f32x4, scale: f32x3]`, 44B). */
  SET_TRANSFORM_TRS: 0x04,
  /** Toggle node visibility (`[nodeId: u32, visible: u32]`, 8B). */
  SET_VISIBLE: 0x05,
  /** Update 32-bit visibility layer bitmask (`[nodeId: u32, layers: u32]`, 8B). */
  SET_LAYERS: 0x06,
  /** Legacy solid background RGBA clear color. */
  SET_BACKGROUND_COLOR: 0x07,
  /** Set background mode (`[tag: u32, rgba: f32x4, blur: f32, intensity: f32]`, 28B). */
  SET_BACKGROUND_MODE: 0x08,

  /** Create a perspective or orthographic camera (64B). */
  CREATE_CAMERA: 0x10,
  /** Update an existing camera's pose, layers, and projection parameters (64B). */
  UPDATE_CAMERA: 0x11,
  /** Destroy a camera (`[cameraId: u32]`, 4B). */
  DESTROY_CAMERA: 0x12,

  /** Upload interleaved `VertexPbr` + `u32` index buffers (`12 + vertBytes + idxBytes`). */
  CREATE_GEOMETRY: 0x20,
  /** Destroy GPU geometry buffers (`[geoId: u32]`, 4B). */
  DESTROY_GEOMETRY: 0x21,
  /** Attach geometry + material + shadow flags to a node (`16B`). */
  ATTACH_MESH: 0x22,
  /** Detach mesh rendering state from a node. */
  DETACH_MESH: 0x23,
  /** Update `castShadow` / `receiveShadow` flags on an attached mesh (`[nodeId: u32, flags: u32]`, 8B). */
  SET_MESH_FLAGS: 0x24,

  /** Destroy a GPU texture (`[texId: u32]`, 4B). */
  DESTROY_TEXTURE: 0x31,
  /** Create an unlit basic material (`[matId: u32, rgba: f32x4, cullMode: u32]`, 24B). */
  CREATE_BASIC_MATERIAL: 0x32,
  /** Create a metallic-roughness PBR material and bind texture IDs (`80B`). */
  CREATE_PBR_MATERIAL: 0x33,
  /** Update scalar/texture fields on an existing PBR material without pipeline stalls (`80B`). */
  UPDATE_PBR_MATERIAL: 0x34,
  /** Destroy a material (`[matId: u32]`, 4B). */
  DESTROY_MATERIAL: 0x36,
  /** Update one `vec4<f32>` uniform slot on a `CustomShaderMaterial` (`24B`). */
  UPDATE_CUSTOM_UNIFORM: 0x37,

  /** Create an analytic directional/point/spot light (`68B`). */
  CREATE_LIGHT: 0x40,
  /** Update an existing light's parameters (`68B`). */
  UPDATE_LIGHT: 0x41,
  /** Destroy a light (`[lightId: u32]`, 4B). */
  DESTROY_LIGHT: 0x42,
  /** Set HDR IBL environment intensity and azimuth rotation (`[intensity: f32, rotation: f32]`, 8B). */
  SET_ENV_PARAMS: 0x43,
  /** Configure directional light Reverse-Z shadow map size, ortho bounds, and biases (`40B`). */
  SET_LIGHT_SHADOW: 0x44,

  /** Allocate a zero-copy `InstancedPool` in WASM linear memory and GPU storage buffers (`24B`). */
  CREATE_INSTANCED_POOL: 0x50,
  /** Grow an existing pool's capacity while preserving `[0..oldCapacity)` (`[poolId: u32, cap: u32]`, 8B). */
  RESERVE_INSTANCED_POOL: 0x51,
  /** Set active rendered instance count (`[poolId: u32, count: u32]`, 8B). */
  SET_POOL_COUNT: 0x52,
  /** Mark a contiguous slice of pool staging buffers dirty for incremental GPU upload (`16B`). */
  MARK_POOL_DIRTY_RANGE: 0x53,
  /** Update pool-wide flags (`gpuCulling`, `visible`, `layers`, `shadowFlags`, `20B`). */
  SET_POOL_FLAGS: 0x54,
  /** Destroy an instanced pool and release its GPU & WASM backing buffers (`[poolId: u32]`, 4B). */
  DESTROY_INSTANCED_POOL: 0x55,

  /** Update global HDR/MSAA/Bloom/ToneMapping configuration (`32B`). */
  SET_RENDER_CONFIG: 0x60,
  /** Toggle frozen GPU culling frustum + wireframe overlay (`[enabled: u32]`, 4B). */
  SET_FREEZE_CULLING: 0x61,
} as const;

/** Wire sentinel (`0xFFFF_FFFF`) indicating that a scene node has no parent (root-level). */
export const NO_PARENT_ID = 0xffff_ffff;
/** Wire sentinel (`0xFFFF_FFFF`) indicating an unbound optional PBR texture slot. */
export const NO_TEXTURE_ID = 0xffff_ffff;

/**
 * Growable 4-byte-aligned little-endian Binary Command Buffer writer.
 *
 * ## Why Batching Matters
 * Crossing the JS -> WASM FFI boundary per scene object (transforms, materials, lights,
 * visibility toggles) incurs measurable marshaling and call overhead at scale. Instead,
 * `CommandEncoder` packs every routine mutation during a frame into a single contiguous
 * `ArrayBuffer` using `DataView` (explicit little-endian), which `WebGPURenderer` flushes
 * in one `wasm.submit_commands(bytes)` call before rendering.
 */
export class CommandEncoder {
  private buffer: ArrayBuffer;
  private view: DataView;
  private bytes: Uint8Array;
  private offset = 0;

  /**
   * Allocates an encoder backed by a growable `ArrayBuffer`.
   *
   * @param initialBytes - Initial backing buffer capacity in bytes (default `8192`).
   */
  constructor(initialBytes = 8192) {
    this.buffer = new ArrayBuffer(initialBytes);
    this.view = new DataView(this.buffer);
    this.bytes = new Uint8Array(this.buffer);
  }

  /** Number of encoded bytes currently queued for submission. */
  get byteLength(): number {
    return this.offset;
  }

  /**
   * Ensures at least `extraBytes` of contiguous free space remain at `this.offset`,
   * doubling the backing `ArrayBuffer` capacity when needed to keep writes amortized O(1).
   */
  private ensureCapacity(extraBytes: number): void {
    const needed = this.offset + extraBytes;
    if (needed <= this.buffer.byteLength) return;
    let newSize = this.buffer.byteLength;
    while (newSize < needed) {
      newSize *= 2;
    }
    const nextBuf = new ArrayBuffer(newSize);
    new Uint8Array(nextBuf).set(this.bytes.subarray(0, this.offset));
    this.buffer = nextBuf;
    this.view = new DataView(nextBuf);
    this.bytes = new Uint8Array(nextBuf);
  }

  /**
   * Reserves space for and writes an 8-byte little-endian command header
   * (`[opcode: u32, payloadBytes: u32]`).
   *
   * Callers must subsequently write exactly `payloadBytes` bytes (a multiple of 4)
   * using {@link writeU32}, {@link writeF32}, and/or {@link writeBytes}.
   *
   * @param opcode - Command identifier from {@link Opcode}.
   * @param payloadBytes - Exact payload length in bytes (must be 4-byte aligned).
   */
  beginCommand(opcode: number, payloadBytes: number): void {
    this.ensureCapacity(8 + payloadBytes);
    this.view.setUint32(this.offset, opcode, true);
    this.view.setUint32(this.offset + 4, payloadBytes, true);
    this.offset += 8;
  }

  /**
   * Appends a little-endian unsigned 32-bit integer (`u32`, 4 bytes).
   *
   * @param value - Integer value (coerced to unsigned 32-bit via `>>> 0`).
   */
  writeU32(value: number): void {
    this.view.setUint32(this.offset, value >>> 0, true);
    this.offset += 4;
  }

  /**
   * Appends a little-endian IEEE 754 32-bit float (`f32`, 4 bytes).
   *
   * @param value - Floating-point value to encode.
   */
  writeF32(value: number): void {
    this.view.setFloat32(this.offset, value, true);
    this.offset += 4;
  }

  /**
   * Appends a raw byte slice (such as pre-packed little-endian `Float32Array` vertex
   * or `Uint32Array` index data) directly into the command stream.
   *
   * @param src - Byte view to copy into the encoder buffer.
   */
  writeBytes(src: Uint8Array): void {
    this.ensureCapacity(src.byteLength);
    this.bytes.set(src, this.offset);
    this.offset += src.byteLength;
  }

  /**
   * Returns a standalone `Uint8Array` copy of all accumulated command bytes and resets
   * the write cursor to `0` so the internal backing buffer can be reused next frame.
   *
   * @returns Encoded command buffer ready for `WasmEngineHandle.submit_commands()`, or an empty `Uint8Array`.
   */
  takeBytes(): Uint8Array {
    if (this.offset === 0) {
      return new Uint8Array(0);
    }
    const slice = this.bytes.slice(0, this.offset);
    this.offset = 0;
    return slice;
  }
}
