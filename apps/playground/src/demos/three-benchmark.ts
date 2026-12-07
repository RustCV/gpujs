import * as THREE from 'three';

import {
  BENCHMARK_WARMUP_MS,
  type BenchmarkEngineMode,
  computeFramePercentiles,
} from './benchmark-store.js';
import { mulberry32 } from './instancing-100k.js';

export type { BenchmarkEngineMode };

/** Periodic benchmark telemetry payload reported to the Playground HUD and comparison scoreboard. */
export interface BenchmarkMetrics {
  /** Human-readable backend description shown in the HUD. */
  engineLabel: string;
  /** Mean presentation FPS computed over the post-warmup rolling 120-frame window. */
  fps: number;
  /** 1% low FPS (derived from the 99th-percentile slowest frame time in the 120-frame window). */
  onePercentLowFps: number;
  /** 95th-percentile frame delta duration in milliseconds. */
  p95FrameMs: number;
  /** Exponentially smoothed total CPU frame time (`updateMs + renderMs`) in milliseconds. */
  cpuMs: number;
  /** Exponentially smoothed transform/matrix loop CPU time in milliseconds. */
  updateMs: number;
  /** Exponentially smoothed `renderer.render()` submission CPU time in milliseconds. */
  renderMs: number;
  /** Active instanced cube count currently being benchmarked. */
  instanceCount: number;
  /** True during the initial warm-up period before steady-state metrics are recorded. */
  warmingUp: boolean;
  /** Elapsed milliseconds since warm-up finished (`0` while warming up). */
  sampleElapsedMs: number;
}

/**
 * Strictly fair Three.js `InstancedMesh` benchmark runner supporting both
 * Three.js `WebGLRenderer` and Three.js `WebGPURenderer` with the exact same
 * cube count, PBR material, lighting, PRNG seed, and sinusoidal wave animation as `gpujs`.
 *
 * ## Fair Benchmark Methodology
 * - **Identical Geometry & PBR**: `0.5³` box (`THREE.BoxGeometry(0.5, 0.5, 0.5)`),
 *   `MeshStandardMaterial({ color: 0xffffff, metalness: 0.72, roughness: 0.28 })`,
 *   matching directional light vector `(0.55, 0.9, 0.45)` and intensity `2.3`, plus DPR cap `<= 2`.
 * - **Identical Deterministic Seed & Wave Formula**: Shares {@link mulberry32} with seed `42`,
 *   grid spacing `0.92`, wave height `sin(x * 0.08 + elapsed * 1.8) * cos(z * 0.08 + elapsed * 1.8) * 4.5`,
 *   and identical sweeping camera trajectory.
 * - **Best-Practice Three.js Hot Loop**: Writes directly into `instanceMatrix.array` via
 *   reused scratch `Vector3`/`Quaternion`/`Matrix4` objects (zero per-frame allocations and
 *   no `Object3D.updateMatrix()` overhead) so the benchmark isolates architectural differences
 *   (CPU `mat4` composition + full-buffer upload vs `gpujs` zero-copy TRS + GPU compute culling).
 * - **1% Low FPS**: Tracks a rolling window of the last 120 frame deltas, sorts descending by
 *   frame duration, and computes `1000 / sorted[floor(len * 0.01)]`.
 */
