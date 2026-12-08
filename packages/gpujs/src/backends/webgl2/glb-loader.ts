import { GpuJsError } from '../../errors.js';

export interface ParsedGlbPrimitive {
  readonly vertexData: Float32Array; // 12 floats/vertex interleaved VertexPbr
  readonly vertexCount: number;
  readonly indices: Uint32Array;
  readonly materialIndex: number | null;
}

export interface ParsedGlbMesh {
  readonly name: string | null;
  readonly primitives: ParsedGlbPrimitive[];
}

export interface ParsedGlbMaterial {
  readonly baseColor: [number, number, number, number];
  readonly metallic: number;
  readonly roughness: number;
  readonly normalScale: number;
  readonly occlusionStrength: number;
  readonly emissive: [number, number, number];
  readonly alphaCutoff: number;
  readonly alphaMode: number; // 0=opaque, 1=mask, 2=blend
  readonly cullMode: number; // 0=back, 2=none (doubleSided)
  readonly baseColorImageIndex: number | null;
  readonly normalImageIndex: number | null;
  readonly metallicRoughnessImageIndex: number | null;
  readonly occlusionImageIndex: number | null;
  readonly emissiveImageIndex: number | null;
}

export interface ParsedGlbNode {
  readonly name: string | null;
  readonly children: number[];
  readonly meshIndex: number | null;
  readonly translation: [number, number, number];
  readonly rotation: [number, number, number, number];
  readonly scale: [number, number, number];
}

