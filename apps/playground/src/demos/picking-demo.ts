import {
  BoxGeometry,
  CylinderGeometry,
  DirectionalLight,
  DirtyMask,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  TorusGeometry,
  type WebGPURenderer,
} from '@gpujs-org/core';

import {
  type I18nController,
  formatCpuBvhHit,
  formatGpuPickHit,
  formatGpuPickNull,
  formatGpuPickRect,
} from '../i18n.js';

export interface PickingDemoController {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly controls: OrbitControls;
  setActive(active: boolean): void;
  setBvhMode(enabled: boolean): void;
  clearSelection(): void;
  update(dt: number, elapsed: number): void;
  getLastSummary(): string;
}

/**
 * Playground Demo 4 (`FR-006`, `AC-001`, `AC-002`):
 * - 100,000 dynamic PBR cubes pickable in O(1) via `renderer.pick()` (click) and
 *   `renderer.pickRect()` (Shift+drag marquee box) with live per-instance highlight.
 * - Hero sculpted torus + sphere mesh supporting synchronous CPU SAH BVH `scene.raycast()`
 *   with a live surface-normal indicator pin.
 * - Damped `OrbitControls` navigation.
 */
export function createPickingDemo(
  renderer: WebGPURenderer,
  canvas: HTMLCanvasElement,
  marqueeEl: HTMLDivElement,
  onTelemetry: (text: string) => void,
  initialAspect: number,
  i18n: I18nController,
): PickingDemoController {
  const scene = new Scene();
  scene.background = { type: 'skybox', blur: 0.35, intensity: 0.85 };
  scene.environmentIntensity = 1.0;

  scene.add(
    new DirectionalLight({
      direction: [0.55, 0.85, 0.45],
      color: [1.0, 0.96, 0.92],
      intensity: 2.3,
      castShadow: false,
    }),
  );

  const camera = new PerspectiveCamera(48, initialAspect, 0.1, 1000);
  camera.position.set(0, 14, 30);
  camera.lookAt([0, 0, 0]);
  const controls = new OrbitControls(camera, canvas, {
    target: [0, 0, 0],
    enabled: false,
    minDistance: 3,
    maxDistance: 220,
  });

  // Hero multi-triangle mesh hovering above the 100k field for CPU BVH raycast normal testing.
  const heroTorus = new Mesh(
    TorusGeometry.create(2.6, 0.85, 48, 72),
    new PbrMaterial({ baseColor: [0.85, 0.88, 0.94, 1.0], metallic: 0.75, roughness: 0.24 }),
  );
  heroTorus.position.set(0, 6.2, 0);
  scene.add(heroTorus);

  // Normal indicator pin placed at exact CPU BVH raycast hit points.
  const normalPin = new Mesh(
    CylinderGeometry.create(0.08, 0.22, 1.4, 12),
    new PbrMaterial({
      baseColor: [0.1, 0.95, 0.55, 1.0],
      emissive: [0.2, 2.8, 1.1],
      metallic: 0.1,
      roughness: 0.3,
    }),
  );
  normalPin.visible = false;
  scene.add(normalPin);

  // Hit-point marker sphere for single-pixel GPU pick worldPosition verification.
  const hitDot = new Mesh(
    SphereGeometry.create(0.32, 16, 12),
    new PbrMaterial({
      baseColor: [1.0, 0.85, 0.2, 1.0],
      emissive: [3.2, 1.8, 0.2],
      metallic: 0.0,
      roughness: 0.25,
    }),
  );
  hitDot.visible = false;
  scene.add(hitDot);

  // 100,000 instanced cubes for O(1) GPU ID-Buffer click & marquee picking.
  const COUNT = 100_000;
  const GRID = Math.ceil(Math.sqrt(COUNT));
  const SPACING = 0.88;
  const half = (GRID - 1) * 0.5;
  const pool = scene.createInstancedPool({
    geometry: BoxGeometry.create(0.48, 0.48, 0.48),
    material: new PbrMaterial({ baseColor: [1, 1, 1, 1], metallic: 0.65, roughness: 0.3 }),
    capacity: COUNT,
    transformMode: 'trs',
    gpuCulling: true,
  });
  pool.setCount(COUNT);

  const baseColors = new Float32Array(COUNT * 4);
  const selected = new Set<number>();

  pool.writeTransforms((t) => {
    for (let i = 0; i < COUNT; i++) {
      const gx = i % GRID;
      const gz = Math.floor(i / GRID);
      const x = (gx - half) * SPACING;
      const z = (gz - half) * SPACING;
      const y = (Math.sin(x * 0.12) + Math.cos(z * 0.12)) * 1.4;
      const o = i * 12;
      t[o] = x;
      t[o + 1] = y;
      t[o + 2] = z;
      t[o + 3] = 0;
      t[o + 4] = 0;
      t[o + 5] = 0;
      t[o + 6] = 0;
      t[o + 7] = 1;
      t[o + 8] = 1;
      t[o + 9] = 1;
      t[o + 10] = 1;
      t[o + 11] = 0;
    }
  });

  pool.writeColors((c) => {
    for (let i = 0; i < COUNT; i++) {
      const gx = (i % GRID) / GRID;
      const gz = Math.floor(i / GRID) / GRID;
      const o = i * 4;
      c[o] = 0.2 + 0.55 * gx;
      c[o + 1] = 0.3 + 0.45 * gz;
      c[o + 2] = 0.82 - 0.45 * gx;
      c[o + 3] = 1.0;
    }
    baseColors.set(c.subarray(0, COUNT * 4));
  });
  pool.markDirtyRange(0, COUNT, DirtyMask.TRANSFORMS | DirtyMask.COLORS);

  let isActive = false;
  let bvhMode = false;
  let lastSummary = i18n.t('pickingDefault');

  const applySelectionColors = (highlightColor: [number, number, number]) => {
    pool.writeColors((c) => {
      c.set(baseColors, 0);
      for (const idx of selected) {
        if (idx >= 0 && idx < COUNT) {
          const o = idx * 4;
          c[o] = highlightColor[0];
          c[o + 1] = highlightColor[1];
          c[o + 2] = highlightColor[2];
          c[o + 3] = 1.0;
        }
      }
    });
    pool.markDirtyRange(0, COUNT, DirtyMask.COLORS);
  };

  let marqueeStart: { x: number; y: number } | null = null;
  let downPos: { x: number; y: number } | null = null;

  canvas.addEventListener('pointerdown', (e) => {
    if (!isActive || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    downPos = { x, y };

    if (e.shiftKey) {
      // Shift+Drag draws a marquee selection box instead of OrbitControls pan.
      controls.enabled = false;
      marqueeStart = { x, y };
      marqueeEl.style.display = 'block';
      marqueeEl.style.left = `${x}px`;
      marqueeEl.style.top = `${y}px`;
      marqueeEl.style.width = '0px';
      marqueeEl.style.height = '0px';
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!isActive) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (marqueeStart) {
      const left = Math.min(marqueeStart.x, x);
      const top = Math.min(marqueeStart.y, y);
      const w = Math.abs(x - marqueeStart.x);
      const h = Math.abs(y - marqueeStart.y);
      marqueeEl.style.left = `${left}px`;
      marqueeEl.style.top = `${top}px`;
      marqueeEl.style.width = `${w}px`;
      marqueeEl.style.height = `${h}px`;
      return;
    }

    // Live CPU BVH raycast normal pin on hover when BVH mode is enabled.
    if (bvhMode && e.buttons === 0) {
      const t0 = performance.now();
      const ray = camera.screenPointToRay(x, y, rect.width, rect.height);
      const hits = scene.raycast(ray);
      const ms = performance.now() - t0;
      if (hits.length > 0) {
        const hit = hits[0];
        normalPin.visible = true;
        normalPin.position.set(
          hit.point[0] + hit.normal[0] * 0.65,
          hit.point[1] + hit.normal[1] * 0.65,
          hit.point[2] + hit.normal[2] * 0.65,
        );
        normalPin.lookAt([
          hit.point[0] + hit.normal[0] * 2.0,
          hit.point[1] + hit.normal[1] * 2.0,
          hit.point[2] + hit.normal[2] * 2.0,
        ]);
        lastSummary = formatCpuBvhHit(
          i18n.getLocale(),
          ms,
          hit.nodeId,
          hit.triangleIndex,
          hit.normal,
        );
        onTelemetry(lastSummary);
      } else {
        normalPin.visible = false;
      }
    }
  });

  window.addEventListener('pointerup', async (e) => {
    if (!isActive) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (marqueeStart) {
      const left = Math.min(marqueeStart.x, x);
      const top = Math.min(marqueeStart.y, y);
      const w = Math.abs(x - marqueeStart.x);
      const h = Math.abs(y - marqueeStart.y);
      marqueeStart = null;
      marqueeEl.style.display = 'none';
      controls.enabled = true;

      if (w >= 4 && h >= 4) {
        const t0 = performance.now();
        const ids = await renderer.pickRect(left, top, w, h, camera);
        const ms = performance.now() - t0;
        selected.clear();
        for (const item of ids) {
          if (item.nodeId === pool.id) {
            selected.add(item.instanceId);
          }
        }
        applySelectionColors([1.0, 0.15, 0.72]);
        lastSummary = formatGpuPickRect(i18n.getLocale(), ms, selected.size, ids.length);
        onTelemetry(lastSummary);
      }
      downPos = null;
      return;
    }

    // Treat tiny pointer clicks (< 5px drag) as a single-pixel O(1) GPU pick.
    if (downPos && Math.hypot(x - downPos.x, y - downPos.y) < 5) {
      const t0 = performance.now();
      const hit = await renderer.pick(x, y, camera);
      const ms = performance.now() - t0;
      if (hit) {
        selected.clear();
        if (hit.nodeId === pool.id) {
          selected.add(hit.instanceId);
          applySelectionColors([1.0, 0.78, 0.12]);
        }
        hitDot.visible = true;
        hitDot.position.set(hit.worldPosition[0], hit.worldPosition[1], hit.worldPosition[2]);
        lastSummary = formatGpuPickHit(
          i18n.getLocale(),
          ms,
          hit.nodeId,
          hit.instanceId,
          hit.worldPosition,
        );
      } else {
        hitDot.visible = false;
        lastSummary = formatGpuPickNull(i18n.getLocale(), ms);
      }
      onTelemetry(lastSummary);
    }
    downPos = null;
  });

  return {
    scene,
    camera,
    controls,
    setActive(active: boolean) {
      isActive = active;
      controls.enabled = active;
      if (!active) {
        marqueeEl.style.display = 'none';
        marqueeStart = null;
      }
    },
    setBvhMode(enabled: boolean) {
      bvhMode = enabled;
      if (!enabled) normalPin.visible = false;
    },
    clearSelection() {
      selected.clear();
      hitDot.visible = false;
      applySelectionColors([1, 1, 1]);
      lastSummary = i18n.t('pickingCleared');
      onTelemetry(lastSummary);
    },
    update(dt: number, elapsed: number) {
      heroTorus.rotation.set(elapsed * 0.25, elapsed * 0.4, 0);
      controls.update(dt);
    },
    getLastSummary() {
      return lastSummary;
    },
  };
}
