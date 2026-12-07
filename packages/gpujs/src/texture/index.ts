import { GpuJsError } from '../errors.js';

/**
 * Sampling color space for a 2D {@link Texture}:
 * - `'srgb'`: Hardware sRGB-to-linear decode on sample (`rgba8unorm-srgb`). Use for `baseColorMap` and `emissiveMap`.
 * - `'linear'`: Raw linear values (`rgba8unorm`). Use for `normalMap`, `metallicRoughnessMap`, and `occlusionMap`.
 */
export type TextureColorSpace = 'srgb' | 'linear';

/** Configuration options for constructing a {@link Texture}. */
export interface TextureOptions {
  /** Sampling color space (default `'srgb'`). */
  colorSpace?: TextureColorSpace;
  /** Whether to generate a full mipmap chain on the GPU via compute shader (default `true`). */
  generateMipmaps?: boolean;
}

let nextTextureId = 1;

/**
 * 2D GPU texture supporting PNG/JPEG/WebP URLs, `ImageBitmap`, `HTMLCanvasElement`,
 * and raw `Uint8Array` RGBA8 pixel buffers with automatic GPU Compute mipmap generation.
 *
 * Textures are uploaded lazily by {@link WebGPURenderer} on the first frame a material
 * references them. Call {@link dispose} to deterministically free VRAM without waiting for GC.
 */
export class Texture {
  /** Unique monotonic client resource ID referenced by materials and binary commands. */
  public readonly id: number;
  /** Texture width in texels. */
  public readonly width: number;
  /** Texture height in texels. */
  public readonly height: number;
  /** GPU sampling color space (`'srgb'` or `'linear'`). */
  public readonly colorSpace: TextureColorSpace;
  /** Whether a full mipmap pyramid is generated on upload. */
  public readonly generateMipmaps: boolean;
  /** Raw tightly packed RGBA8 pixel data (`width * height * 4` bytes). */
  public readonly data: Uint8Array;
  /** `true` once {@link dispose} has been called; disposed textures cannot be bound. */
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

  /**
   * Creates a texture from a tightly packed RGBA8 `Uint8Array`.
   *
   * @param width - Image width in pixels (must be `> 0`).
   * @param height - Image height in pixels (must be `> 0`).
   * @param rgba - Raw pixel bytes of exact length `width * height * 4`.
   * @param options - Color space and mipmap options.
   * @returns Constructed {@link Texture}.
   * @throws {GpuJsError} With code `BUFFER_LAYOUT_ERROR` if dimensions or byte length do not match.
   */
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

  /**
   * Snapshots the current 2D pixel contents of an `HTMLCanvasElement` or `OffscreenCanvas`.
   *
   * @param canvas - Source 2D canvas.
   * @param options - Color space and mipmap options.
   * @returns Constructed {@link Texture} owning a copy of the canvas RGBA8 pixels.
   * @throws {GpuJsError} With code `ASSET_DECODE_ERROR` if a 2D context cannot be acquired.
   */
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

  /**
   * Decodes an `ImageBitmap` into an RGBA8 {@link Texture} via an offscreen/temporary 2D canvas.
   *
   * @param bitmap - Decoded browser `ImageBitmap`.
   * @param options - Color space and mipmap options.
   * @returns Constructed {@link Texture}.
   * @throws {GpuJsError} With code `ASSET_DECODE_ERROR` if the intermediate 2D context cannot be created.
   */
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

  /**
   * Fetches an image URL (PNG, JPEG, WebP, etc.), decodes it off the main thread via
   * `createImageBitmap`, and releases the temporary `ImageBitmap` immediately afterward.
   *
   * @param url - Image URL to fetch.
   * @param options - Color space and mipmap options.
   * @returns Promise resolving to the decoded {@link Texture}.
   * @throws {GpuJsError} With code `ASSET_DECODE_ERROR` on non-2xx HTTP status or decode failure.
   */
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
      // Explicitly close the browser ImageBitmap so decoded backing memory is freed immediately.
      bitmap.close();
    }
  }

  /**
   * Marks this texture disposed and enqueues a `DESTROY_TEXTURE` command on the owning
   * renderer to free its GPU texture and mipmap views. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}
