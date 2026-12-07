import { GpuJsError } from '../errors.js';

/**
 * Input attribute arrays for building a {@link Geometry} via {@link Geometry.fromAttributes}.
 *
 * Only `position` is required; omitted `normal`, `uv`, `tangent`, and `index` buffers are
 * automatically synthesized so every geometry satisfies the engine's 48-byte `VertexPbr` layout.
 */
export interface GeometryAttributes {
  /** Tightly packed XYZ vertex positions (`3 * vertexCount` floats). Must be non-empty. */
  position: Float32Array;
  /** Optional unit vertex normals (`3 * vertexCount` floats). Auto-computed via smooth face averaging if omitted. */
  normal?: Float32Array;
  /** Optional primary texture coordinates (`2 * vertexCount` floats). Zero-filled if omitted. */
  uv?: Float32Array;
  /** Optional tangent vectors (`4 * vertexCount` floats: `xyz` tangent + `w` handedness `±1`). Auto-computed if omitted. */
  tangent?: Float32Array;
  /** Optional triangle index list (length must be a non-zero multiple of 3). Promoted to `Uint32Array` on upload. */
  index?: Uint16Array | Uint32Array;
}

let nextGeometryId = 1;

/**
 * Packed 48-byte-per-vertex PBR geometry (`pos[3] + normal[3] + uv[2] + tangent[4]`).
 *
 * Matches the Rust/WGSL `VertexPbr` vertex buffer stride (12 `f32`s = 48 bytes) and uses
 * 32-bit triangle indices (`Uint32Array`) to support meshes beyond 65,535 vertices.
 * GPU buffers are uploaded lazily the first time a renderer encounters this geometry.
 */
export class Geometry {
  /** Unique monotonic client resource ID referenced in binary commands. */
  public readonly id: number;
  /** Interleaved `VertexPbr` floats (`12` floats = `48` bytes per vertex). */
  public readonly vertexData: Float32Array;
  /** Total number of vertices stored in {@link vertexData}. */
  public readonly vertexCount: number;
  /** Triangle index buffer (`3` indices per triangle, 32-bit unsigned). */
  public readonly indices: Uint32Array;
  /** `true` once {@link dispose} has been called; disposed geometries cannot be rendered. */
  public disposed = false;

  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  private constructor(vertexData: Float32Array, vertexCount: number, indices: Uint32Array) {
    this.id = nextGeometryId++;
    this.vertexData = vertexData;
    this.vertexCount = vertexCount;
    this.indices = indices;
  }

  /**
   * Validates attribute buffers, synthesizes missing normals/UVs/tangents, and packs them
   * into the interleaved 48-byte `VertexPbr` layout.
   *
   * @param attrs - Source vertex attributes and optional index buffer.
   * @returns Ready-to-upload {@link Geometry} instance.
   * @throws {GpuJsError} With code `BUFFER_LAYOUT_ERROR` if any attribute length or triangle count is invalid.
   * @throws {GpuJsError} With code `OUT_OF_BOUNDS` if any index references a vertex `>= vertexCount`.
   */
  static fromAttributes(attrs: GeometryAttributes): Geometry {
    const pos = attrs.position;
    if (pos.length === 0 || pos.length % 3 !== 0) {
      throw new GpuJsError(
        'BUFFER_LAYOUT_ERROR',
        `Geometry position buffer length (${pos.length}) must be a non-zero multiple of 3`,
      );
    }
    const vertCount = pos.length / 3;

    if (attrs.normal && attrs.normal.length !== vertCount * 3) {
      throw new GpuJsError('BUFFER_LAYOUT_ERROR', 'Normal length mismatch');
    }
    if (attrs.uv && attrs.uv.length !== vertCount * 2) {
      throw new GpuJsError('BUFFER_LAYOUT_ERROR', 'UV length mismatch');
    }
    if (attrs.tangent && attrs.tangent.length !== vertCount * 4) {
      throw new GpuJsError('BUFFER_LAYOUT_ERROR', 'Tangent length mismatch');
    }

    let indices: Uint32Array;
    if (attrs.index) {
      if (attrs.index.length === 0 || attrs.index.length % 3 !== 0) {
        throw new GpuJsError('BUFFER_LAYOUT_ERROR', 'Index count must be a non-zero multiple of 3');
      }
      indices = new Uint32Array(attrs.index.length);
      for (let i = 0; i < attrs.index.length; i++) {
        const idx = attrs.index[i];
        if (idx >= vertCount) {
          throw new GpuJsError('OUT_OF_BOUNDS', `Index ${idx} out of bounds for ${vertCount} vertices`);
        }
        indices[i] = idx;
      }
    } else {
      if (vertCount % 3 !== 0) {
        throw new GpuJsError('BUFFER_LAYOUT_ERROR', 'Non-indexed vertex count must be a multiple of 3');
      }
      indices = new Uint32Array(vertCount);
      for (let i = 0; i < vertCount; i++) indices[i] = i;
    }

    const normals = attrs.normal ?? computeSmoothNormals(pos, indices, vertCount);
    const uvs = attrs.uv ?? new Float32Array(vertCount * 2);
    const tangents = attrs.tangent ?? computeTangents(pos, normals, uvs, indices, vertCount);

    // Interleave attributes into contiguous 48-byte `VertexPbr` structs matching WGSL vertex locations 0..3.
    const interleaved = new Float32Array(vertCount * 12);
    for (let i = 0; i < vertCount; i++) {
      const o = i * 12;
      interleaved[o] = pos[i * 3];
      interleaved[o + 1] = pos[i * 3 + 1];
      interleaved[o + 2] = pos[i * 3 + 2];
      interleaved[o + 3] = normals[i * 3];
      interleaved[o + 4] = normals[i * 3 + 1];
      interleaved[o + 5] = normals[i * 3 + 2];
      interleaved[o + 6] = uvs[i * 2];
      interleaved[o + 7] = uvs[i * 2 + 1];
      interleaved[o + 8] = tangents[i * 4];
      interleaved[o + 9] = tangents[i * 4 + 1];
      interleaved[o + 10] = tangents[i * 4 + 2];
      interleaved[o + 11] = tangents[i * 4 + 3];
    }
    return new Geometry(interleaved, vertCount, indices);
  }

