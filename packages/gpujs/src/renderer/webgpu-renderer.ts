import { CommandEncoder, NO_PARENT_ID, NO_TEXTURE_ID, Opcode } from '../core/command-encoder.js';
import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { Light } from '../lights/index.js';
import { BasicMaterial, type Material, PbrMaterial } from '../material/index.js';
import {
  Camera,
  Mesh,
  ObjectNode,
  PerspectiveCamera,
  Scene,
  setActiveSceneAssetBridge,
} from '../scene/index.js';
import { Texture } from '../texture/index.js';
import { loadWasmModule, type WasmEngineHandle } from '../wasm-loader.js';

export interface WebGPURendererOptions {
  /** Automatically observe canvas size changes with ResizeObserver (default: true). */
  autoResize?: boolean;
  /** Cap devicePixelRatio for performance (default: 2). */
  maxDevicePixelRatio?: number;
  /** Optional custom URL for the `.wasm` binary when self-hosting. */
  wasmUrl?: string | URL;
}

interface FinalizerToken {
  opcode: number;
  id: number;
}

export class WebGPURenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly wasm: WasmEngineHandle;
  private readonly encoder = new CommandEncoder();
  private readonly sessionTag = {};
  private readonly maxDpr: number;
  private readonly deviceLostListeners = new Set<(err: GpuJsError) => void>();
  private readonly finalizer: FinalizationRegistry<FinalizerToken> | null;

  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private loopCallback: ((dt: number, elapsed: number) => void) | null = null;
  private startTimeMs = 0;
  private lastFrameMs = 0;
  private width = 0;
  private height = 0;
  private disposed = false;

  private constructor(
    canvas: HTMLCanvasElement,
    wasm: WasmEngineHandle,
    width: number,
    height: number,
    options: WebGPURendererOptions,
  ) {
    this.canvas = canvas;
    this.wasm = wasm;
    this.width = width;
    this.height = height;
    this.maxDpr = options.maxDevicePixelRatio ?? 2;

    this.finalizer =
      typeof FinalizationRegistry !== 'undefined'
        ? new FinalizationRegistry<FinalizerToken>((token) => {
            if (this.disposed) return;
            this.encoder.beginCommand(token.opcode, 4);
            this.encoder.writeU32(token.id);
          })
        : null;

    setActiveSceneAssetBridge({
      loadGlbBytes: (bytes, startClientId) => {
        try {
          return this.wasm.load_glb_bytes(bytes, startClientId);
        } catch (err) {
          throw GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
        }
      },
      loadHdrEnvironmentBytes: (bytes) => {
        try {
          this.wasm.load_hdr_environment(bytes);
        } catch (err) {
          throw GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
        }
      },
      markImportedNodeCreated: (node) => {
        node._createdSessions.add(this.sessionTag);
        node._onDispose = (id) => {
          this.encoder.beginCommand(Opcode.DESTROY_NODE, 4);
          this.encoder.writeU32(id);
        };
        this.finalizer?.register(node, { opcode: Opcode.DESTROY_NODE, id: node.id });
      },
    });

    if (options.autoResize ?? true) {
      this.setupAutoResize();
    }
  }

  static async create(
    canvas: HTMLCanvasElement,
    options: WebGPURendererOptions = {},
  ): Promise<WebGPURenderer> {
    if (
      typeof navigator === 'undefined' ||
      !('gpu' in navigator) ||
      !(navigator as Navigator & { gpu?: unknown }).gpu
    ) {
      throw new GpuJsError(
        'WEBGPU_UNAVAILABLE',
        'WebGPU (navigator.gpu) is not available in this browser environment.',
      );
    }

    const maxDpr = options.maxDevicePixelRatio ?? 2;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, maxDpr);
    const rect = canvas.getBoundingClientRect();
    const cssW = rect.width || canvas.clientWidth || canvas.width || 300;
    const cssH = rect.height || canvas.clientHeight || canvas.height || 150;
    const width = Math.max(1, Math.round(cssW * dpr));
    const height = Math.max(1, Math.round(cssH * dpr));
    canvas.width = width;
    canvas.height = height;

    const deviceLostForwarder: { target?: WebGPURenderer } = {};
    try {
      const wasmMod = await loadWasmModule(options.wasmUrl);
      const handle = await wasmMod.WasmEngine.create(canvas, width, height, (rawErr) => {
        const err = GpuJsError.fromUnknown(rawErr, 'DEVICE_LOST');
        deviceLostForwarder.target?.emitDeviceLost(err);
      });
      const renderer = new WebGPURenderer(canvas, handle, width, height, options);
      deviceLostForwarder.target = renderer;
      return renderer;
    } catch (err) {
      throw GpuJsError.fromUnknown(err, 'WEBGPU_UNAVAILABLE');
    }
  }

  get pixelWidth(): number {
    return this.width;
  }

  get pixelHeight(): number {
    return this.height;
  }

  onDeviceLost(callback: (err: GpuJsError) => void): () => void {
    this.deviceLostListeners.add(callback);
    return () => this.deviceLostListeners.delete(callback);
  }

  private emitDeviceLost(err: GpuJsError): void {
    for (const cb of this.deviceLostListeners) {
      cb(err);
    }
  }

  private setupAutoResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      if (this.disposed) return;
      for (const entry of entries) {
        const box = entry.contentRect;
        this.setSize(box.width, box.height);
      }
    });
    this.resizeObserver.observe(this.canvas);
  }

  setSize(cssWidth: number, cssHeight: number, dpr?: number): void {
    if (this.disposed) return;
    const ratio = Math.min(
      dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1),
      this.maxDpr,
    );
    const w = Math.max(0, Math.round(cssWidth * ratio));
    const h = Math.max(0, Math.round(cssHeight * ratio));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    if (w > 0 && h > 0) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.wasm.resize(w, h);
  }

  setAnimationLoop(callback: ((dt: number, elapsed: number) => void) | null): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.loopCallback = callback;
    if (!callback || this.disposed) return;

    this.startTimeMs = performance.now();
    this.lastFrameMs = this.startTimeMs;
    const tick = (now: number) => {
      if (this.disposed || !this.loopCallback) return;
      const dt = Math.min((now - this.lastFrameMs) * 0.001, 0.1);
      const elapsed = (now - this.startTimeMs) * 0.001;
      this.lastFrameMs = now;
      this.loopCallback(dt, elapsed);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private syncTexture(tex: Texture | null): number {
    if (!tex) return NO_TEXTURE_ID;
    if (tex.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Texture ${tex.id} has been disposed`);
    }
    if (!tex._uploadedSessions.has(this.sessionTag)) {
      tex._uploadedSessions.add(this.sessionTag);
      tex._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_TEXTURE, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(tex, { opcode: Opcode.DESTROY_TEXTURE, id: tex.id });
      this.wasm.upload_texture_rgba(
        tex.id,
        tex.width,
        tex.height,
        tex.colorSpace === 'srgb',
        tex.generateMipmaps,
        tex.data,
      );
    }
    return tex.id;
  }

  private syncGeometry(geo: Geometry): void {
    if (geo.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Geometry ${geo.id} has been disposed`);
    }
    if (geo._uploadedSessions.has(this.sessionTag)) return;
    geo._uploadedSessions.add(this.sessionTag);
    geo._onDispose = (id) => {
      this.encoder.beginCommand(Opcode.DESTROY_GEOMETRY, 4);
      this.encoder.writeU32(id);
    };
    this.finalizer?.register(geo, { opcode: Opcode.DESTROY_GEOMETRY, id: geo.id });

    const vertBytes = new Uint8Array(
      geo.vertexData.buffer,
      geo.vertexData.byteOffset,
      geo.vertexData.byteLength,
    );
    const idxBytes = new Uint8Array(
      geo.indices.buffer,
      geo.indices.byteOffset,
      geo.indices.byteLength,
    );
    const payloadBytes = 12 + vertBytes.byteLength + idxBytes.byteLength;
    this.encoder.beginCommand(Opcode.CREATE_GEOMETRY, payloadBytes);
    this.encoder.writeU32(geo.id);
    this.encoder.writeU32(geo.vertexCount);
    this.encoder.writeU32(geo.indices.length);
    this.encoder.writeBytes(vertBytes);
    this.encoder.writeBytes(idxBytes);
  }

  private syncMaterial(mat: Material): void {
    if (mat.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Material ${mat.id} has been disposed`);
    }

    if (mat instanceof BasicMaterial) {
      if (mat._uploadedSessions.has(this.sessionTag)) return;
      mat._uploadedSessions.add(this.sessionTag);
      mat._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_MATERIAL, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(mat, { opcode: Opcode.DESTROY_MATERIAL, id: mat.id });

      this.encoder.beginCommand(Opcode.CREATE_BASIC_MATERIAL, 24);
      this.encoder.writeU32(mat.id);
      this.encoder.writeF32(mat.color[0]);
      this.encoder.writeF32(mat.color[1]);
      this.encoder.writeF32(mat.color[2]);
      this.encoder.writeF32(mat.color[3]);
      this.encoder.writeU32(mat._cullModeU32());
      return;
    }

    if (mat instanceof PbrMaterial) {
      const isNew = !mat._uploadedSessions.has(this.sessionTag);
      if (!isNew && !mat._dirty) return;

      if (isNew) {
        mat._uploadedSessions.add(this.sessionTag);
        mat._onDispose = (id) => {
          this.encoder.beginCommand(Opcode.DESTROY_MATERIAL, 4);
          this.encoder.writeU32(id);
        };
        this.finalizer?.register(mat, { opcode: Opcode.DESTROY_MATERIAL, id: mat.id });
      }

      const baseTexId = this.syncTexture(mat.baseColorMap);
      const normTexId = this.syncTexture(mat.normalMap);
      const mrTexId = this.syncTexture(mat.metallicRoughnessMap);
      const aoTexId = this.syncTexture(mat.occlusionMap);
      const emTexId = this.syncTexture(mat.emissiveMap);

      // 20 * 4 = 80 bytes
      this.encoder.beginCommand(
        isNew ? Opcode.CREATE_PBR_MATERIAL : Opcode.UPDATE_PBR_MATERIAL,
        80,
      );
      this.encoder.writeU32(mat.id);
      this.encoder.writeF32(mat.baseColor[0]);
      this.encoder.writeF32(mat.baseColor[1]);
      this.encoder.writeF32(mat.baseColor[2]);
      this.encoder.writeF32(mat.baseColor[3]);
      this.encoder.writeF32(mat.metallic);
      this.encoder.writeF32(mat.roughness);
      this.encoder.writeF32(mat.normalScale);
      this.encoder.writeF32(mat.occlusionStrength);
      this.encoder.writeF32(mat.emissive[0]);
      this.encoder.writeF32(mat.emissive[1]);
      this.encoder.writeF32(mat.emissive[2]);
      this.encoder.writeF32(mat.alphaCutoff);
      this.encoder.writeU32(mat._alphaModeU32());
      this.encoder.writeU32(mat._cullModeU32());
      this.encoder.writeU32(baseTexId);
      this.encoder.writeU32(normTexId);
      this.encoder.writeU32(mrTexId);
      this.encoder.writeU32(aoTexId);
      this.encoder.writeU32(emTexId);
      mat._dirty = false;
    }
  }

  private syncLight(light: Light): void {
    if (light.disposed) return;
    const isNew = !light._createdSessions.has(this.sessionTag);
    if (!isNew && !light._dirty) return;

    if (isNew) {
      light._createdSessions.add(this.sessionTag);
      light._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_LIGHT, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(light, { opcode: Opcode.DESTROY_LIGHT, id: light.id });
    }

    const [cosInner, cosOuter] = light._coneCos();
    // 17 * 4 = 68 bytes
    this.encoder.beginCommand(isNew ? Opcode.CREATE_LIGHT : Opcode.UPDATE_LIGHT, 68);
    this.encoder.writeU32(light.id);
    this.encoder.writeU32(light._kindTag());
    this.encoder.writeU32(light.enabled ? 1 : 0);
    this.encoder.writeU32(light._castShadow() ? 1 : 0);
    this.encoder.writeF32(light.position.x);
    this.encoder.writeF32(light.position.y);
    this.encoder.writeF32(light.position.z);
    this.encoder.writeF32(light.direction.x);
    this.encoder.writeF32(light.direction.y);
    this.encoder.writeF32(light.direction.z);
    this.encoder.writeF32(light.color[0]);
    this.encoder.writeF32(light.color[1]);
    this.encoder.writeF32(light.color[2]);
    this.encoder.writeF32(light.intensity);
    this.encoder.writeF32(light._range());
    this.encoder.writeF32(cosInner);
    this.encoder.writeF32(cosOuter);
    light._dirty = false;
  }

  private syncNode(node: ObjectNode, sceneRoot: Scene): void {
    if (node.disposed) return;

    if (!node._createdSessions.has(this.sessionTag)) {
      node._createdSessions.add(this.sessionTag);
      node._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_NODE, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(node, { opcode: Opcode.DESTROY_NODE, id: node.id });

      this.encoder.beginCommand(Opcode.CREATE_NODE, 12);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.layers);
      this.encoder.writeU32(node.visible ? 1 : 0);
      node._dirtyTransform = true;
      node._dirtyParent = true;
      node._dirtyState = false;
    }

    if (node._dirtyParent && node !== sceneRoot) {
      this.encoder.beginCommand(Opcode.SET_PARENT, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.parent ? node.parent.id : NO_PARENT_ID);
      node._dirtyParent = false;
    }

    if (node._dirtyTransform) {
      this.encoder.beginCommand(Opcode.SET_TRANSFORM_TRS, 44);
      this.encoder.writeU32(node.id);
      this.encoder.writeF32(node.position.x);
      this.encoder.writeF32(node.position.y);
      this.encoder.writeF32(node.position.z);
      this.encoder.writeF32(node.quaternion.x);
      this.encoder.writeF32(node.quaternion.y);
      this.encoder.writeF32(node.quaternion.z);
      this.encoder.writeF32(node.quaternion.w);
      this.encoder.writeF32(node.scale.x);
      this.encoder.writeF32(node.scale.y);
      this.encoder.writeF32(node.scale.z);
      node._dirtyTransform = false;
    }

    if (node._dirtyState) {
      this.encoder.beginCommand(Opcode.SET_VISIBLE, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.visible ? 1 : 0);

      this.encoder.beginCommand(Opcode.SET_LAYERS, 8);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.layers);
      node._dirtyState = false;
    }

    if (node instanceof Mesh) {
      this.syncMaterial(node.material);
      if (!node._meshAttachedSessions.has(this.sessionTag)) {
        this.syncGeometry(node.geometry);
        node._meshAttachedSessions.add(this.sessionTag);
        const flags = (node.castShadow ? 1 : 0) | (node.receiveShadow ? 2 : 0);
        this.encoder.beginCommand(Opcode.ATTACH_MESH, 16);
        this.encoder.writeU32(node.id);
        this.encoder.writeU32(node.geometry.id);
        this.encoder.writeU32(node.material.id);
        this.encoder.writeU32(flags);
      }
    }
  }

  private syncCamera(camera: Camera): void {
    if (camera.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Camera ${camera.id} has been disposed`);
    }
    const isNew = !camera._createdSessions.has(this.sessionTag);
    if (isNew) {
      camera._createdSessions.add(this.sessionTag);
      camera._onDispose = (id) => {
        this.encoder.beginCommand(Opcode.DESTROY_CAMERA, 4);
        this.encoder.writeU32(id);
      };
      this.finalizer?.register(camera, { opcode: Opcode.DESTROY_CAMERA, id: camera.id });
    }

    if (isNew || camera._dirty) {
      const p = camera._projectionParams();
      this.encoder.beginCommand(isNew ? Opcode.CREATE_CAMERA : Opcode.UPDATE_CAMERA, 64);
      this.encoder.writeU32(camera.id);
      this.encoder.writeU32(camera._kindTag());
      this.encoder.writeU32(camera.layers);
      this.encoder.writeF32(camera.position.x);
      this.encoder.writeF32(camera.position.y);
      this.encoder.writeF32(camera.position.z);
      this.encoder.writeF32(camera.quaternion.x);
      this.encoder.writeF32(camera.quaternion.y);
      this.encoder.writeF32(camera.quaternion.z);
      this.encoder.writeF32(camera.quaternion.w);
      for (let i = 0; i < 6; i++) {
        this.encoder.writeF32(p[i]);
      }
      camera._dirty = false;
    }
  }

  private syncBackground(scene: Scene): void {
    if (!scene._dirtyBackground) return;
    const bg = scene.background;
    // tag(u32) + color(4xf32) + blur(f32) + intensity(f32) = 28 bytes
    this.encoder.beginCommand(Opcode.SET_BACKGROUND_MODE, 28);
    if (bg === 'transparent') {
      this.encoder.writeU32(2);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
    } else if (Array.isArray(bg)) {
      this.encoder.writeU32(0);
      this.encoder.writeF32(bg[0]);
      this.encoder.writeF32(bg[1]);
      this.encoder.writeF32(bg[2]);
      this.encoder.writeF32(bg[3] ?? 1.0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
    } else {
      this.encoder.writeU32(1);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(0);
      this.encoder.writeF32(1);
      this.encoder.writeF32(bg.blur ?? 0.25);
      this.encoder.writeF32(bg.intensity ?? 1.0);
    }
    scene._dirtyBackground = false;
  }

  render(scene: Scene, camera: Camera): void {
    if (this.disposed) {
      throw new GpuJsError('INVALID_HANDLE', 'WebGPURenderer has been disposed');
    }

    if (camera instanceof PerspectiveCamera && this.width > 0 && this.height > 0) {
      const aspect = this.width / this.height;
      if (Math.abs(camera.aspect - aspect) > 1e-4) {
        camera.aspect = aspect;
      }
    }

    this.syncBackground(scene);
    if (scene._dirtyEnv) {
      this.encoder.beginCommand(Opcode.SET_ENV_PARAMS, 8);
      this.encoder.writeF32(scene.environmentIntensity);
      this.encoder.writeF32(scene.environmentRotation);
      scene._dirtyEnv = false;
    }

    for (const light of scene.lights) {
      this.syncLight(light);
    }
    scene.traverse((node) => this.syncNode(node, scene));
    this.syncCamera(camera);

    const cmdBytes = this.encoder.takeBytes();
    try {
      if (cmdBytes.byteLength > 0) {
        this.wasm.submit_commands(cmdBytes);
      }
      const elapsedSec = this.startTimeMs > 0 ? (performance.now() - this.startTimeMs) * 0.001 : 0;
      this.wasm.render(camera.id, elapsedSec);
    } catch (err) {
      throw GpuJsError.fromUnknown(err, 'DEVICE_LOST');
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.setAnimationLoop(null);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    setActiveSceneAssetBridge(null);
    this.wasm.dispose();
  }
}
