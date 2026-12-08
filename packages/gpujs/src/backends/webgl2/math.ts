/**
 * Pure-TypeScript column-major 3D math utilities strictly isolated inside the
 * WebGL2 compatibility backend (`[-1, 1]` clip-space projection, right-handed Y-up).
 */

export type Mat4 = Float32Array;
export type Mat3 = Float32Array;

export function identityMat4(out: Mat4 = new Float32Array(16)): Mat4 {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

export function mulMat4(a: Mat4, b: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let col = 0; col < 4; col++) {
    const o = col * 4;
    const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
    out[o] = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[o + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[o + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[o + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
  return out;
}

export function composeTRS(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = px;
  out[13] = py;
  out[14] = pz;
  out[15] = 1;
  return out;
}

/** Standard right-handed OpenGL / WebGL2 perspective projection mapping near -> -1, far -> +1. */
export function perspectiveGL(
  fovRad: number,
  aspect: number,
  near: number,
  far: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const f = 1.0 / Math.tan(Math.max(0.01, fovRad) * 0.5);
  const safeAspect = Math.max(1e-4, aspect);
  const safeNear = Math.max(1e-4, near);
  const safeFar = Number.isFinite(far) && far > safeNear ? far : 100_000;
  const nf = 1.0 / (safeNear - safeFar);

  out.fill(0);
  out[0] = f / safeAspect;
  out[5] = f;
  out[10] = (safeFar + safeNear) * nf;
  out[11] = -1;
  out[14] = 2 * safeFar * safeNear * nf;
  return out;
}

/** Standard right-handed OpenGL / WebGL2 orthographic projection mapping clip cube to [-1, 1]^3. */
export function orthoGL(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

/** Right-handed lookAt view matrix (`+Y` up, camera looks along `-Z`). */
export function lookAtRH(
  eye: readonly [number, number, number],
  target: readonly [number, number, number],
  up: readonly [number, number, number],
  out: Mat4 = new Float32Array(16),
): Mat4 {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-6) {
    zz = 1;
    len = 1;
  }
  zx /= len;
  zy /= len;
  zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= len;
    xy /= len;
    xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

/** Builds a view matrix from camera world position and unit orientation quaternion. */
export function viewFromPose(
  pos: readonly [number, number, number],
  quat: readonly [number, number, number, number],
  out: Mat4 = new Float32Array(16),
): Mat4 {
  // World-to-view is inverse of camera world TRS (scale = 1): R^T and -R^T * pos
  const [qx, qy, qz, qw] = quat;
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  const r00 = 1 - (yy + zz), r01 = xy + wz, r02 = xz - wy;
  const r10 = xy - wz, r11 = 1 - (xx + zz), r12 = yz + wx;
  const r20 = xz + wy, r21 = yz - wx, r22 = 1 - (xx + yy);

  out[0] = r00; out[1] = r10; out[2] = r20; out[3] = 0;
  out[4] = r01; out[5] = r11; out[6] = r21; out[7] = 0;
  out[8] = r02; out[9] = r12; out[10] = r22; out[11] = 0;
  out[12] = -(r00 * pos[0] + r01 * pos[1] + r02 * pos[2]);
  out[13] = -(r10 * pos[0] + r11 * pos[1] + r12 * pos[2]);
  out[14] = -(r20 * pos[0] + r21 * pos[1] + r22 * pos[2]);
  out[15] = 1;
  return out;
}

export function invertMat4(m: Mat4, out: Mat4 = new Float32Array(16)): Mat4 | null {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return null;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

/** Computes the column-major 3×3 inverse-transpose normal matrix from a 4×4 model matrix. */
export function normalMat3FromMat4(m: Mat4, out: Mat3 = new Float32Array(9)): Mat3 {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;

  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-12) {
    out[0] = 1; out[1] = 0; out[2] = 0;
    out[3] = 0; out[4] = 1; out[5] = 0;
    out[6] = 0; out[7] = 0; out[8] = 1;
    return out;
  }
  const inv = 1 / det;
  // Cofactor matrix divided by det IS inverse-transpose!
  out[0] = c00 * inv; out[1] = c01 * inv; out[2] = c02 * inv;
  out[3] = c10 * inv; out[4] = c11 * inv; out[5] = c12 * inv;
  out[6] = c20 * inv; out[7] = c21 * inv; out[8] = c22 * inv;
  return out;
}

export function transformPointMat4(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  const rx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const ry = m[1] * x + m[5] * y + m[9] * z + m[13];
  const rz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const rw = m[3] * x + m[7] * y + m[11] * z + m[15];
  const invW = Math.abs(rw) > 1e-12 ? 1 / rw : 1;
  return [rx * invW, ry * invW, rz * invW];
}

/** Extracts 6 normalized inward-facing Gribb-Hartmann frustum planes from an OpenGL `proj * view` matrix. */
export function extractFrustumPlanesGL(vp: Mat4): Float32Array {
  const planes = new Float32Array(24);
  const r0x = vp[0], r0y = vp[4], r0z = vp[8], r0w = vp[12];
  const r1x = vp[1], r1y = vp[5], r1z = vp[9], r1w = vp[13];
  const r2x = vp[2], r2y = vp[6], r2z = vp[10], r2w = vp[14];
  const r3x = vp[3], r3y = vp[7], r3z = vp[11], r3w = vp[15];

  const raw: [number, number, number, number][] = [
    [r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w], // Left
    [r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w], // Right
    [r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w], // Bottom
    [r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w], // Top
    [r3x + r2x, r3y + r2y, r3z + r2z, r3w + r2w], // Near (z >= -w)
    [r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w], // Far  (z <= +w)
  ];

  for (let i = 0; i < 6; i++) {
    const [a, b, c, d] = raw[i];
    const len = Math.hypot(a, b, c) || 1;
    const o = i * 4;
    planes[o] = a / len;
    planes[o + 1] = b / len;
    planes[o + 2] = c / len;
    planes[o + 3] = d / len;
  }
  return planes;
}

export function sphereInFrustum(
  planes: Float32Array,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): boolean {
  for (let i = 0; i < 24; i += 4) {
    if (planes[i] * cx + planes[i + 1] * cy + planes[i + 2] * cz + planes[i + 3] < -radius) {
      return false;
    }
  }
  return true;
}

/** Möller–Trumbore ray-triangle intersection (returns null on miss or behind origin). */
export function rayIntersectTriangle(
  orig: readonly [number, number, number],
  dir: readonly [number, number, number],
  v0: readonly [number, number, number],
  v1: readonly [number, number, number],
  v2: readonly [number, number, number],
): { t: number; u: number; v: number } | null {
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];

  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;

  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-8) return null;
  const invDet = 1 / det;

  const tx = orig[0] - v0[0], ty = orig[1] - v0[1], tz = orig[2] - v0[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return null;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
  if (v < 0 || u + v > 1) return null;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t < 1e-6) return null;
  return { t, u, v };
}

/** Builds an orthographic directional light view-projection matrix for WebGL2 shadow mapping. */
export function computeDirectionalShadowViewProjGL(
  direction: readonly [number, number, number],
  bounds: { left: number; right: number; bottom: number; top: number; near: number; far: number },
): Mat4 {
  const len = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  const dx = direction[0] / len;
  const dy = direction[1] / len;
  const dz = direction[2] / len;
  const dist = (bounds.far - bounds.near) * 0.5;
  const eye: [number, number, number] = [dx * dist, dy * dist, dz * dist];
  const up: [number, number, number] = Math.abs(dy) > 0.98 ? [0, 0, 1] : [0, 1, 0];
  const view = lookAtRH(eye, [0, 0, 0], up);
  const proj = orthoGL(bounds.left, bounds.right, bounds.bottom, bounds.top, bounds.near, bounds.far);
  return mulMat4(proj, view);
}
