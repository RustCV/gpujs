import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SphereGeometry,
  TorusGeometry,
} from '@gpujs-org/core';

export interface OffscreenPngDemo {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  setActive(active: boolean): void;
  setTurntable(enabled: boolean): void;
  update(dt: number, elapsed: number): void;
}

/**
 * Demo 7 — Pure Headless / Offscreen PNG Export Studio.
 * Mirrors `mojing-native/examples/headless_png.rs` with a brushed-gold metallic centerpiece,
 * obsidian pedestal, copper accent ring, and interactive one-click high-resolution PNG export.
 */
export function createOffscreenPngDemo(canvas: HTMLCanvasElement): OffscreenPngDemo {
  const scene = new Scene();
  scene.background = [0.032, 0.043, 0.068, 1.0];
  scene.environmentIntensity = 0.85;

  const camera = new PerspectiveCamera(42, canvas.width / Math.max(1, canvas.height), 0.05, 50_000);
  camera.position.set(0, 2.2, 5.8);
  camera.lookAt([0, 0.35, 0]);

  const controls = new OrbitControls(camera, canvas, {
    target: [0, 0.35, 0],
    enabled: false,
    minDistance: 2.5,
    maxDistance: 24,
  });

  // Three-point studio lighting
  const keyLight = new DirectionalLight({
    direction: [0.58, 0.85, 0.45],
    color: [1.0, 0.96, 0.9],
    intensity: 3.1,
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -6, right: 6, bottom: -6, top: 6, near: 0.5, far: 24 },
    depthBias: 0.0004,
    normalBias: 1.2,
  });
  const rimLight = new PointLight({
    position: [-3.8, 2.8, -2.5],
    color: [0.22, 0.74, 0.97],
    intensity: 16.0,
    range: 16.0,
  });
  const fillLight = new PointLight({
    position: [3.5, 1.2, 3.0],
    color: [0.98, 0.65, 0.2],
    intensity: 9.0,
    range: 14.0,
  });
  scene.add(keyLight, rimLight, fillLight);

  // Studio cyclorama floor
  const floor = new Mesh(
    PlaneGeometry.create(20, 20),
    new PbrMaterial({
      baseColor: [0.11, 0.13, 0.18, 1.0],
      metallic: 0.12,
      roughness: 0.62,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.15;
  floor.castShadow = false;
  floor.receiveShadow = true;
  scene.add(floor);

  // Obsidian studio pedestal
  const pedestal = new Mesh(
    BoxGeometry.create(2.2, 0.32, 2.2),
    new PbrMaterial({
      baseColor: [0.08, 0.1, 0.14, 1.0],
      metallic: 0.45,
      roughness: 0.32,
    }),
  );
  pedestal.position.set(0, -0.99, 0);
  pedestal.castShadow = true;
  pedestal.receiveShadow = true;
  scene.add(pedestal);

  // Brushed-gold hero sphere (exact signature material from Mojing headless_png.rs)
  const heroSphere = new Mesh(
    SphereGeometry.create(1.05, 48, 32),
    new PbrMaterial({
      baseColor: [0.95, 0.72, 0.28, 1.0],
      metallic: 0.92,
      roughness: 0.18,
    }),
  );
  heroSphere.position.set(0, 0.38, 0);
  heroSphere.castShadow = true;
  heroSphere.receiveShadow = true;
  scene.add(heroSphere);

  // Tilted optical-cyan & molten-copper rings orbiting the hero sphere
  const outerRing = new Mesh(
    TorusGeometry.create(1.62, 0.06, 20, 64),
    new PbrMaterial({
      baseColor: [0.92, 0.38, 0.08, 1.0],
      metallic: 0.88,
      roughness: 0.22,
    }),
  );
  outerRing.position.set(0, 0.38, 0);
  outerRing.castShadow = true;

  const innerRing = new Mesh(
    TorusGeometry.create(1.34, 0.045, 20, 64),
    new PbrMaterial({
      baseColor: [0.22, 0.74, 0.97, 1.0],
      metallic: 0.65,
      roughness: 0.2,
      emissive: [0.25, 1.2, 2.1],
    }),
  );
  innerRing.position.set(0, 0.38, 0);
  scene.add(outerRing, innerRing);

  let turntable = true;
  let simTime = 0;

  return {
    scene,
    camera,
    setActive(active: boolean) {
      controls.enabled = active;
    },
    setTurntable(enabled: boolean) {
      turntable = enabled;
    },
    update(dt: number, _elapsed: number) {
      if (turntable) {
        simTime += dt;
      }
      outerRing.rotation.set(0.55 + Math.sin(simTime * 0.5) * 0.2, simTime * 0.6, 0.35);
      innerRing.rotation.set(-0.65, -simTime * 0.85, 0.45);
      controls.update(dt);
    },
  };
}
