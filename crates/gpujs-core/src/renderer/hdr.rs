use std::f32::consts::{PI, TAU};

use crate::error::{GpuJsError, GpuJsResult};

/// Decoded linear HDR image stored as tightly packed `Rgba16Float` (IEEE 754 binary16 `u16` bits).
#[derive(Debug, Clone)]
pub struct HdrImageF16 {
    pub width: u32,
    pub height: u32,
    /// 4 `u16` half-floats per pixel (`R, G, B, A`).
    pub rgba_f16: Vec<u16>,
}

/// Converts a single `f32` to IEEE 754 binary16 (`u16` bit pattern), clamping to finite max `65504.0`
/// to avoid NaN/Inf artifacts in GPU IBL filtering.
#[inline]
pub fn f32_to_f16_bits(val: f32) -> u16 {
    let clamped = if val.is_nan() {
        0.0
    } else {
        val.clamp(-65504.0, 65504.0)
    };
    let bits = clamped.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let mant = bits & 0x007f_ffff;

    if exp == 0 {
        return sign;
    }
    let half_exp = exp - 127 + 15;
    if half_exp >= 31 {
        return sign | 0x7bff; // max finite f16
    }
    if half_exp <= 0 {
        if half_exp < -10 {
            return sign;
        }
        let shifted = (mant | 0x0080_0000) >> (14 - half_exp);
        return sign | (shifted as u16);
    }
    sign | ((half_exp as u16) << 10) | ((mant >> 13) as u16)
}

#[inline]
fn rgbe_to_linear_rgb(r: u8, g: u8, b: u8, e: u8) -> [f32; 3] {
    if e == 0 {
        [0.0, 0.0, 0.0]
    } else {
        let scale = 2.0f32.powi((e as i32) - 128 - 8);
        [
            (r as f32 + 0.5) * scale,
            (g as f32 + 0.5) * scale,
            (b as f32 + 0.5) * scale,
        ]
    }
}

/// Zero-dependency Radiance `.hdr` (RGBE) decoder supporting both flat and adaptive RLE scanlines.
pub fn decode_radiance_hdr(bytes: &[u8]) -> GpuJsResult<HdrImageF16> {
    if !bytes.starts_with(b"#?RADIANCE") && !bytes.starts_with(b"#?RGBE") {
        return Err(GpuJsError::AssetDecodeError(
            "Missing #?RADIANCE or #?RGBE header".into(),
        ));
    }

    // Scan header lines until an empty line precedes the resolution line.
    let mut pos = 0usize;
    let mut found_empty = false;
    while pos < bytes.len() {
        let line_start = pos;
        while pos < bytes.len() && bytes[pos] != b'\n' {
            pos += 1;
        }
        let line_end = if pos > line_start && bytes[pos - 1] == b'\r' {
            pos - 1
        } else {
            pos
        };
        if pos < bytes.len() {
            pos += 1; // skip '\n'
        }
        if line_end == line_start {
            found_empty = true;
            break;
        }
    }
    if !found_empty || pos >= bytes.len() {
        return Err(GpuJsError::AssetDecodeError(
            "Truncated HDR header (missing resolution line)".into(),
        ));
    }

    let res_start = pos;
    while pos < bytes.len() && bytes[pos] != b'\n' {
        pos += 1;
    }
    let res_line = std::str::from_utf8(&bytes[res_start..pos])
        .map_err(|_| GpuJsError::AssetDecodeError("Non-UTF8 HDR resolution line".into()))?
        .trim();
    if pos < bytes.len() {
        pos += 1;
    }

    // Standard format: "-Y <height> +X <width>"
    let tokens: Vec<&str> = res_line.split_whitespace().collect();
    if tokens.len() != 4 || tokens[0] != "-Y" || tokens[2] != "+X" {
        return Err(GpuJsError::AssetDecodeError(format!(
            "Unsupported HDR resolution header: '{res_line}'"
        )));
    }
    let height: u32 = tokens[1]
        .parse()
        .map_err(|_| GpuJsError::AssetDecodeError("Invalid HDR height".into()))?;
    let width: u32 = tokens[3]
        .parse()
        .map_err(|_| GpuJsError::AssetDecodeError("Invalid HDR width".into()))?;
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err(GpuJsError::AssetDecodeError(format!(
            "Invalid HDR dimensions {width}x{height}"
        )));
    }

    let w = width as usize;
    let h = height as usize;
    let mut rgba_f16 = Vec::with_capacity(w * h * 4);
    let mut scanline = vec![[0u8; 4]; w];
    let one_f16 = f32_to_f16_bits(1.0);

    for _y in 0..h {
        if pos + 4 > bytes.len() {
            return Err(GpuJsError::AssetDecodeError("Truncated HDR scanline".into()));
        }
        let b0 = bytes[pos];
        let b1 = bytes[pos + 1];
        let b2 = bytes[pos + 2];
        let b3 = bytes[pos + 3];

        let is_new_rle = w >= 8
            && w <= 0x7fff
            && b0 == 2
            && b1 == 2
            && (b2 & 0x80) == 0
            && (((b2 as usize) << 8) | (b3 as usize)) == w;

        if is_new_rle {
            pos += 4;
            for ch in 0..4 {
                let mut x = 0usize;
                while x < w {
                    if pos >= bytes.len() {
                        return Err(GpuJsError::AssetDecodeError("Truncated HDR RLE data".into()));
                    }
                    let count = bytes[pos] as usize;
                    pos += 1;
                    if count > 128 {
                        let run = count - 128;
                        if pos >= bytes.len() || x + run > w {
                            return Err(GpuJsError::AssetDecodeError(
                                "Corrupt HDR RLE run length".into(),
                            ));
                        }
                        let val = bytes[pos];
                        pos += 1;
                        for k in 0..run {
                            scanline[x + k][ch] = val;
                        }
                        x += run;
                    } else {
                        if count == 0 || pos + count > bytes.len() || x + count > w {
                            return Err(GpuJsError::AssetDecodeError(
                                "Corrupt HDR RLE literal run".into(),
                            ));
                        }
                        for k in 0..count {
                            scanline[x + k][ch] = bytes[pos + k];
                        }
                        pos += count;
                        x += count;
                    }
                }
            }
        } else {
            // Flat uncompressed RGBE scanline
            let needed = w * 4;
            if pos + needed > bytes.len() {
                return Err(GpuJsError::AssetDecodeError(
                    "Truncated flat HDR scanline".into(),
                ));
            }
            for x in 0..w {
                let off = pos + x * 4;
                scanline[x] = [bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]];
            }
            pos += needed;
        }

        for px in &scanline {
            let rgb = rgbe_to_linear_rgb(px[0], px[1], px[2], px[3]);
            rgba_f16.push(f32_to_f16_bits(rgb[0]));
            rgba_f16.push(f32_to_f16_bits(rgb[1]));
            rgba_f16.push(f32_to_f16_bits(rgb[2]));
            rgba_f16.push(one_f16);
        }
    }

    Ok(HdrImageF16 {
        width,
        height,
        rgba_f16,
    })
}