export class ThreeBenchmarkRunner {
  private readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | { render(s: THREE.Scene, c: THREE.Camera): void; setSize(w: number, h: number, u?: boolean): void; setPixelRatio(r: number): void; dispose(): void } | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
  private mesh: THREE.InstancedMesh | null = null;
  private geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  private mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.72,
    roughness: 0.28,
  });

  private baseX = new Float32Array(0);
  private baseZ = new Float32Array(0);
  private phase = new Float32Array(0);
  private count = 100_000;
  // Reused scratch math objects so Three.js pays zero GC allocation overhead in the inner loop.
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3(1, 1, 1);
  private readonly dummyMat = new THREE.Matrix4();

  private rafId: number | null = null;
  private startMs = 0;
  private lastMs = 0;
  private frameTimes: number[] = [];
  private smoothedCpuMs = 0;
  private smoothedUpdateMs = 0;
  private smoothedRenderMs = 0;
  private label = 'Three.js (WebGL InstancedMesh)';
  private resizeHandler: (() => void) | null = null;

  /**
   * Creates a benchmark runner bound to a dedicated `<canvas>` element.
   *
   * @param canvas - Fresh canvas element (kept separate from `gpujs`'s canvas to avoid WebGL/WebGPU context conflicts).
   */
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.scene.background = new THREE.Color(0x0f121a);
    const dir = new THREE.DirectionalLight(0xfff5e6, 2.3);
    dir.position.set(0.55, 0.9, 0.45);
    this.scene.add(dir);
    const hemi = new THREE.HemisphereLight(0x667799, 0x1a1e28, 0.9);
    this.scene.add(hemi);
  }

  /**
   * Initializes either Three.js `WebGLRenderer` or `three/webgpu` `WebGPURenderer`,
   * populates `count` instanced cubes, and starts the benchmark `requestAnimationFrame` loop.
   *
   * @param mode - Three.js backend (`'three-webgl'` or `'three-webgpu'`).
   * @param count - Number of animated instanced PBR cubes.
   * @param onMetrics - Telemetry callback invoked roughly every `350ms`.
   */
  async start(
    mode: 'three-webgl' | 'three-webgpu',
    count: number,
    onMetrics: (m: BenchmarkMetrics) => void,
  ): Promise<void> {
    this.stop();
    this.frameTimes = [];
    this.smoothedCpuMs = 0;
    this.smoothedUpdateMs = 0;
    this.smoothedRenderMs = 0;

    if (mode === 'three-webgpu') {
      this.label = 'Three.js (WebGPU InstancedMesh)';
      const mod = (await import('three/webgpu')) as unknown as {
        WebGPURenderer: new (opts: { canvas: HTMLCanvasElement; antialias?: boolean }) => {
          init(): Promise<void>;
          render(s: THREE.Scene, c: THREE.Camera): void;
          setSize(w: number, h: number, u?: boolean): void;
          setPixelRatio(r: number): void;
          dispose(): void;
        };
      };
      const r = new mod.WebGPURenderer({ canvas: this.canvas, antialias: false });
      await r.init();
      this.renderer = r;
    } else {
      this.label = 'Three.js (WebGL InstancedMesh)';
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: false,
        powerPreference: 'high-performance',
      });
    }

    const updateSize = () => {
      if (!this.renderer) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    };
    updateSize();
    this.resizeHandler = updateSize;
    window.addEventListener('resize', updateSize);

    this.rebuildInstances(count);

    this.startMs = performance.now();
    this.lastMs = this.startMs;
    let lastReport = this.startMs;

    const tick = (now: number) => {
      if (!this.renderer || !this.mesh) return;
      const dtMs = now - this.lastMs;
      this.lastMs = now;
      const elapsedMs = now - this.startMs;
      const warmingUp = elapsedMs < BENCHMARK_WARMUP_MS;

      if (!warmingUp && dtMs > 0.1 && dtMs < 500) {
        this.frameTimes.push(dtMs);
        if (this.frameTimes.length > 120) this.frameTimes.shift();
      }

      const elapsed = elapsedMs * 0.001;
      const updateStart = performance.now();

      const n = this.count;
      const sinT = elapsed * 1.8;
      const mArr = this.mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < n; i++) {
        const x = this.baseX[i];
        const z = this.baseZ[i];
        const ph = this.phase[i];
        const wave = Math.sin(x * 0.08 + sinT) * Math.cos(z * 0.08 + sinT) * 4.5;
        const a = (elapsed * 0.9 + ph) * 0.5;
        const sa = Math.sin(a);
        const ca = Math.cos(a);

        // Optimal Three.js matrix write (avoiding Object3D overhead for strict fairness!).
        this.dummyPos.set(x, wave, z);
        this.dummyQuat.set(0, sa, 0, ca);
        this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.dummyMat.toArray(mArr, i * 16);
      }
      this.mesh.instanceMatrix.needsUpdate = true;

      const sweep = Math.sin(elapsed * 0.35) * 34;
      this.camera.position.set(sweep, 18, 52 + Math.cos(elapsed * 0.28) * 14);
      this.camera.lookAt(sweep * 0.35, 0, -18);

      const renderStart = performance.now();
      const updateMs = renderStart - updateStart;
      this.renderer.render(this.scene, this.camera);
      const renderMs = performance.now() - renderStart;
      const cpuMs = updateMs + renderMs;

      if (!warmingUp) {
        this.smoothedUpdateMs =
          this.smoothedUpdateMs === 0 ? updateMs : this.smoothedUpdateMs * 0.85 + updateMs * 0.15;
        this.smoothedRenderMs =
          this.smoothedRenderMs === 0 ? renderMs : this.smoothedRenderMs * 0.85 + renderMs * 0.15;
        this.smoothedCpuMs =
          this.smoothedCpuMs === 0 ? cpuMs : this.smoothedCpuMs * 0.85 + cpuMs * 0.15;
      }

      if (now - lastReport >= 350) {
        lastReport = now;
        const pct = computeFramePercentiles(this.frameTimes);
        onMetrics({
          engineLabel: this.label,
          fps: pct.avgFps,
          onePercentLowFps: pct.onePercentLowFps,
          p95FrameMs: pct.p95FrameMs,
          cpuMs: this.smoothedCpuMs,
          updateMs: this.smoothedUpdateMs,
          renderMs: this.smoothedRenderMs,
          instanceCount: this.count,
          warmingUp,
          sampleElapsedMs: Math.max(0, elapsedMs - BENCHMARK_WARMUP_MS),
        });
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * Reallocates the `THREE.InstancedMesh` for `count` cubes using the identical `mulberry32(42)`
   * layout and spatial color gradient as `createInstancing100kDemo`.
   *
   * @param count - Total number of instanced cubes to populate.
   */
  rebuildInstances(count: number): void {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.dispose();
    }
    this.count = count;
    const side = Math.ceil(Math.sqrt(count));
    const half = side * 0.5;
    this.baseX = new Float32Array(count);
    this.baseZ = new Float32Array(count);
    this.phase = new Float32Array(count);
    const rand = mulberry32(42);

    const mesh = new THREE.InstancedMesh(this.geo, this.mat, count);
    mesh.frustumCulled = false; // Standard Three.js InstancedMesh has no per-instance GPU frustum culling
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const gx = (i % side) - half;
      const gz = Math.floor(i / side) - half;
      this.baseX[i] = gx * 0.92;
      this.baseZ[i] = gz * 0.92;
      this.phase[i] = rand() * Math.PI * 2;
      const u = (this.baseX[i] / (half * 0.92)) * 0.5 + 0.5;
      const v = (this.baseZ[i] / (half * 0.92)) * 0.5 + 0.5;
      color.setRGB(0.2 + 0.78 * u, 0.35 + 0.55 * v, 0.92 - 0.55 * u);
      mesh.setColorAt(i, color);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
    this.mesh = mesh;
  }

  /**
   * Cancels the animation loop, detaches window resize listeners, and disposes the Three.js
   * `InstancedMesh` and renderer so switching back to `gpujs` frees all WebGL/WebGPU resources.
   */
  stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
      this.resizeHandler = null;
    }
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.dispose();
      this.mesh = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }
}
