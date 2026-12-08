import type { JsRaycastHit } from '../../wasm-loader.js';
import type { WebGl2GeometryRecord, WebGl2SceneState } from './command-decoder.js';
import { invertMat4, normalMat3FromMat4, rayIntersectTriangle } from './math.js';

interface BvhNode {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  leftFirst: number; // left child index if count === 0, else first triangle index in `triOrder`
  count: number;
}

export interface GeometryBvh {
  readonly nodes: BvhNode[];
  readonly triOrder: Uint32Array;
}

/** Builds a lightweight flat binary BVH over a geometry's indexed triangle list. */
export function buildGeometryBvh(geo: WebGl2GeometryRecord): GeometryBvh {
  if (geo.bvhCache) return geo.bvhCache as GeometryBvh;

  const triCount = Math.floor(geo.indices.length / 3);
  const triOrder = new Uint32Array(triCount);
  const centroids = new Float32Array(triCount * 3);
  const triMin = new Float32Array(triCount * 3);
  const triMax = new Float32Array(triCount * 3);
  const v = geo.vertexData;
  const idx = geo.indices;

  for (let t = 0; t < triCount; t++) {
    triOrder[t] = t;
    const i0 = idx[t * 3] * 12;
    const i1 = idx[t * 3 + 1] * 12;
    const i2 = idx[t * 3 + 2] * 12;
    const x0 = v[i0], y0 = v[i0 + 1], z0 = v[i0 + 2];
    const x1 = v[i1], y1 = v[i1 + 1], z1 = v[i1 + 2];
    const x2 = v[i2], y2 = v[i2 + 1], z2 = v[i2 + 2];
    const o = t * 3;
    triMin[o] = Math.min(x0, x1, x2);
    triMin[o + 1] = Math.min(y0, y1, y2);
    triMin[o + 2] = Math.min(z0, z1, z2);
    triMax[o] = Math.max(x0, x1, x2);
    triMax[o + 1] = Math.max(y0, y1, y2);
    triMax[o + 2] = Math.max(z0, z1, z2);
    centroids[o] = (x0 + x1 + x2) / 3;
    centroids[o + 1] = (y0 + y1 + y2) / 3;
    centroids[o + 2] = (z0 + z1 + z2) / 3;
  }

  const nodes: BvhNode[] = [];
  if (triCount === 0) {
    const empty: GeometryBvh = { nodes, triOrder };
    geo.bvhCache = empty;
    return empty;
  }

  const updateBounds = (node: BvhNode) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < node.count; i++) {
      const o = triOrder[node.leftFirst + i] * 3;
      if (triMin[o] < minX) minX = triMin[o];
      if (triMin[o + 1] < minY) minY = triMin[o + 1];
      if (triMin[o + 2] < minZ) minZ = triMin[o + 2];
      if (triMax[o] > maxX) maxX = triMax[o];
      if (triMax[o + 1] > maxY) maxY = triMax[o + 1];
      if (triMax[o + 2] > maxZ) maxZ = triMax[o + 2];
    }
    node.minX = minX; node.minY = minY; node.minZ = minZ;
    node.maxX = maxX; node.maxY = maxY; node.maxZ = maxZ;
  };

  const root: BvhNode = {
    minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
    leftFirst: 0, count: triCount,
  };
  updateBounds(root);
  nodes.push(root);

  const subdivide = (nodeIdx: number) => {
    const node = nodes[nodeIdx];
    if (node.count <= 4) return;
    const ex = node.maxX - node.minX;
    const ey = node.maxY - node.minY;
    const ez = node.maxZ - node.minZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const splitPos =
      axis === 0
        ? (node.minX + node.maxX) * 0.5
        : axis === 1
          ? (node.minY + node.maxY) * 0.5
          : (node.minZ + node.maxZ) * 0.5;

    let i = node.leftFirst;
    let j = i + node.count - 1;
    while (i <= j) {
      if (centroids[triOrder[i] * 3 + axis] < splitPos) {
        i++;
      } else {
        const tmp = triOrder[i];
        triOrder[i] = triOrder[j];
        triOrder[j] = tmp;
        j--;
      }
    }
    const leftCount = i - node.leftFirst;
    if (leftCount === 0 || leftCount === node.count) return;

    const leftIdx = nodes.length;
    const leftNode: BvhNode = {
      minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
      leftFirst: node.leftFirst, count: leftCount,
    };
    const rightNode: BvhNode = {
      minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
      leftFirst: i, count: node.count - leftCount,
    };
    updateBounds(leftNode);
    updateBounds(rightNode);
    nodes.push(leftNode, rightNode);

    node.leftFirst = leftIdx;
    node.count = 0;
    subdivide(leftIdx);
    subdivide(leftIdx + 1);
  };

  subdivide(0);
  const bvh: GeometryBvh = { nodes, triOrder };
  geo.bvhCache = bvh;
  return bvh;
}

function rayHitAabb(
  ox: number, oy: number, oz: number,
  invX: number, invY: number, invZ: number,
  node: BvhNode,
  maxT: number,
): number {
  const tx1 = (node.minX - ox) * invX;
  const tx2 = (node.maxX - ox) * invX;
  let tmin = Math.min(tx1, tx2);
  let tmax = Math.max(tx1, tx2);

  const ty1 = (node.minY - oy) * invY;
  const ty2 = (node.maxY - oy) * invY;
  tmin = Math.max(tmin, Math.min(ty1, ty2));
  tmax = Math.min(tmax, Math.max(ty1, ty2));

  const tz1 = (node.minZ - oz) * invZ;
  const tz2 = (node.maxZ - oz) * invZ;
  tmin = Math.max(tmin, Math.min(tz1, tz2));
  tmax = Math.min(tmax, Math.max(tz1, tz2));

  if (tmax >= Math.max(0, tmin) && tmin <= maxT) {
    return tmin;
  }
  return Infinity;
}

