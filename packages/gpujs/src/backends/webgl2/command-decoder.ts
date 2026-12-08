/**
 * Pure-TypeScript Binary Command Decoder & Scene State Store for the Isolated WebGL2 Backend.
 *
 * Mirrors `crates/gpujs-core/src/command/decoder.rs` byte-for-byte: consumes the exact same
 * 4-byte-aligned little-endian binary Command Buffer produced by {@link CommandEncoder} so
 * scene mutations (`CREATE_*`, `SET_*`, `UPDATE_*`, `DESTROY_*`) stay 100% consistent across
 * WebGPU and WebGL2 without duplicating high-level SDK state logic.
 *
 * All resource tables use dense `Map<clientId, Record>` registries with topological parent-child
 * world matrix propagation and lazy bounding-sphere calculation for CPU frustum culling.
 */
import { NO_PARENT_ID, NO_TEXTURE_ID, Opcode } from '../../core/command-encoder.js';
import { GpuJsError } from '../../errors.js';
import type { ToneMappingMode } from '../../renderer/webgpu-renderer.js';
import { composeTRS, identityMat4, mulMat4 } from './math.js';

export interface WebGl2NodeRecord {
  id: number;
  parentId: number;
  layers: number;
  visible: boolean;
  worldVisible: boolean;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  localMatrix: Float32Array;
  worldMatrix: Float32Array;
  geometryId: number | null;
  materialId: number | null;
  castShadow: boolean;
  receiveShadow: boolean;
}

export interface WebGl2CameraRecord {
  id: number;
  kind: 'perspective' | 'orthographic';
  layers: number;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  params: [number, number, number, number, number, number];
}

export interface WebGl2GeometryRecord {
  id: number;
  vertexCount: number;
  vertexData: Float32Array; // 12 floats / 48B per vertex
  indices: Uint32Array;
  boundingSphereCenter: [number, number, number];
  boundingSphereRadius: number;
  bvhCache?: unknown;
}

export interface WebGl2BasicMaterialRecord {
  kind: 'basic';
  id: number;
  color: [number, number, number, number];
  cullMode: number; // 0=back, 1=front, 2=none
}

export interface WebGl2PbrMaterialRecord {
  kind: 'pbr';
  id: number;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  normalScale: number;
  occlusionStrength: number;
  emissive: [number, number, number];
  alphaCutoff: number;
  alphaMode: number; // 0=opaque, 1=mask, 2=blend
  cullMode: number;
  baseColorTexId: number;
  normalTexId: number;
  metallicRoughnessTexId: number;
  occlusionTexId: number;
  emissiveTexId: number;
}

export interface WebGl2CustomMaterialRecord {
  kind: 'custom';
  id: number;
  mode: number; // 0=raw, 1=pbr-hook
  vertexGlsl?: string;
  fragmentGlsl?: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  alphaMode: number;
  cullMode: number;
  uniforms: Float32Array; // 64 floats (16 × vec4)
  hasGlslProgram: boolean;
}

export type WebGl2MaterialRecord =
  | WebGl2BasicMaterialRecord
  | WebGl2PbrMaterialRecord
  | WebGl2CustomMaterialRecord;

export interface WebGl2LightRecord {
  id: number;
  kind: number; // 0=directional, 1=point, 2=spot
  enabled: boolean;
  castShadow: boolean;
  position: [number, number, number];
  direction: [number, number, number];
  color: [number, number, number];
  intensity: number;
  range: number;
  cosInner: number;
  cosOuter: number;
  shadowMapSize: number;
  shadowBounds: { left: number; right: number; bottom: number; top: number; near: number; far: number };
  depthBias: number;
  normalBias: number;
}

export interface WebGl2InstancedPoolRecord {
  id: number;
  geometryId: number;
  materialId: number;
  capacity: number;
  count: number;
  transformMode: 'trs' | 'mat4';
  transformStride: number; // 12 or 16
  gpuCulling: boolean;
  visible: boolean;
  layers: number;
  castShadow: boolean;
  receiveShadow: boolean;
  transforms: Float32Array;
  colors: Float32Array;
  userData: Float32Array;
  flags: Uint32Array;
  dirtyMask: number;
}