  /**
   * Marks this geometry as disposed and enqueues a `DESTROY_GEOMETRY` command on the
   * owning renderer to immediately free its GPU vertex and index buffers. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}

/** Procedural axis-aligned box geometry builder (24 hard-edged vertices, 12 triangles). */
export const BoxGeometry = {
  /**
   * Creates a centered box with per-face flat normals and UVs.
   *
   * @param width - Extent along X (default `1`).
   * @param height - Extent along Y (default `1`).
   * @param depth - Extent along Z (default `1`).
   * @returns Constructed box {@link Geometry}.
   */
  create(width = 1, height = 1, depth = 1): Geometry {
    const hx = width * 0.5;
    const hy = height * 0.5;
    const hz = depth * 0.5;
    const faces: Array<[number[][], number[]]> = [
      [[[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], [0, 0, 1]],
      [[[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], [0, 0, -1]],
      [[[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], [1, 0, 0]],
      [[[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], [-1, 0, 0]],
      [[[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], [0, 1, 0]],
      [[[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], [0, -1, 0]],
    ];
    const fuv = [[0, 1], [1, 1], [1, 0], [0, 0]];
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    faces.forEach(([corners, n], f) => {
      const base = f * 4;
      for (let i = 0; i < 4; i++) {
        pos.push(corners[i][0], corners[i][1], corners[i][2]);
        norm.push(n[0], n[1], n[2]);
        uv.push(fuv[i][0], fuv[i][1]);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    });
    return Geometry.fromAttributes({
      position: new Float32Array(pos),
      normal: new Float32Array(norm),
      uv: new Float32Array(uv),
      index: new Uint32Array(idx),
    });
  },
};

/** Procedural UV sphere geometry builder with analytic outward unit normals. */
export const SphereGeometry = {
  /**
   * Creates a centered UV sphere.
   *
   * @param radius - Sphere radius (default `0.5`).
   * @param widthSegments - Horizontal longitude divisions, clamped to `>= 3` (default `24`).
   * @param heightSegments - Vertical latitude divisions, clamped to `>= 2` (default `16`).
   * @returns Constructed sphere {@link Geometry}.
   */
  create(radius = 0.5, widthSegments = 24, heightSegments = 16): Geometry {
    const wSeg = Math.max(3, Math.floor(widthSegments));
    const hSeg = Math.max(2, Math.floor(heightSegments));
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    for (let iy = 0; iy <= hSeg; iy++) {
      const v = iy / hSeg;
      const theta = v * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      for (let ix = 0; ix <= wSeg; ix++) {
        const u = ix / wSeg;
        const phi = u * Math.PI * 2;
        const nx = -Math.cos(phi) * sinT;
        const ny = cosT;
        const nz = Math.sin(phi) * sinT;
        pos.push(nx * radius, ny * radius, nz * radius);
        norm.push(nx, ny, nz);
        uv.push(u, v);
      }
    }
    const stride = wSeg + 1;
    for (let iy = 0; iy < hSeg; iy++) {
      for (let ix = 0; ix < wSeg; ix++) {
        const a = iy * stride + ix;
        const b = a + 1;
        const c = (iy + 1) * stride + ix;
        const d = c + 1;
        // Skip degenerate zero-area pole triangles on the top and bottom rings.
        if (iy !== 0) idx.push(a, c, b);
        if (iy !== hSeg - 1) idx.push(b, c, d);
      }
    }
    return Geometry.fromAttributes({
      position: new Float32Array(pos),
      normal: new Float32Array(norm),
      uv: new Float32Array(uv),
      index: new Uint32Array(idx),
    });
  },
};

/** Procedural subdivided XY plane geometry facing `+Z`. */
export const PlaneGeometry = {
  /**
   * Creates a centered plane on the `z = 0` plane with `+Z` normals.
   *
   * @param width - Extent along X (default `1`).
   * @param height - Extent along Y (default `1`).
   * @param widthSegments - Subdivisions along X, clamped to `>= 1` (default `1`).
   * @param heightSegments - Subdivisions along Y, clamped to `>= 1` (default `1`).
   * @returns Constructed plane {@link Geometry}.
   */
  create(width = 1, height = 1, widthSegments = 1, heightSegments = 1): Geometry {
    const wSeg = Math.max(1, Math.floor(widthSegments));
    const hSeg = Math.max(1, Math.floor(heightSegments));
    const hx = width * 0.5;
    const hy = height * 0.5;
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let iy = 0; iy <= hSeg; iy++) {
      const v = iy / hSeg;
      const y = hy - v * height;
      for (let ix = 0; ix <= wSeg; ix++) {
        const u = ix / wSeg;
        pos.push(-hx + u * width, y, 0);
        norm.push(0, 0, 1);
        uv.push(u, v);
      }
    }
    const stride = wSeg + 1;
    for (let iy = 0; iy < hSeg; iy++) {
      for (let ix = 0; ix < wSeg; ix++) {
        const a = iy * stride + ix;
        const b = a + 1;
        const c = (iy + 1) * stride + ix;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    return Geometry.fromAttributes({
      position: new Float32Array(pos),
      normal: new Float32Array(norm),
      uv: new Float32Array(uv),
      index: new Uint32Array(idx),
    });
  },
};

/** Procedural Y-aligned cylinder / frustum / cone geometry builder with optional end caps. */
export const CylinderGeometry = {
  /**
   * Creates a centered cylinder (or tapered cone/frustum when `radiusTop !== radiusBottom`).
   *
   * @param radiusTop - Radius at `+height / 2` (default `0.5`).
   * @param radiusBottom - Radius at `-height / 2` (default `0.5`).
   * @param height - Total height along Y (default `1`).
   * @param radialSegments - Circumferential divisions, clamped to `>= 3` (default `24`).
   * @param openEnded - When `true`, omits top and bottom caps (default `false`).
   * @returns Constructed cylinder {@link Geometry}.
   */
  create(
    radiusTop = 0.5,
    radiusBottom = 0.5,
    height = 1,
    radialSegments = 24,
    openEnded = false,
  ): Geometry {
    const seg = Math.max(3, Math.floor(radialSegments));
    const halfH = height * 0.5;
    const slope = (radiusBottom - radiusTop) / Math.max(height, 1e-5);
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    for (let ring = 0; ring <= 1; ring++) {
      const y = halfH - ring * height;
      const r = radiusTop + ring * (radiusBottom - radiusTop);
      for (let ix = 0; ix <= seg; ix++) {
        const u = ix / seg;
        const theta = u * Math.PI * 2;
        const s = Math.sin(theta);
        const c = Math.cos(theta);
        pos.push(r * s, y, r * c);
        const len = Math.hypot(s, slope, c) || 1;
        norm.push(s / len, slope / len, c / len);
        uv.push(u, ring);
      }
    }
    const stride = seg + 1;
    for (let ix = 0; ix < seg; ix++) {
      idx.push(ix, stride + ix, ix + 1, ix + 1, stride + ix, stride + ix + 1);
    }

    if (!openEnded && radiusTop > 1e-6) {
      const center = pos.length / 3;
      pos.push(0, halfH, 0);
      norm.push(0, 1, 0);
      uv.push(0.5, 0.5);
      const start = pos.length / 3;
      for (let ix = 0; ix <= seg; ix++) {
        const t = (ix / seg) * Math.PI * 2;
        pos.push(radiusTop * Math.sin(t), halfH, radiusTop * Math.cos(t));
        norm.push(0, 1, 0);
        uv.push(Math.sin(t) * 0.5 + 0.5, Math.cos(t) * 0.5 + 0.5);
      }
      for (let ix = 0; ix < seg; ix++) idx.push(center, start + ix, start + ix + 1);
    }
    if (!openEnded && radiusBottom > 1e-6) {
      const center = pos.length / 3;
      pos.push(0, -halfH, 0);
      norm.push(0, -1, 0);
      uv.push(0.5, 0.5);
      const start = pos.length / 3;
      for (let ix = 0; ix <= seg; ix++) {
        const t = (ix / seg) * Math.PI * 2;
        pos.push(radiusBottom * Math.sin(t), -halfH, radiusBottom * Math.cos(t));
        norm.push(0, -1, 0);
        uv.push(Math.sin(t) * 0.5 + 0.5, -Math.cos(t) * 0.5 + 0.5);
      }
      for (let ix = 0; ix < seg; ix++) idx.push(center, start + ix + 1, start + ix);
    }

    return Geometry.fromAttributes({
      position: new Float32Array(pos),
      normal: new Float32Array(norm),
      uv: new Float32Array(uv),
      index: new Uint32Array(idx),
    });
  },
};

/** Procedural torus geometry builder lying in the XY plane. */
export const TorusGeometry = {
  /**
   * Creates a centered torus with smooth analytic normals.
   *
   * @param radius - Major radius from the origin to the tube center (default `0.6`).
   * @param tube - Minor tube cross-section radius (default `0.2`).
   * @param radialSegments - Tube cross-section divisions, clamped to `>= 3` (default `16`).
   * @param tubularSegments - Major ring divisions, clamped to `>= 3` (default `32`).
   * @returns Constructed torus {@link Geometry}.
   */
  create(radius = 0.6, tube = 0.2, radialSegments = 16, tubularSegments = 32): Geometry {
    const rSeg = Math.max(3, Math.floor(radialSegments));
    const tSeg = Math.max(3, Math.floor(tubularSegments));
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    for (let j = 0; j <= rSeg; j++) {
      const vf = j / rSeg;
      const v = vf * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      for (let i = 0; i <= tSeg; i++) {
        const uf = i / tSeg;
        const u = uf * Math.PI * 2;
        const cu = Math.cos(u);
        const su = Math.sin(u);
        const px = (radius + tube * cv) * cu;
        const py = (radius + tube * cv) * su;
        const pz = tube * sv;
        const nx = px - radius * cu;
        const ny = py - radius * su;
        const nz = pz;
        const len = Math.hypot(nx, ny, nz) || 1;
        pos.push(px, py, pz);
        norm.push(nx / len, ny / len, nz / len);
        uv.push(uf, vf);
      }
    }
    const stride = tSeg + 1;
    for (let j = 0; j < rSeg; j++) {
      for (let i = 0; i < tSeg; i++) {
        const a = j * stride + i;
        const b = (j + 1) * stride + i;
        const c = (j + 1) * stride + i + 1;
        const d = j * stride + i + 1;
        idx.push(a, b, d, b, c, d);
      }
    }
    return Geometry.fromAttributes({
      position: new Float32Array(pos),
      normal: new Float32Array(norm),
      uv: new Float32Array(uv),
      index: new Uint32Array(idx),
    });
  },
};

/** Procedural clip-space full-screen quad (`[-1, 1]²`) for post-processing and screen-space passes. */
export const FullScreenQuadGeometry = {
  /**
   * Creates a 2-triangle quad spanning NDC `[-1, 1]` on X and Y with top-left `(0, 0)` UVs.
   *
   * @returns Full-screen quad {@link Geometry}.
   */
  create(): Geometry {
    return Geometry.fromAttributes({
      position: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
      normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uv: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
      index: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
  },
};

/**
 * Computes area-weighted smooth per-vertex normals by accumulating unnormalized
 * triangle cross products (`e1 x e2`) onto each incident vertex and normalizing.
 */
function computeSmoothNormals(pos: Float32Array, indices: Uint32Array, vertCount: number): Float32Array {
  const out = new Float32Array(vertCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const e1x = pos[i1] - pos[i0];
    const e1y = pos[i1 + 1] - pos[i0 + 1];
    const e1z = pos[i1 + 2] - pos[i0 + 2];
    const e2x = pos[i2] - pos[i0];
    const e2y = pos[i2 + 1] - pos[i0 + 1];
    const e2z = pos[i2 + 2] - pos[i0 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    out[i0] += nx; out[i0 + 1] += ny; out[i0 + 2] += nz;
    out[i1] += nx; out[i1 + 1] += ny; out[i1 + 2] += nz;
    out[i2] += nx; out[i2 + 1] += ny; out[i2 + 2] += nz;
  }
  for (let i = 0; i < vertCount; i++) {
    const o = i * 3;
    const len = Math.hypot(out[o], out[o + 1], out[o + 2]);
    if (len > 1e-8) {
      out[o] /= len; out[o + 1] /= len; out[o + 2] /= len;
    } else {
      out[o] = 0; out[o + 1] = 1; out[o + 2] = 0;
    }
  }
  return out;
}

/**
 * Computes per-vertex tangent vectors (`xyzw`) from triangle position and UV derivatives
 * (Lengyel method), Gram-Schmidt orthogonalizes each tangent against the vertex normal,
 * and stores the bitangent handedness sign (`-1` or `+1`) in `w`.
 *
 * Vertices with degenerate or missing UVs fall back to an arbitrary tangent perpendicular
 * to the vertex normal so normal mapping never produces NaNs.
 */
function computeTangents(
  pos: Float32Array,
  norm: Float32Array,
  uv: Float32Array,
  indices: Uint32Array,
  vertCount: number,
): Float32Array {
  const tan1 = new Float32Array(vertCount * 3);
  const tan2 = new Float32Array(vertCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    const e1x = pos[b * 3] - pos[a * 3];
    const e1y = pos[b * 3 + 1] - pos[a * 3 + 1];
    const e1z = pos[b * 3 + 2] - pos[a * 3 + 2];
    const e2x = pos[c * 3] - pos[a * 3];
    const e2y = pos[c * 3 + 1] - pos[a * 3 + 1];
    const e2z = pos[c * 3 + 2] - pos[a * 3 + 2];
    const du1 = uv[b * 2] - uv[a * 2];
    const dv1 = uv[b * 2 + 1] - uv[a * 2 + 1];
    const du2 = uv[c * 2] - uv[a * 2];
    const dv2 = uv[c * 2 + 1] - uv[a * 2 + 1];
    const det = du1 * dv2 - dv1 * du2;
    if (Math.abs(det) > 1e-8) {
      const inv = 1 / det;
      const sx = (e1x * dv2 - e2x * dv1) * inv;
      const sy = (e1y * dv2 - e2y * dv1) * inv;
      const sz = (e1z * dv2 - e2z * dv1) * inv;
      const tx = (e2x * du1 - e1x * du2) * inv;
      const ty = (e2y * du1 - e1y * du2) * inv;
      const tz = (e2z * du1 - e1z * du2) * inv;
      for (const k of [a, b, c]) {
        tan1[k * 3] += sx; tan1[k * 3 + 1] += sy; tan1[k * 3 + 2] += sz;
        tan2[k * 3] += tx; tan2[k * 3 + 1] += ty; tan2[k * 3 + 2] += tz;
      }
    }
  }
  const out = new Float32Array(vertCount * 4);
  for (let i = 0; i < vertCount; i++) {
    const nx = norm[i * 3], ny = norm[i * 3 + 1], nz = norm[i * 3 + 2];
    const tx = tan1[i * 3], ty = tan1[i * 3 + 1], tz = tan1[i * 3 + 2];
    // Gram-Schmidt orthogonalize T against N: T' = normalize(T - N * dot(N, T))
    const dot = nx * tx + ny * ty + nz * tz;
    let ox = tx - nx * dot;
    let oy = ty - ny * dot;
    let oz = tz - nz * dot;
    const len = Math.hypot(ox, oy, oz);
    if (len > 1e-8) {
      ox /= len; oy /= len; oz /= len;
      const cx = ny * oz - nz * oy;
      const cy = nz * ox - nx * oz;
      const cz = nx * oy - ny * ox;
      const w = cx * tan2[i * 3] + cy * tan2[i * 3 + 1] + cz * tan2[i * 3 + 2] < 0 ? -1 : 1;
      out[i * 4] = ox; out[i * 4 + 1] = oy; out[i * 4 + 2] = oz; out[i * 4 + 3] = w;
    } else {
      // Fallback tangent orthogonal to N when UVs are absent or degenerate.
      const rx = Math.abs(ny) < 0.999 ? 0 : 1;
      const ry = Math.abs(ny) < 0.999 ? 1 : 0;
      const rz = 0;
      let cx = ry * nz - rz * ny;
      let cy = rz * nx - rx * nz;
      let cz = rx * ny - ry * nx;
      const clen = Math.hypot(cx, cy, cz) || 1;
      out[i * 4] = cx / clen; out[i * 4 + 1] = cy / clen; out[i * 4 + 2] = cz / clen; out[i * 4 + 3] = 1;
    }
  }
  return out;
}
