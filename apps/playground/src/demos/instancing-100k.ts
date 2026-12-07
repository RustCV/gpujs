import {
  BoxGeometry,
  DirectionalLight,
  InstancedPool,
  PbrMaterial,
  PerspectiveCamera,
  Scene,
  WebGPURenderer,
} from '@gpujs-org/core';

/**
 * Interactive controller for the 100k+ GPU-driven PBR instancing showcase (Demo 2)
 * and the `gpujs` side of the Benchmark Arena (Demo 3).
 */
export interface InstancingDemoController {
  /** Scene containing the directional light, skybox, and zero-copy {@link pool}. */
  scene: Scene;
  /** Perspective camera driven either by the sweeping fly-over or Freeze-Frustum inspector orbit. */
  camera: PerspectiveCamera;
  /** Zero-copy WASM-backed `InstancedPool` configured in `'trs'` mode. */
  pool: InstancedPool;
  /** Rebuilds the square grid and updates active instance count (growing pool capacity if needed). */
  setInstanceCount(count: number): void;
  /** Toggles GPU compute frustum culling + indirect draw compaction on/off. */
  setGpuCulling(enabled: boolean): void;
  /**
   * Toggles Freeze-Frustum visual inspection mode: freezes the culling camera pose in Rust
   * and orbits the render camera out to an elevated vantage point so the culled wedge and
   * frustum wireframe are clearly visible.
   */
  setFreezeFrustum(enabled: boolean): void;
  /**
   * Stress-tests dynamic `reserve()` capacity doubling (`>= 200,000` instances) to verify
   * zero-copy view auto-rebinding across `WebAssembly.Memory.grow()`.
   *
   * @returns New pool capacity after reservation.
   */
  stressReserve200k(): number;
  /** Advances the sinusoidal wave animation and updates camera position for the current frame. */
  update(dt: number, elapsed: number): void;
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) shared verbatim between Demo 2 (`gpujs`) and
 * Demo 3 (`ThreeBenchmarkRunner`) with seed `42` so every cube starts at the exact same
 * grid coordinate and rotational phase across engines.
 *
 * @param seed - 32-bit integer PRNG seed.
 * @returns Stateful generator producing uniform floats in `[0, 1)`.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Constructs the 100k dynamic PBR instancing demo used by both Demo 2 and the `gpujs` lane
 * of Demo 3 (Benchmark Arena).
 *
 * ## Benchmark Parity Invariants (matched 1:1 in `three-benchmark.ts`)
 * - **Geometry**: `0.5 × 0.5 × 0.5` unit cube (`BoxGeometry.create(0.5, 0.5, 0.5)`).
 * - **Material**: Metallic-Roughness PBR with `baseColor = white`, `metallic = 0.72`, `roughness = 0.28`.
 * - **Layout & Seed**: `ceil(sqrt(N))` square grid with `0.92` world-unit spacing and `mulberry32(42)`.
 * - **Wave Animation**: `y = sin(x * 0.08 + elapsed * 1.8) * cos(z * 0.08 + elapsed * 1.8) * 4.5`
 *   with continuous Y-axis spin `(elapsed * 0.9 + phase[i])`.
 * - **Camera Sweep**: Sweeping fly-over (`sweep = sin(elapsed * 0.35) * 34`) so ~60–75% of instances
 *   continuously enter and leave the view frustum.
 *
 * @param renderer - Active {@link WebGPURenderer} used for Freeze-Frustum toggles.
 * @param aspect - Initial viewport aspect ratio.
 * @param initialCount - Starting active cube count (default `100_000`).
 * @returns Demo controller exposing runtime toggles and the per-frame `update()` hook.
 */