export interface WebGl2BackgroundState {
  mode: 'solid' | 'skybox' | 'transparent';
  color: [number, number, number, number];
  blur: number;
  intensity: number;
}

export interface WebGl2RenderConfigState {
  msaa: 1 | 4;
  toneMapping: ToneMappingMode;
  exposure: number;
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomKnee: number;
  bloomIntensity: number;
  bloomRadius: number;
}

export function computeGeometryBounds(vertexData: Float32Array, vertexCount: number): {
  center: [number, number, number];
  radius: number;
} {
  if (vertexCount <= 0) return { center: [0, 0, 0], radius: 0.5 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 12;
    const x = vertexData[o], y = vertexData[o + 1], z = vertexData[o + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  let maxR2 = 0;
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 12;
    const dx = vertexData[o] - cx;
    const dy = vertexData[o + 1] - cy;
    const dz = vertexData[o + 2] - cz;
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 > maxR2) maxR2 = r2;
  }
  return { center: [cx, cy, cz], radius: Math.sqrt(maxR2) };
}

/**
 * Pure data state container synchronized 1:1 with `CommandEncoder` opcodes for the WebGL2 backend.
 */
export class WebGl2SceneState {
  public readonly nodes = new Map<number, WebGl2NodeRecord>();
  public readonly cameras = new Map<number, WebGl2CameraRecord>();
  public readonly geometries = new Map<number, WebGl2GeometryRecord>();
  public readonly materials = new Map<number, WebGl2MaterialRecord>();
  public readonly lights = new Map<number, WebGl2LightRecord>();
  public readonly instancedPools = new Map<number, WebGl2InstancedPoolRecord>();
  public readonly destroyedGeometryIds: number[] = [];
  public readonly destroyedTextureIds: number[] = [];
  public readonly destroyedPoolIds: number[] = [];
  public readonly destroyedCustomMaterialIds: number[] = [];

  public background: WebGl2BackgroundState = {
    mode: 'solid',
    color: [0.06, 0.07, 0.1, 1.0],
    blur: 0.25,
    intensity: 1.0,
  };
  public environmentIntensity = 1.0;
  public environmentRotation = 0.0;
  public freezeCullingFrustum = false;
  public renderConfig: WebGl2RenderConfigState = {
    msaa: 4,
    toneMapping: 'aces',
    exposure: 1.0,
    bloomEnabled: true,
    bloomThreshold: 1.0,
    bloomKnee: 0.5,
    bloomIntensity: 0.35,
    bloomRadius: 1.0,
  };
  public transformsDirty = true;

  /** Propagates local TRS matrices and visibility down the node hierarchy. */
  updateWorldTransforms(): void {
    if (!this.transformsDirty) return;
    const visited = new Set<number>();

    const visit = (node: WebGl2NodeRecord): void => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      composeTRS(
        node.position[0], node.position[1], node.position[2],
        node.quaternion[0], node.quaternion[1], node.quaternion[2], node.quaternion[3],
        node.scale[0], node.scale[1], node.scale[2],
        node.localMatrix,
      );
      if (node.parentId !== NO_PARENT_ID) {
        const parent = this.nodes.get(node.parentId);
        if (parent) {
          visit(parent);
          mulMat4(parent.worldMatrix, node.localMatrix, node.worldMatrix);
          node.worldVisible = parent.worldVisible && node.visible;
          return;
        }
      }
      node.worldMatrix.set(node.localMatrix);
      node.worldVisible = node.visible;
    };

    for (const node of this.nodes.values()) {
      visit(node);
    }
    this.transformsDirty = false;
  }
}

function createPoolRecord(
  id: number,
  geometryId: number,
  materialId: number,
  capacity: number,
  transformMode: 'trs' | 'mat4',
  gpuCulling: boolean,
): WebGl2InstancedPoolRecord {
  const cap = Math.max(1, capacity);
  const stride = transformMode === 'mat4' ? 16 : 12;
  const transforms = new Float32Array(cap * stride);
  const colors = new Float32Array(cap * 4);
  const userData = new Float32Array(cap * 4);
  const flags = new Uint32Array(cap);
  colors.fill(1.0);
  flags.fill(1);
  if (transformMode === 'trs') {
    for (let i = 0; i < cap; i++) {
      const o = i * 12;
      transforms[o + 7] = 1; // qw
      transforms[o + 8] = 1; transforms[o + 9] = 1; transforms[o + 10] = 1; // scale
    }
  } else {
    for (let i = 0; i < cap; i++) {
      const o = i * 16;
      transforms[o] = 1; transforms[o + 5] = 1; transforms[o + 10] = 1; transforms[o + 15] = 1;
    }
  }
  return {
    id,
    geometryId,
    materialId,
    capacity: cap,
    count: 0,
    transformMode,
    transformStride: stride,
    gpuCulling,
    visible: true,
    layers: 1,
    castShadow: true,
    receiveShadow: true,
    transforms,
    colors,
    userData,
    flags,
    dirtyMask: 15,
  };
}