/** Synchronous CPU BVH raycast across all visible mesh nodes matching `layers` and `maxDistance`. */
export function raycastWebGl2Scene(
  state: WebGl2SceneState,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  layers: number,
  maxDistance: number,
  includeHidden: boolean,
): JsRaycastHit[] {
  state.updateWorldTransforms();
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen < 1e-8) return [];
  const ndx = dx / dLen, ndy = dy / dLen, ndz = dz / dLen;
  const hits: JsRaycastHit[] = [];
  const invMat = new Float32Array(16);
  const nMat = new Float32Array(9);
  const stack: number[] = [];

  for (const node of state.nodes.values()) {
    if (node.geometryId === null || node.materialId === null) continue;
    if (!includeHidden && !node.worldVisible) continue;
    if (((node.layers & layers) >>> 0) === 0) continue;

    const geo = state.geometries.get(node.geometryId);
    if (!geo || geo.indices.length < 3) continue;
    const inv = invertMat4(node.worldMatrix, invMat);
    if (!inv) continue;

    // Transform world ray into local object space
    const lox = inv[0] * ox + inv[4] * oy + inv[8] * oz + inv[12];
    const loy = inv[1] * ox + inv[5] * oy + inv[9] * oz + inv[13];
    const loz = inv[2] * ox + inv[6] * oy + inv[10] * oz + inv[14];
    const ldx = inv[0] * ndx + inv[4] * ndy + inv[8] * ndz;
    const ldy = inv[1] * ndx + inv[5] * ndy + inv[9] * ndz;
    const ldz = inv[2] * ndx + inv[6] * ndy + inv[10] * ndz;

    const invX = Math.abs(ldx) > 1e-12 ? 1 / ldx : 1e12;
    const invY = Math.abs(ldy) > 1e-12 ? 1 / ldy : 1e12;
    const invZ = Math.abs(ldz) > 1e-12 ? 1 / ldz : 1e12;

    const bvh = buildGeometryBvh(geo);
    if (bvh.nodes.length === 0) continue;

    const v = geo.vertexData;
    const idx = geo.indices;
    let bestT = maxDistance;
    let bestTri = -1;
    let bestU = 0;
    let bestV = 0;

    stack.length = 0;
    if (rayHitAabb(lox, loy, loz, invX, invY, invZ, bvh.nodes[0], bestT) < Infinity) {
      stack.push(0);
    }

    while (stack.length > 0) {
      const curr = bvh.nodes[stack.pop()!];
      if (curr.count > 0) {
        for (let i = 0; i < curr.count; i++) {
          const tri = bvh.triOrder[curr.leftFirst + i];
          const i0 = idx[tri * 3] * 12;
          const i1 = idx[tri * 3 + 1] * 12;
          const i2 = idx[tri * 3 + 2] * 12;
          const res = rayIntersectTriangle(
            [lox, loy, loz],
            [ldx, ldy, ldz],
            [v[i0], v[i0 + 1], v[i0 + 2]],
            [v[i1], v[i1 + 1], v[i1 + 2]],
            [v[i2], v[i2 + 1], v[i2 + 2]],
          );
          if (res && res.t < bestT) {
            bestT = res.t;
            bestTri = tri;
            bestU = res.u;
            bestV = res.v;
          }
        }
      } else {
        const left = curr.leftFirst;
        const right = left + 1;
        const dL = rayHitAabb(lox, loy, loz, invX, invY, invZ, bvh.nodes[left], bestT);
        const dR = rayHitAabb(lox, loy, loz, invX, invY, invZ, bvh.nodes[right], bestT);
        if (dL < dR) {
          if (dR < Infinity) stack.push(right);
          if (dL < Infinity) stack.push(left);
        } else {
          if (dL < Infinity) stack.push(left);
          if (dR < Infinity) stack.push(right);
        }
      }
    }

    if (bestTri >= 0) {
      const i0 = idx[bestTri * 3] * 12;
      const i1 = idx[bestTri * 3 + 1] * 12;
      const i2 = idx[bestTri * 3 + 2] * 12;
      const w0 = 1 - bestU - bestV;
      const lnx = v[i0 + 3] * w0 + v[i1 + 3] * bestU + v[i2 + 3] * bestV;
      const lny = v[i0 + 4] * w0 + v[i1 + 4] * bestU + v[i2 + 4] * bestV;
      const lnz = v[i0 + 5] * w0 + v[i1 + 5] * bestU + v[i2 + 5] * bestV;
      const uv0 = v[i0 + 6] * w0 + v[i1 + 6] * bestU + v[i2 + 6] * bestV;
      const uv1 = v[i0 + 7] * w0 + v[i1 + 7] * bestU + v[i2 + 7] * bestV;

      normalMat3FromMat4(node.worldMatrix, nMat);
      let wnx = nMat[0] * lnx + nMat[3] * lny + nMat[6] * lnz;
      let wny = nMat[1] * lnx + nMat[4] * lny + nMat[7] * lnz;
      let wnz = nMat[2] * lnx + nMat[5] * lny + nMat[8] * lnz;
      const nLen = Math.hypot(wnx, wny, wnz) || 1;
      wnx /= nLen; wny /= nLen; wnz /= nLen;

      hits.push({
        nodeId: node.id,
        distance: bestT,
        point: [ox + ndx * bestT, oy + ndy * bestT, oz + ndz * bestT],
        normal: [wnx, wny, wnz],
        uv: [uv0, uv1],
        triangleIndex: bestTri,
      });
    }
  }

  hits.sort((a, b) => a.distance - b.distance);
  return hits;
}