export function createInstancing100kDemo(
  renderer: WebGPURenderer,
  aspect: number,
  initialCount = 100_000,
): InstancingDemoController {
  const scene = new Scene();
  scene.background = { type: 'skybox', blur: 0.55, intensity: 0.65 };
  scene.environmentIntensity = 1.05;
  scene.add(
    new DirectionalLight({
      direction: [0.55, 0.9, 0.45],
      color: [1.0, 0.96, 0.9],
      intensity: 2.3,
    }),
  );

  const camera = new PerspectiveCamera(50, aspect, 0.1, 2000);
  camera.position.set(0, 22, 62);
  camera.lookAt([0, 0, 0]);

  const geo = BoxGeometry.create(0.5, 0.5, 0.5);
  const mat = new PbrMaterial({
    baseColor: [1, 1, 1, 1],
    metallic: 0.72,
    roughness: 0.28,
  });

  // Use `'trs'` mode so JS writes only 12 floats/instance and GPU compute expands Mat4 + runs frustum culling.
  const pool = scene.createInstancedPool({
    geometry: geo,
    material: mat,
    capacity: Math.max(initialCount, 100_000),
    transformMode: 'trs',
    gpuCulling: true,
  });

  // Precompute grid coordinates & phase offsets once for O(N) branchless per-frame TRS writes.
  let baseX = new Float32Array(0);
  let baseZ = new Float32Array(0);
  let phase = new Float32Array(0);
  let activeCount = initialCount;
  let freezeFrustum = false;
  let orbitAngle = 0;

  const populateGrid = (count: number) => {
    if (count > pool.capacity) {
      pool.reserve(count);
    }
    const side = Math.ceil(Math.sqrt(count));
    const half = side * 0.5;
    baseX = new Float32Array(count);
    baseZ = new Float32Array(count);
    phase = new Float32Array(count);
    const rand = mulberry32(42);

    for (let i = 0; i < count; i++) {
      const gx = (i % side) - half;
      const gz = Math.floor(i / side) - half;
      baseX[i] = gx * 0.92;
      baseZ[i] = gz * 0.92;
      phase[i] = rand() * Math.PI * 2;
    }

    pool.setCount(count);
    // Write static spatial RGB gradient once into WASM linear memory (not touched during per-frame updates).
    pool.writeColors((buf, n) => {
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        const u = (baseX[i] / (half * 0.92)) * 0.5 + 0.5;
        const v = (baseZ[i] / (half * 0.92)) * 0.5 + 0.5;
        buf[o] = 0.2 + 0.78 * u;
        buf[o + 1] = 0.35 + 0.55 * v;
        buf[o + 2] = 0.92 - 0.55 * u;
        buf[o + 3] = 1.0;
      }
    });
    activeCount = count;
  };

  populateGrid(initialCount);

  return {
    scene,
    camera,
    pool,
    setInstanceCount(count: number) {
      populateGrid(count);
    },
    setGpuCulling(enabled: boolean) {
      pool.gpuCulling = enabled;
    },
    setFreezeFrustum(enabled: boolean) {
      freezeFrustum = enabled;
      renderer.setFreezeCullingFrustum(enabled);
      if (enabled) {
        // Start the external inspection camera at a clean diagonal angle looking back at the frozen frustum.
        orbitAngle = 0.45;
      }
    },
    stressReserve200k(): number {
      const target = Math.max(pool.capacity * 2, 200_000);
      pool.reserve(target);
      return pool.capacity;
    },
    update(dt: number, elapsed: number) {
      // Zero-copy direct write into WASM linear memory (TRS: 12 floats per instance, GPU assembles Mat4).
      const n = activeCount;
      const sinT = elapsed * 1.8;
      pool.writeTransforms((buf, _count, stride) => {
        for (let i = 0; i < n; i++) {
          const o = i * stride;
          const x = baseX[i];
          const z = baseZ[i];
          const ph = phase[i];
          const wave = Math.sin(x * 0.08 + sinT) * Math.cos(z * 0.08 + sinT) * 4.5;
          const a = (elapsed * 0.9 + ph) * 0.5;
          const sa = Math.sin(a);
          const ca = Math.cos(a);

          buf[o] = x;
          buf[o + 1] = wave;
          buf[o + 2] = z;
          buf[o + 3] = 0;

          // Y-axis unit quaternion `(0, sin(θ/2), 0, cos(θ/2))`
          buf[o + 4] = 0;
          buf[o + 5] = sa;
          buf[o + 6] = 0;
          buf[o + 7] = ca;

          buf[o + 8] = 1.0;
          buf[o + 9] = 1.0;
          buf[o + 10] = 1.0;
          buf[o + 11] = 0;
        }
      }, 0, n);

      if (freezeFrustum) {
        // Pull camera high and orbit outside the frozen frustum so the user visibly sees the culled wedge!
        orbitAngle += dt * 0.35;
        camera.position.set(Math.sin(orbitAngle) * 145, 95, Math.cos(orbitAngle) * 145);
        camera.lookAt([0, 0, 0]);
      } else {
        // Gentle sweeping fly-over so ~60-75% of cubes continuously enter & exit the frustum.
        const sweep = Math.sin(elapsed * 0.35) * 34;
        camera.position.set(sweep, 18, 52 + Math.cos(elapsed * 0.28) * 14);
        camera.lookAt([sweep * 0.35, 0, -18]);
      }
    },
  };
}
