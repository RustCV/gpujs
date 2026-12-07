import { CommandEncoder, NO_PARENT_ID, Opcode } from '../core/command-encoder.js';
import { GpuJsError } from '../errors.js';
import { Geometry } from '../geometry/index.js';
import { BasicMaterial } from '../material/index.js';
import { Camera, Mesh, ObjectNode, PerspectiveCamera, Scene } from '../scene/index.js';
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

    if (options.autoResize ?? true) {
      this.setupAutoResize();
    }
  }

  /**
   * Asynchronously initializes WebGPU and binds a `WebGPURenderer` to `canvas`.
   * Rejects with a typed `GpuJsError` (`WEBGPU_UNAVAILABLE`, `ADAPTER_NOT_FOUND`, etc.).
   */
  static async create(
    canvas: HTMLCanvasElement,
    options: WebGPURendererOptions = {},
  ): Promise<WebGPURenderer> {
    if (typeof navigator === 'undefined' || !('gpu' in navigator) || !(navigator as Navigator & { gpu?: unknown }).gpu) {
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

  private syncMaterial(mat: BasicMaterial): void {
    if (mat.disposed) {
      throw new GpuJsError('INVALID_HANDLE', `Material ${mat.id} has been disposed`);
    }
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

    if (node instanceof Mesh && !node._meshAttachedSessions.has(this.sessionTag)) {
      this.syncGeometry(node.geometry);
      this.syncMaterial(node.material);
      node._meshAttachedSessions.add(this.sessionTag);
      const flags = (node.castShadow ? 1 : 0) | (node.receiveShadow ? 2 : 0);
      this.encoder.beginCommand(Opcode.ATTACH_MESH, 16);
      this.encoder.writeU32(node.id);
      this.encoder.writeU32(node.geometry.id);
      this.encoder.writeU32(node.material.id);
      this.encoder.writeU32(flags);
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

  /**
   * Flushes all accumulated scene/camera/resource mutations in a single batched WASM call
   * and renders the frame.
   */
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

    if (scene._dirtyBackground) {
      this.encoder.beginCommand(Opcode.SET_BACKGROUND_COLOR, 16);
      for (let i = 0; i < 4; i++) this.encoder.writeF32(scene.background[i]);
      scene._dirtyBackground = false;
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
    this.wasm.dispose();
  }
}
