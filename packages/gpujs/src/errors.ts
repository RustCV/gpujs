/**
 * Machine-readable error codes emitted by the `gpujs` TypeScript SDK and its
 * underlying Rust/WASM WebGPU core (`mojing-core` / `gpujs-wasm`).
 *
 * - `WEBGPU_UNAVAILABLE`: `navigator.gpu` is missing or disabled in the current environment.
 * - `ADAPTER_NOT_FOUND`: WebGPU is present, but no suitable GPU adapter could be acquired.
 * - `DEVICE_LOST`: The WebGPU device was lost or encountered an unrecoverable driver error.
 * - `INVALID_HANDLE`: A disposed or uninitialized renderer, resource, or bridge handle was accessed.
 * - `CYCLE_DETECTED`: Attempted to create a cycle in the `ObjectNode` parent-child hierarchy.
 * - `BUFFER_LAYOUT_ERROR`: Vertex, index, or pixel buffer dimensions/strides violated layout invariants.
 * - `OUT_OF_BOUNDS`: An index, capacity, active instance count, or dirty range fell outside valid bounds.
 * - `ASSET_DECODE_ERROR`: Failed to fetch or decode an image, `.hdr` environment, or `.glb` asset.
 * - `SHADER_COMPILATION_ERROR`: A WGSL shader module failed compilation or pipeline validation.
 * - `COMMAND_DECODE_ERROR`: The Rust command decoder rejected a malformed binary command stream.
 */
export type GpuJsErrorCode =
  | 'WEBGPU_UNAVAILABLE'
  | 'ADAPTER_NOT_FOUND'
  | 'DEVICE_LOST'
  | 'INVALID_HANDLE'
  | 'CYCLE_DETECTED'
  | 'BUFFER_LAYOUT_ERROR'
  | 'OUT_OF_BOUNDS'
  | 'ASSET_DECODE_ERROR'
  | 'SHADER_COMPILATION_ERROR'
  | 'COMMAND_DECODE_ERROR';

/**
 * Structured error thrown by all `gpujs` APIs and propagated across the WASM FFI boundary.
 *
 * Consumers can branch deterministically on {@link GpuJsError.code} (e.g. to show a
 * WebGPU-unavailable banner or handle `DEVICE_LOST` recovery) rather than parsing error strings.
 */
export class GpuJsError extends Error {
  /** Machine-readable error category. */
  public readonly code: GpuJsErrorCode;

  /**
   * Creates a new structured `GpuJsError`.
   *
   * @param code - Stable error code identifying the failure class.
   * @param message - Human-readable diagnostic description.
   */
  constructor(code: GpuJsErrorCode, message: string) {
    super(message);
    this.name = 'GpuJsError';
    this.code = code;
  }

  /**
   * Normalizes any thrown value (including plain `{ code, message }` objects serialized
   * from Rust via `wasm-bindgen`) into a {@link GpuJsError} instance.
   *
   * @param err - Unknown error value caught from JS or WASM calls.
   * @param fallbackCode - Error code to assign when `err` carries no structured `code`.
   * @returns Existing or newly wrapped {@link GpuJsError}.
   */
  static fromUnknown(err: unknown, fallbackCode: GpuJsErrorCode = 'DEVICE_LOST'): GpuJsError {
    if (err instanceof GpuJsError) {
      return err;
    }
    // Preserve structured `{ code, message }` payloads thrown by Rust's `JsValue` error mapper.
    if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
      const e = err as { code: GpuJsErrorCode; message: string };
      return new GpuJsError(e.code, String(e.message));
    }
    return new GpuJsError(fallbackCode, err instanceof Error ? err.message : String(err));
  }
}
