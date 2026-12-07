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

export class GpuJsError extends Error {
  public readonly code: GpuJsErrorCode;

  constructor(code: GpuJsErrorCode, message: string) {
    super(message);
    this.name = 'GpuJsError';
    this.code = code;
  }

  static fromUnknown(err: unknown, fallbackCode: GpuJsErrorCode = 'DEVICE_LOST'): GpuJsError {
    if (err instanceof GpuJsError) {
      return err;
    }
    if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
      const e = err as { code: GpuJsErrorCode; message: string };
      return new GpuJsError(e.code, String(e.message));
    }
    return new GpuJsError(fallbackCode, err instanceof Error ? err.message : String(err));
  }
}
