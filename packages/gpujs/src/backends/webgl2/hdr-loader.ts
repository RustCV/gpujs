import { GpuJsError } from '../../errors.js';

export interface DecodedHdrImage {
  readonly width: number;
  readonly height: number;
  /** Linear floating-point RGBA pixels (`width * height * 4`). */
  readonly rgba: Float32Array;
}

/**
 * Decodes a Radiance RGBE (`.hdr`) image supporting both flat and adaptive RLE scanlines.
 */
export function decodeRadianceHdr(bytes: Uint8Array): DecodedHdrImage {
  if (bytes.byteLength < 16) {
    throw new GpuJsError('ASSET_DECODE_ERROR', 'Radiance .hdr buffer is too small');
  }

  // Locate header end (blank line "\n\n") and resolution string "-Y H +X W\n"
  let pos = 0;
  const readLine = (): string => {
    const start = pos;
    while (pos < bytes.byteLength && bytes[pos] !== 0x0a) pos++;
    const end = pos > start && bytes[pos - 1] === 0x0d ? pos - 1 : pos;
    if (pos < bytes.byteLength) pos++;
    let s = '';
    for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s;
  };

  const magic = readLine();
  if (!magic.startsWith('#?RADIANCE') && !magic.startsWith('#?RGBE')) {
    throw new GpuJsError('ASSET_DECODE_ERROR', 'Invalid Radiance .hdr magic header');
  }

  while (pos < bytes.byteLength) {
    const line = readLine();
    if (line.trim() === '') break;
  }

  const resLine = readLine().trim();
  const m = /^-Y\s+(\d+)\s+\+X\s+(\d+)$/.exec(resLine);
  if (!m) {
    throw new GpuJsError('ASSET_DECODE_ERROR', `Unsupported .hdr resolution header: "${resLine}"`);
  }
  const height = parseInt(m[1], 10);
  const width = parseInt(m[2], 10);
  if (width <= 0 || height <= 0 || width > 16384 || height > 8192) {
    throw new GpuJsError('ASSET_DECODE_ERROR', `Invalid .hdr dimensions ${width}x${height}`);
  }

  const rgba = new Float32Array(width * height * 4);
  const scanline = new Uint8Array(width * 4);

  const writeRgbeRow = (y: number) => {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const r = scanline[x];
      const g = scanline[width + x];
      const b = scanline[width * 2 + x];
      const e = scanline[width * 3 + x];
      const o = rowOff + x * 4;
      if (e > 0) {
        const scale = Math.pow(2, e - 128) / 256;
        rgba[o] = r * scale;
        rgba[o + 1] = g * scale;
        rgba[o + 2] = b * scale;
      } else {
        rgba[o] = 0;
        rgba[o + 1] = 0;
        rgba[o + 2] = 0;
      }
      rgba[o + 3] = 1.0;
    }
  };

  for (let y = 0; y < height; y++) {
    if (pos + 4 > bytes.byteLength) {
      throw new GpuJsError('ASSET_DECODE_ERROR', 'Unexpected EOF while decoding .hdr scanline');
    }
    const b0 = bytes[pos], b1 = bytes[pos + 1], b2 = bytes[pos + 2], b3 = bytes[pos + 3];
    const isNewRle = b0 === 2 && b1 === 2 && (b2 & 0x80) === 0 && ((b2 << 8) | b3) === width;

    if (isNewRle && width >= 8 && width <= 0x7fff) {
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        const chOff = ch * width;
        while (x < width) {
          if (pos >= bytes.byteLength) {
            throw new GpuJsError('ASSET_DECODE_ERROR', 'Truncated .hdr RLE channel');
          }
          const count = bytes[pos++];
          if (count > 128) {
            const run = count - 128;
            if (pos >= bytes.byteLength || x + run > width) {
              throw new GpuJsError('ASSET_DECODE_ERROR', 'Invalid .hdr RLE run length');
            }
            const val = bytes[pos++];
            scanline.fill(val, chOff + x, chOff + x + run);
            x += run;
          } else {
            if (count === 0 || pos + count > bytes.byteLength || x + count > width) {
              throw new GpuJsError('ASSET_DECODE_ERROR', 'Invalid .hdr literal run length');
            }
            scanline.set(bytes.subarray(pos, pos + count), chOff + x);
            pos += count;
            x += count;
          }
        }
      }
      writeRgbeRow(y);
    } else {
      // Uncompressed flat RGBE scanline
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (pos + 4 > bytes.byteLength) {
          throw new GpuJsError('ASSET_DECODE_ERROR', 'Truncated flat .hdr scanline');
        }
        const r = bytes[pos++], g = bytes[pos++], b = bytes[pos++], e = bytes[pos++];
        const o = rowOff + x * 4;
        if (e > 0) {
          const scale = Math.pow(2, e - 128) / 256;
          rgba[o] = r * scale;
          rgba[o + 1] = g * scale;
          rgba[o + 2] = b * scale;
        }
        rgba[o + 3] = 1.0;
      }
    }
  }

  return { width, height, rgba };
}

/** Generates a studio-lit procedural equirectangular HDR environment (sky + warm key sun + ground bounce). */
export function createDefaultStudioHdr(width = 128, height = 64): DecodedHdrImage {
  const rgba = new Float32Array(width * height * 4);
  const sunX = 0.56, sunY = 0.62, sunZ = 0.55;
  const sunLen = Math.hypot(sunX, sunY, sunZ);
  const sx = sunX / sunLen, sy = sunY / sunLen, sz = sunZ / sunLen;

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const theta = v * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const phi = (u - 0.5) * Math.PI * 2;
      const dx = sinT * Math.cos(phi);
      const dy = cosT;
      const dz = sinT * Math.sin(phi);

      const t = Math.max(0, Math.min(1, dy * 0.5 + 0.5));
      let r = 0.14 + 0.36 * Math.pow(t, 1.3);
      let g = 0.17 + 0.43 * Math.pow(t, 1.15);
      let b = 0.24 + 0.58 * Math.pow(t, 0.9);
      if (dy < 0) {
        const gMix = Math.min(1, -dy * 2.0);
        r = r * (1 - gMix) + 0.09 * gMix;
        g = g * (1 - gMix) + 0.1 * gMix;
        b = b * (1 - gMix) + 0.13 * gMix;
      }
      const sunDot = Math.max(0, dx * sx + dy * sy + dz * sz);
      const sunGlow = Math.pow(sunDot, 28) * 4.5 + Math.pow(sunDot, 180) * 14.0;
      r += sunGlow * 1.05;
      g += sunGlow * 0.92;
      b += sunGlow * 0.72;

      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 1.0;
    }
  }
  return { width, height, rgba };
}