export interface ParsedGlbImage {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

export interface ParsedGlbAsset {
  readonly rootNodeIndices: number[];
  readonly nodes: ParsedGlbNode[];
  readonly meshes: ParsedGlbMesh[];
  readonly materials: ParsedGlbMaterial[];
  readonly images: ParsedGlbImage[];
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfBufferView {
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

const COMPONENT_COUNTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
};

function readAccessorAsF32(
  accessor: GltfAccessor,
  views: GltfBufferView[],
  bin: Uint8Array,
): Float32Array {
  const numComp = COMPONENT_COUNTS[accessor.type] ?? 1;
  const out = new Float32Array(accessor.count * numComp);
  if (accessor.bufferView === undefined) return out;
  const bv = views[accessor.bufferView];
  if (!bv) return out;
  const baseOff = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const compSize =
    accessor.componentType === 5126 ? 4 : accessor.componentType === 5123 || accessor.componentType === 5122 ? 2 : 1;
  const stride = bv.byteStride ?? numComp * compSize;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  for (let i = 0; i < accessor.count; i++) {
    const rowOff = baseOff + i * stride;
    for (let c = 0; c < numComp; c++) {
      const off = rowOff + c * compSize;
      let val = 0;
      if (accessor.componentType === 5126) val = dv.getFloat32(off, true);
      else if (accessor.componentType === 5123) val = dv.getUint16(off, true) / 65535;
      else if (accessor.componentType === 5121) val = dv.getUint8(off) / 255;
      else if (accessor.componentType === 5122) val = Math.max(-1, dv.getInt16(off, true) / 32767);
      else if (accessor.componentType === 5120) val = Math.max(-1, dv.getInt8(off) / 127);
      out[i * numComp + c] = val;
    }
  }
  return out;
}

function readIndicesAsU32(
  accessor: GltfAccessor,
  views: GltfBufferView[],
  bin: Uint8Array,
): Uint32Array {
  const out = new Uint32Array(accessor.count);
  if (accessor.bufferView === undefined) return out;
  const bv = views[accessor.bufferView];
  if (!bv) return out;
  const baseOff = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < accessor.count; i++) {
    if (accessor.componentType === 5125) out[i] = dv.getUint32(baseOff + i * 4, true);
    else if (accessor.componentType === 5123) out[i] = dv.getUint16(baseOff + i * 2, true);
    else if (accessor.componentType === 5121) out[i] = dv.getUint8(baseOff + i);
  }
  return out;
}

function decomposeMat4(m: number[]): {
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
} {
  const tx = m[12], ty = m[13], tz = m[14];
  let sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (det < 0) sx = -sx;

  const r00 = sx ? m[0] / sx : 1, r01 = sy ? m[4] / sy : 0, r02 = sz ? m[8] / sz : 0;
  const r10 = sx ? m[1] / sx : 0, r11 = sy ? m[5] / sy : 1, r12 = sz ? m[9] / sz : 0;
  const r20 = sx ? m[2] / sx : 0, r21 = sy ? m[6] / sy : 0, r22 = sz ? m[10] / sz : 1;

  const trace = r00 + r11 + r22;
  let qx = 0, qy = 0, qz = 0, qw = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    qw = 0.25 / s; qx = (r21 - r12) * s; qy = (r02 - r20) * s; qz = (r10 - r01) * s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    qw = (r21 - r12) / s; qx = 0.25 * s; qy = (r01 + r10) / s; qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    qw = (r02 - r20) / s; qx = (r01 + r10) / s; qy = 0.25 * s; qz = (r12 + r21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    qw = (r10 - r01) / s; qx = (r02 + r20) / s; qy = (r12 + r21) / s; qz = 0.25 * s;
  }
  return { translation: [tx, ty, tz], rotation: [qx, qy, qz, qw], scale: [sx || 1, sy || 1, sz || 1] };
}

/**
 * Zero-dependency binary glTF 2.0 (`.glb`) parser extracting interleaved `VertexPbr` geometry,
 * Metallic-Roughness PBR materials, embedded image byte slices, and node hierarchy.
 */
export function parseGlbContainer(bytes: Uint8Array): ParsedGlbAsset {
  if (bytes.byteLength < 20) {
    throw new GpuJsError('ASSET_DECODE_ERROR', 'GLB buffer too small');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== 0x46546c67 || version !== 2) {
    throw new GpuJsError('ASSET_DECODE_ERROR', 'Invalid GLB magic or unsupported glTF version');
  }

  let off = 12;
  let jsonChunk: Uint8Array | null = null;
  let binChunk: Uint8Array = new Uint8Array(0);
  while (off + 8 <= bytes.byteLength) {
    const chunkLen = dv.getUint32(off, true);
    const chunkType = dv.getUint32(off + 4, true);
    off += 8;
    if (off + chunkLen > bytes.byteLength) {
      throw new GpuJsError('ASSET_DECODE_ERROR', 'Truncated GLB chunk');
    }
    if (chunkType === 0x4e4f534a) {
      jsonChunk = bytes.subarray(off, off + chunkLen);
    } else if (chunkType === 0x004e4942) {
      binChunk = bytes.subarray(off, off + chunkLen);
    }
    off += chunkLen;
  }
  if (!jsonChunk) {
    throw new GpuJsError('ASSET_DECODE_ERROR', 'GLB missing JSON chunk');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let doc: any;
  try {
    doc = JSON.parse(new TextDecoder().decode(jsonChunk));
  } catch (err) {
    throw new GpuJsError('ASSET_DECODE_ERROR', `Failed to parse GLB JSON: ${String(err)}`);
  }

  const views: GltfBufferView[] = doc.bufferViews ?? [];
  const accessors: GltfAccessor[] = doc.accessors ?? [];
  const textures: Array<{ source?: number }> = doc.textures ?? [];
  const texToImage = (texInfo?: { index?: number }): number | null => {
    if (!texInfo || texInfo.index === undefined) return null;
    const src = textures[texInfo.index]?.source;
    return typeof src === 'number' ? src : null;
  };

  const images: ParsedGlbImage[] = (doc.images ?? []).map(
    (img: { bufferView?: number; mimeType?: string }) => {
      if (img.bufferView !== undefined && views[img.bufferView]) {
        const bv = views[img.bufferView];
        const start = bv.byteOffset ?? 0;
        return {
          bytes: binChunk.subarray(start, start + bv.byteLength),
          mimeType: img.mimeType ?? 'image/png',
        };
      }
      return { bytes: new Uint8Array(0), mimeType: img.mimeType ?? 'image/png' };
    },
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const materials: ParsedGlbMaterial[] = (doc.materials ?? []).map((m: any) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const bc = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const em = m.emissiveFactor ?? [0, 0, 0];
    const am = m.alphaMode === 'MASK' ? 1 : m.alphaMode === 'BLEND' ? 2 : 0;
    return {
      baseColor: [bc[0] ?? 1, bc[1] ?? 1, bc[2] ?? 1, bc[3] ?? 1],
      metallic: pbr.metallicFactor ?? 1.0,
      roughness: pbr.roughnessFactor ?? 1.0,
      normalScale: m.normalTexture?.scale ?? 1.0,
      occlusionStrength: m.occlusionTexture?.strength ?? 1.0,
      emissive: [em[0] ?? 0, em[1] ?? 0, em[2] ?? 0],
      alphaCutoff: m.alphaCutoff ?? 0.5,
      alphaMode: am,
      cullMode: m.doubleSided ? 2 : 0,
      baseColorImageIndex: texToImage(pbr.baseColorTexture),
      normalImageIndex: texToImage(m.normalTexture),
      metallicRoughnessImageIndex: texToImage(pbr.metallicRoughnessTexture),
      occlusionImageIndex: texToImage(m.occlusionTexture),
      emissiveImageIndex: texToImage(m.emissiveTexture),
    };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const meshes: ParsedGlbMesh[] = (doc.meshes ?? []).map((mesh: any) => {
    const primitives: ParsedGlbPrimitive[] = [];
    for (const prim of mesh.primitives ?? []) {
      const posAccIdx = prim.attributes?.POSITION;
      if (posAccIdx === undefined || !accessors[posAccIdx]) continue;
      const pos = readAccessorAsF32(accessors[posAccIdx], views, binChunk);
      const vertexCount = Math.floor(pos.length / 3);
      const norm =
        prim.attributes.NORMAL !== undefined && accessors[prim.attributes.NORMAL]
          ? readAccessorAsF32(accessors[prim.attributes.NORMAL], views, binChunk)
          : null;
      const uv =
        prim.attributes.TEXCOORD_0 !== undefined && accessors[prim.attributes.TEXCOORD_0]
          ? readAccessorAsF32(accessors[prim.attributes.TEXCOORD_0], views, binChunk)
          : null;
      const tan =
        prim.attributes.TANGENT !== undefined && accessors[prim.attributes.TANGENT]
          ? readAccessorAsF32(accessors[prim.attributes.TANGENT], views, binChunk)
          : null;

      let indices: Uint32Array;
      if (prim.indices !== undefined && accessors[prim.indices]) {
        indices = readIndicesAsU32(accessors[prim.indices], views, binChunk);
      } else {
        indices = new Uint32Array(vertexCount);
        for (let i = 0; i < vertexCount; i++) indices[i] = i;
      }

      const vertexData = new Float32Array(vertexCount * 12);
      for (let i = 0; i < vertexCount; i++) {
        const o = i * 12;
        vertexData[o] = pos[i * 3];
        vertexData[o + 1] = pos[i * 3 + 1];
        vertexData[o + 2] = pos[i * 3 + 2];
        if (norm) {
          vertexData[o + 3] = norm[i * 3];
          vertexData[o + 4] = norm[i * 3 + 1];
          vertexData[o + 5] = norm[i * 3 + 2];
        } else {
          vertexData[o + 4] = 1;
        }
        if (uv) {
          vertexData[o + 6] = uv[i * 2];
          vertexData[o + 7] = uv[i * 2 + 1];
        }
        if (tan) {
          vertexData[o + 8] = tan[i * 4];
          vertexData[o + 9] = tan[i * 4 + 1];
          vertexData[o + 10] = tan[i * 4 + 2];
          vertexData[o + 11] = tan[i * 4 + 3] || 1;
        } else {
          vertexData[o + 8] = 1;
          vertexData[o + 11] = 1;
        }
      }

      // Compute flat face normals if missing
      if (!norm && indices.length >= 3) {
        const acc = new Float32Array(vertexCount * 3);
        for (let t = 0; t + 2 < indices.length; t += 3) {
          const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
          const p0 = i0 * 12, p1 = i1 * 12, p2 = i2 * 12;
          const e1x = vertexData[p1] - vertexData[p0], e1y = vertexData[p1 + 1] - vertexData[p0 + 1], e1z = vertexData[p1 + 2] - vertexData[p0 + 2];
          const e2x = vertexData[p2] - vertexData[p0], e2y = vertexData[p2 + 1] - vertexData[p0 + 1], e2z = vertexData[p2 + 2] - vertexData[p0 + 2];
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          for (const vi of [i0, i1, i2]) {
            acc[vi * 3] += nx; acc[vi * 3 + 1] += ny; acc[vi * 3 + 2] += nz;
          }
        }
        for (let i = 0; i < vertexCount; i++) {
          const nx = acc[i * 3], ny = acc[i * 3 + 1], nz = acc[i * 3 + 2];
          const len = Math.hypot(nx, ny, nz) || 1;
          vertexData[i * 12 + 3] = nx / len;
          vertexData[i * 12 + 4] = ny / len;
          vertexData[i * 12 + 5] = nz / len;
        }
      }

      primitives.push({
        vertexData,
        vertexCount,
        indices,
        materialIndex: typeof prim.material === 'number' ? prim.material : null,
      });
    }
    return { name: mesh.name ?? null, primitives };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nodes: ParsedGlbNode[] = (doc.nodes ?? []).map((n: any) => {
    if (Array.isArray(n.matrix) && n.matrix.length === 16) {
      const dec = decomposeMat4(n.matrix);
      return {
        name: n.name ?? null,
        children: Array.isArray(n.children) ? n.children : [],
        meshIndex: typeof n.mesh === 'number' ? n.mesh : null,
        ...dec,
      };
    }
    const t = n.translation ?? [0, 0, 0];
    const r = n.rotation ?? [0, 0, 0, 1];
    const s = n.scale ?? [1, 1, 1];
    return {
      name: n.name ?? null,
      children: Array.isArray(n.children) ? n.children : [],
      meshIndex: typeof n.mesh === 'number' ? n.mesh : null,
      translation: [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0],
      rotation: [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1],
      scale: [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1],
    };
  });

  const sceneIdx = typeof doc.scene === 'number' ? doc.scene : 0;
  const rootNodeIndices: number[] = doc.scenes?.[sceneIdx]?.nodes ?? (nodes.length > 0 ? [0] : []);
  return { rootNodeIndices, nodes, meshes, materials, images };
}
