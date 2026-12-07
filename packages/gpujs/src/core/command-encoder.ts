/**
 * Opcodes synchronized with `crates/gpujs-core/src/command/mod.rs`.
 */
export const Opcode = {
  CREATE_NODE: 0x01,
  DESTROY_NODE: 0x02,
  SET_PARENT: 0x03,
  SET_TRANSFORM_TRS: 0x04,
  SET_VISIBLE: 0x05,
  SET_LAYERS: 0x06,
  SET_BACKGROUND_COLOR: 0x07,
  SET_BACKGROUND_MODE: 0x08,

  CREATE_CAMERA: 0x10,
  UPDATE_CAMERA: 0x11,
  DESTROY_CAMERA: 0x12,

  CREATE_GEOMETRY: 0x20,
  DESTROY_GEOMETRY: 0x21,
  ATTACH_MESH: 0x22,
  DETACH_MESH: 0x23,

  DESTROY_TEXTURE: 0x31,
  CREATE_BASIC_MATERIAL: 0x32,
  CREATE_PBR_MATERIAL: 0x33,
  UPDATE_PBR_MATERIAL: 0x34,
  DESTROY_MATERIAL: 0x36,

  CREATE_LIGHT: 0x40,
  UPDATE_LIGHT: 0x41,
  DESTROY_LIGHT: 0x42,
  SET_ENV_PARAMS: 0x43,
} as const;

export const NO_PARENT_ID = 0xffff_ffff;
export const NO_TEXTURE_ID = 0xffff_ffff;

/**
 * Growable 4-byte-aligned little-endian Binary Command Buffer writer.
 * Batches all routine JS scene mutations into a single WASM FFI submission per frame.
 */
export class CommandEncoder {
  private buffer: ArrayBuffer;
  private view: DataView;
  private bytes: Uint8Array;
  private offset = 0;

  constructor(initialBytes = 8192) {
    this.buffer = new ArrayBuffer(initialBytes);
    this.view = new DataView(this.buffer);
    this.bytes = new Uint8Array(this.buffer);
  }

  get byteLength(): number {
    return this.offset;
  }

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

  beginCommand(opcode: number, payloadBytes: number): void {
    this.ensureCapacity(8 + payloadBytes);
    this.view.setUint32(this.offset, opcode, true);
    this.view.setUint32(this.offset + 4, payloadBytes, true);
    this.offset += 8;
  }

  writeU32(value: number): void {
    this.view.setUint32(this.offset, value >>> 0, true);
    this.offset += 4;
  }

  writeF32(value: number): void {
    this.view.setFloat32(this.offset, value, true);
    this.offset += 4;
  }

  writeBytes(src: Uint8Array): void {
    this.ensureCapacity(src.byteLength);
    this.bytes.set(src, this.offset);
    this.offset += src.byteLength;
  }

  /** Returns a copy of accumulated bytes and resets the write cursor to 0. */
  takeBytes(): Uint8Array {
    if (this.offset === 0) {
      return new Uint8Array(0);
    }
    const slice = this.bytes.slice(0, this.offset);
    this.offset = 0;
    return slice;
  }
}
