import { GpuJsError } from '../errors.js';

export type TextureColorSpace = 'srgb' | 'linear';

export interface TextureOptions {
  colorSpace?: TextureColorSpace;
  generateMipmaps?: boolean;
}

let nextTextureId = 1;

/**
 * 2D GPU texture supporting PNG/JPEG/WebP URLs, `ImageBitmap`, `HTMLCanvasElement`,
 * and raw `Uint8Array` RGBA8 pixel buffers with automatic GPU Compute mipmap generation.
 */
export class Texture {
  public readonly id: number;
  public readonly width: number;
  public readonly height: number;
  public readonly colorSpace: TextureColorSpace;
  public readonly generateMipmaps: boolean;
  public readonly data: Uint8Array;
  public disposed = false;

  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  private constructor(
    width: number,
    height: number,
    data: Uint8Array,
    options: TextureOptions = {},
  ) {
    this.id = nextTextureId++;
    this.width = width;
    this.height = height;
    this.data = data;
    this.colorSpace = options.colorSpace ?? 'srgb';
    this.generateMipmaps = options.generateMipmaps ?? true;
  }

  static fromTypedArray(
    width: number,
    height: number,
    rgba: Uint8Array,
    options: TextureOptions = {},
  ): Texture {
    if (width <= 0 || height <= 0 || rgba.byteLength !== width * height * 4) {
      throw new GpuJsError(
        'BUFFER_LAYOUT_ERROR',
        `Expected ${width * height * 4} RGBA8 bytes for ${width}x${height} texture`,
      );
    }
    return new Texture(width, height, rgba, options);
  }

  static fromCanvas(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    options: TextureOptions = {},
  ): Texture {
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) {
      throw new GpuJsError('ASSET_DECODE_ERROR', 'Failed to acquire 2D canvas context for texture');
    }
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const rgba = new Uint8Array(
      imgData.data.buffer,
      imgData.data.byteOffset,
      imgData.data.byteLength,
    );
    return new Texture(canvas.width, canvas.height, rgba.slice(), options);
  }

  static fromImageBitmap(bitmap: ImageBitmap, options: TextureOptions = {}): Texture {
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(bitmap.width, bitmap.height)
        : Object.assign(document.createElement('canvas'), {
            width: bitmap.width,
            height: bitmap.height,
          });
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) {
      throw new GpuJsError('ASSET_DECODE_ERROR', 'Failed to decode ImageBitmap into RGBA8 buffer');
    }
    ctx.drawImage(bitmap, 0, 0);
    return Texture.fromCanvas(canvas, options);
  }

  static async fromUrl(url: string, options: TextureOptions = {}): Promise<Texture> {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new GpuJsError('ASSET_DECODE_ERROR', `Failed to fetch texture '${url}': HTTP ${resp.status}`);
    }
    const blob = await resp.blob();
    const bitmap = await createImageBitmap(blob);
    try {
      return Texture.fromImageBitmap(bitmap, options);
    } finally {
      bitmap.close();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}