/**
 * Decodes a 4-byte-aligned little-endian binary `CommandEncoder` stream into `WebGl2SceneState`.
 */
export function decodeWebGl2Commands(state: WebGl2SceneState, bytes: Uint8Array): void {
  if (bytes.byteLength === 0) return;
  if ((bytes.byteLength & 3) !== 0) {
    throw new GpuJsError('COMMAND_DECODE_ERROR', 'Command stream length is not 4-byte aligned');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;

  while (off < bytes.byteLength) {
    if (off + 8 > bytes.byteLength) {
      throw new GpuJsError('COMMAND_DECODE_ERROR', 'Truncated command header');
    }
    const opcode = view.getUint32(off, true);
    const payloadBytes = view.getUint32(off + 4, true);
    off += 8;
    if ((payloadBytes & 3) !== 0 || off + payloadBytes > bytes.byteLength) {
      throw new GpuJsError(
        'COMMAND_DECODE_ERROR',
        `Invalid payload length ${payloadBytes} for opcode 0x${opcode.toString(16)}`,
      );
    }
    const p = off;
    off += payloadBytes;

    switch (opcode) {
      case Opcode.CREATE_NODE: {
        const id = view.getUint32(p, true);
        const layers = view.getUint32(p + 4, true);
        const visible = view.getUint32(p + 8, true) !== 0;
        const existing = state.nodes.get(id);
        if (existing) {
          existing.layers = layers;
          existing.visible = visible;
        } else {
          state.nodes.set(id, {
            id,
            parentId: NO_PARENT_ID,
            layers,
            visible,
            worldVisible: visible,
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            localMatrix: identityMat4(),
            worldMatrix: identityMat4(),
            geometryId: null,
            materialId: null,
            castShadow: true,
            receiveShadow: true,
          });
        }
        state.transformsDirty = true;
        break;
      }
      case Opcode.DESTROY_NODE: {
        state.nodes.delete(view.getUint32(p, true));
        state.transformsDirty = true;
        break;
      }
      case Opcode.SET_PARENT: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          node.parentId = view.getUint32(p + 4, true);
          state.transformsDirty = true;
        }
        break;
      }
      case Opcode.SET_TRANSFORM_TRS: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          node.position = [view.getFloat32(p + 4, true), view.getFloat32(p + 8, true), view.getFloat32(p + 12, true)];
          node.quaternion = [
            view.getFloat32(p + 16, true),
            view.getFloat32(p + 20, true),
            view.getFloat32(p + 24, true),
            view.getFloat32(p + 28, true),
          ];
          node.scale = [view.getFloat32(p + 32, true), view.getFloat32(p + 36, true), view.getFloat32(p + 40, true)];
          state.transformsDirty = true;
        }
        break;
      }
      case Opcode.SET_VISIBLE: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          node.visible = view.getUint32(p + 4, true) !== 0;
          state.transformsDirty = true;
        }
        break;
      }
      case Opcode.SET_LAYERS: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) node.layers = view.getUint32(p + 4, true);
        break;
      }
      case Opcode.SET_BACKGROUND_COLOR: {
        state.background = {
          mode: 'solid',
          color: [
            view.getFloat32(p, true),
            view.getFloat32(p + 4, true),
            view.getFloat32(p + 8, true),
            view.getFloat32(p + 12, true),
          ],
          blur: 0,
          intensity: 1,
        };
        break;
      }
      case Opcode.SET_BACKGROUND_MODE: {
        const tag = view.getUint32(p, true);
        state.background = {
          mode: tag === 1 ? 'skybox' : tag === 2 ? 'transparent' : 'solid',
          color: [
            view.getFloat32(p + 4, true),
            view.getFloat32(p + 8, true),
            view.getFloat32(p + 12, true),
            view.getFloat32(p + 16, true),
          ],
          blur: view.getFloat32(p + 20, true),
          intensity: view.getFloat32(p + 24, true),
        };
        break;
      }
      case Opcode.CREATE_CAMERA:
      case Opcode.UPDATE_CAMERA: {
        const id = view.getUint32(p, true);
        const kindTag = view.getUint32(p + 4, true);
        const layers = view.getUint32(p + 8, true);
        state.cameras.set(id, {
          id,
          kind: kindTag === 1 ? 'orthographic' : 'perspective',
          layers,
          position: [view.getFloat32(p + 12, true), view.getFloat32(p + 16, true), view.getFloat32(p + 20, true)],
          quaternion: [
            view.getFloat32(p + 24, true),
            view.getFloat32(p + 28, true),
            view.getFloat32(p + 32, true),
            view.getFloat32(p + 36, true),
          ],
          params: [
            view.getFloat32(p + 40, true),
            view.getFloat32(p + 44, true),
            view.getFloat32(p + 48, true),
            view.getFloat32(p + 52, true),
            view.getFloat32(p + 56, true),
            view.getFloat32(p + 60, true),
          ],
        });
        break;
      }
      case Opcode.DESTROY_CAMERA: {
        state.cameras.delete(view.getUint32(p, true));
        break;
      }
      case Opcode.CREATE_GEOMETRY: {
        const id = view.getUint32(p, true);
        const vertexCount = view.getUint32(p + 4, true);
        const indexCount = view.getUint32(p + 8, true);
        const vertByteLen = vertexCount * 48;
        const idxByteLen = indexCount * 4;
        if (12 + vertByteLen + idxByteLen > payloadBytes) {
          throw new GpuJsError('COMMAND_DECODE_ERROR', 'CREATE_GEOMETRY payload truncated');
        }
        const vertStart = bytes.byteOffset + p + 12;
        const vertexData = new Float32Array(
          bytes.buffer.slice(vertStart, vertStart + vertByteLen),
        );
        const idxStart = vertStart + vertByteLen;
        const indices = new Uint32Array(
          bytes.buffer.slice(idxStart, idxStart + idxByteLen),
        );
        const bounds = computeGeometryBounds(vertexData, vertexCount);
        state.geometries.set(id, {
          id,
          vertexCount,
          vertexData,
          indices,
          boundingSphereCenter: bounds.center,
          boundingSphereRadius: bounds.radius,
        });
        break;
      }
      case Opcode.DESTROY_GEOMETRY: {
        const id = view.getUint32(p, true);
        state.geometries.delete(id);
        state.destroyedGeometryIds.push(id);
        break;
      }
      case Opcode.ATTACH_MESH: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          node.geometryId = view.getUint32(p + 4, true);
          node.materialId = view.getUint32(p + 8, true);
          const flags = view.getUint32(p + 12, true);
          node.castShadow = (flags & 1) !== 0;
          node.receiveShadow = (flags & 2) !== 0;
        }
        break;
      }
      case Opcode.DETACH_MESH: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          node.geometryId = null;
          node.materialId = null;
        }
        break;
      }
      case Opcode.SET_MESH_FLAGS: {
        const node = state.nodes.get(view.getUint32(p, true));
        if (node) {
          const flags = view.getUint32(p + 4, true);
          node.castShadow = (flags & 1) !== 0;
          node.receiveShadow = (flags & 2) !== 0;
        }
        break;
      }
      case Opcode.DESTROY_TEXTURE: {
        state.destroyedTextureIds.push(view.getUint32(p, true));
        break;
      }
      case Opcode.CREATE_BASIC_MATERIAL: {
        const id = view.getUint32(p, true);
        state.materials.set(id, {
          kind: 'basic',
          id,
          color: [
            view.getFloat32(p + 4, true),
            view.getFloat32(p + 8, true),
            view.getFloat32(p + 12, true),
            view.getFloat32(p + 16, true),
          ],
          cullMode: view.getUint32(p + 20, true),
        });
        break;
      }
      case Opcode.CREATE_PBR_MATERIAL:
      case Opcode.UPDATE_PBR_MATERIAL: {
        const id = view.getUint32(p, true);
        state.materials.set(id, {
          kind: 'pbr',
          id,
          baseColor: [
            view.getFloat32(p + 4, true),
            view.getFloat32(p + 8, true),
            view.getFloat32(p + 12, true),
            view.getFloat32(p + 16, true),
          ],
          metallic: view.getFloat32(p + 20, true),
          roughness: view.getFloat32(p + 24, true),
          normalScale: view.getFloat32(p + 28, true),
          occlusionStrength: view.getFloat32(p + 32, true),
          emissive: [view.getFloat32(p + 36, true), view.getFloat32(p + 40, true), view.getFloat32(p + 44, true)],
          alphaCutoff: view.getFloat32(p + 48, true),
          alphaMode: view.getUint32(p + 52, true),
          cullMode: view.getUint32(p + 56, true),
          baseColorTexId: view.getUint32(p + 60, true),
          normalTexId: view.getUint32(p + 64, true),
          metallicRoughnessTexId: view.getUint32(p + 68, true),
          occlusionTexId: view.getUint32(p + 72, true),
          emissiveTexId: view.getUint32(p + 76, true),
        });
        break;
      }
      case Opcode.DESTROY_MATERIAL: {
        const id = view.getUint32(p, true);
        const existing = state.materials.get(id);
        if (existing?.kind === 'custom') {
          state.destroyedCustomMaterialIds.push(id);
        }
        state.materials.delete(id);
        break;
      }
      case Opcode.UPDATE_CUSTOM_UNIFORM: {
        const id = view.getUint32(p, true);
        const slot = view.getUint32(p + 4, true);
        const mat = state.materials.get(id);
        if (mat && mat.kind === 'custom' && slot < 16) {
          const base = slot * 4;
          mat.uniforms[base] = view.getFloat32(p + 8, true);
          mat.uniforms[base + 1] = view.getFloat32(p + 12, true);
          mat.uniforms[base + 2] = view.getFloat32(p + 16, true);
          mat.uniforms[base + 3] = view.getFloat32(p + 20, true);
        }
        break;
      }
      case Opcode.CREATE_LIGHT:
      case Opcode.UPDATE_LIGHT: {
        const id = view.getUint32(p, true);
        const prev = state.lights.get(id);
        state.lights.set(id, {
          id,
          kind: view.getUint32(p + 4, true),
          enabled: view.getUint32(p + 8, true) !== 0,
          castShadow: view.getUint32(p + 12, true) !== 0,
          position: [view.getFloat32(p + 16, true), view.getFloat32(p + 20, true), view.getFloat32(p + 24, true)],
          direction: [view.getFloat32(p + 28, true), view.getFloat32(p + 32, true), view.getFloat32(p + 36, true)],
          color: [view.getFloat32(p + 40, true), view.getFloat32(p + 44, true), view.getFloat32(p + 48, true)],
          intensity: view.getFloat32(p + 52, true),
          range: view.getFloat32(p + 56, true),
          cosInner: view.getFloat32(p + 60, true),
          cosOuter: view.getFloat32(p + 64, true),
          shadowMapSize: prev?.shadowMapSize ?? 1024,
          shadowBounds: prev?.shadowBounds ?? {
            left: -10, right: 10, bottom: -10, top: 10, near: 0.1, far: 50,
          },
          depthBias: prev?.depthBias ?? 0.001,
          normalBias: prev?.normalBias ?? 1.5,
        });
        break;
      }
      case Opcode.DESTROY_LIGHT: {
        state.lights.delete(view.getUint32(p, true));
        break;
      }
      case Opcode.SET_ENV_PARAMS: {
        state.environmentIntensity = view.getFloat32(p, true);
        state.environmentRotation = view.getFloat32(p + 4, true);
        break;
      }
      case Opcode.SET_LIGHT_SHADOW: {
        const light = state.lights.get(view.getUint32(p, true));
        if (light) {
          light.shadowMapSize = Math.min(2048, Math.max(256, view.getUint32(p + 4, true)));
          light.shadowBounds = {
            left: view.getFloat32(p + 8, true),
            right: view.getFloat32(p + 12, true),
            bottom: view.getFloat32(p + 16, true),
            top: view.getFloat32(p + 20, true),
            near: view.getFloat32(p + 24, true),
            far: view.getFloat32(p + 28, true),
          };
          light.depthBias = view.getFloat32(p + 32, true);
          light.normalBias = view.getFloat32(p + 36, true);
        }
        break;
      }
      case Opcode.CREATE_INSTANCED_POOL: {
        const id = view.getUint32(p, true);
        const geoId = view.getUint32(p + 4, true);
        const matId = view.getUint32(p + 8, true);
        const capacity = view.getUint32(p + 12, true);
        const transformMode = view.getUint32(p + 16, true) === 1 ? 'mat4' : 'trs';
        const gpuCulling = view.getUint32(p + 20, true) !== 0;
        state.instancedPools.set(
          id,
          createPoolRecord(id, geoId, matId, capacity, transformMode, gpuCulling),
        );
        break;
      }
      case Opcode.RESERVE_INSTANCED_POOL: {
        const id = view.getUint32(p, true);
        const newCap = view.getUint32(p + 4, true);
        const pool = state.instancedPools.get(id);
        if (pool && newCap > pool.capacity) {
          const grown = createPoolRecord(
            id,
            pool.geometryId,
            pool.materialId,
            newCap,
            pool.transformMode,
            pool.gpuCulling,
          );
          grown.transforms.set(pool.transforms);
          grown.colors.set(pool.colors);
          grown.userData.set(pool.userData);
          grown.flags.set(pool.flags);
          grown.count = pool.count;
          grown.visible = pool.visible;
          grown.layers = pool.layers;
          grown.castShadow = pool.castShadow;
          grown.receiveShadow = pool.receiveShadow;
          pool.capacity = grown.capacity;
          pool.transforms = grown.transforms;
          pool.colors = grown.colors;
          pool.userData = grown.userData;
          pool.flags = grown.flags;
          pool.dirtyMask = 15;
        }
        break;
      }
      case Opcode.SET_POOL_COUNT: {
        const pool = state.instancedPools.get(view.getUint32(p, true));
        if (pool) {
          pool.count = Math.min(pool.capacity, view.getUint32(p + 4, true));
        }
        break;
      }
      case Opcode.MARK_POOL_DIRTY_RANGE: {
        const pool = state.instancedPools.get(view.getUint32(p, true));
        if (pool) {
          pool.dirtyMask |= view.getUint32(p + 12, true);
        }
        break;
      }
      case Opcode.SET_POOL_FLAGS: {
        const pool = state.instancedPools.get(view.getUint32(p, true));
        if (pool) {
          pool.gpuCulling = view.getUint32(p + 4, true) !== 0;
          pool.visible = view.getUint32(p + 8, true) !== 0;
          pool.layers = view.getUint32(p + 12, true);
          const sf = view.getUint32(p + 16, true);
          pool.castShadow = (sf & 1) !== 0;
          pool.receiveShadow = (sf & 2) !== 0;
        }
        break;
      }
      case Opcode.DESTROY_INSTANCED_POOL: {
        const id = view.getUint32(p, true);
        state.instancedPools.delete(id);
        state.destroyedPoolIds.push(id);
        break;
      }
      case Opcode.SET_RENDER_CONFIG: {
        const msaa = view.getUint32(p, true) >= 4 ? 4 : 1;
        const toneCode = view.getUint32(p + 4, true);
        state.renderConfig = {
          msaa,
          toneMapping: toneCode === 1 ? 'agx' : toneCode === 2 ? 'none' : 'aces',
          exposure: view.getFloat32(p + 8, true),
          bloomEnabled: view.getUint32(p + 12, true) !== 0,
          bloomThreshold: view.getFloat32(p + 16, true),
          bloomKnee: view.getFloat32(p + 20, true),
          bloomIntensity: view.getFloat32(p + 24, true),
          bloomRadius: view.getFloat32(p + 28, true),
        };
        break;
      }
      case Opcode.SET_FREEZE_CULLING: {
        state.freezeCullingFrustum = view.getUint32(p, true) !== 0;
        break;
      }
      default: {
        // Ignore unknown future opcodes safely in compatibility mode.
        break;
      }
    }
  }
}

export { NO_TEXTURE_ID };