/// Synthesizes a high-dynamic-range studio softbox environment equirectangular image (overhead key,
/// warm rim softbox, cool fill, and soft horizon gradient). Used as default environment & in deterministic tests.
pub fn generate_procedural_studio_hdr(width: u32, height: u32) -> HdrImageF16 {
    let w = width.max(16) as usize;
    let h = height.max(8) as usize;
    let mut rgba_f16 = Vec::with_capacity(w * h * 4);
    let one_f16 = f32_to_f16_bits(1.0);

    let key_dir = glam::Vec3::new(0.55, 0.72, 0.42).normalize();
    let rim_dir = glam::Vec3::new(-0.75, 0.35, -0.55).normalize();
    let fill_dir = glam::Vec3::new(-0.35, 0.25, 0.90).normalize();

    for y in 0..h {
        let v = (y as f32 + 0.5) / h as f32;
        let theta = v * PI;
        let sin_t = theta.sin();
        let cos_t = theta.cos();

        for x in 0..w {
            let u = (x as f32 + 0.5) / w as f32;
            let phi = (u - 0.5) * TAU;
            let dir = glam::Vec3::new(sin_t * phi.cos(), cos_t, sin_t * phi.sin());

            // Base sky / floor studio gradient
            let up_t = (dir.y * 0.5 + 0.5).clamp(0.0, 1.0);
            let mut rgb = glam::Vec3::new(0.08, 0.09, 0.12)
                .lerp(glam::Vec3::new(0.28, 0.34, 0.46), up_t.powf(1.3));

            // Bright HDR overhead softbox (peak radiance ~6.5)
            let key = dir.dot(key_dir).max(0.0).powf(24.0);
            rgb += glam::Vec3::new(6.5, 6.2, 5.8) * key;

            // Warm rim softbox (peak radiance ~3.8)
            let rim = dir.dot(rim_dir).max(0.0).powf(18.0);
            rgb += glam::Vec3::new(3.8, 2.4, 1.4) * rim;

            // Cool fill reflection panel (peak radiance ~2.0)
            let fill = dir.dot(fill_dir).max(0.0).powf(12.0);
            rgb += glam::Vec3::new(1.1, 1.6, 2.4) * fill;

            rgba_f16.push(f32_to_f16_bits(rgb.x));
            rgba_f16.push(f32_to_f16_bits(rgb.y));
            rgba_f16.push(f32_to_f16_bits(rgb.z));
            rgba_f16.push(one_f16);
        }
    }

    HdrImageF16 {
        width: w as u32,
        height: h as u32,
        rgba_f16,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_flat_radiance_hdr_succeeds() {
        let mut raw = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 2\n".to_vec();
        // 4 pixels of (128, 128, 128, 129) -> ~1.0 linear
        for _ in 0..4 {
            raw.extend_from_slice(&[128, 128, 128, 129]);
        }
        let img = decode_radiance_hdr(&raw).unwrap();
        assert_eq!((img.width, img.height), (2, 2));
        assert_eq!(img.rgba_f16.len(), 16);
    }

    #[test]
    fn decode_rle_radiance_hdr_succeeds() {
        let mut raw = b"#?RGBE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n".to_vec();
        // New RLE scanline header: 2, 2, hi(8)=0, lo(8)=8
        raw.extend_from_slice(&[2, 2, 0, 8]);
        // 4 channels each encoded as a run of 8 identical bytes (128 + 8 = 136)
        raw.extend_from_slice(&[136, 128, 136, 64, 136, 32, 136, 129]);
        let img = decode_radiance_hdr(&raw).unwrap();
        assert_eq!((img.width, img.height), (8, 1));
        assert_eq!(img.rgba_f16.len(), 32);
    }

    #[test]
    fn malformed_hdr_returns_asset_decode_error() {
        let err = decode_radiance_hdr(b"not an hdr file").unwrap_err();
        assert_eq!(err.code(), "ASSET_DECODE_ERROR");
    }
}
