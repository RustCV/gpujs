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

export interface ShadowsBloomDemo {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  setActive(active: boolean): void;
  setShadowsEnabled(enabled: boolean): void;
  setOrbitAnimated(animated: boolean): void;
  update(dt: number, elapsed: number): void;
}

/**
 * Demo 6 — Reverse-Z PCF Soft Shadows, 6-Level Karis Bloom & ACES/AgX Tone Mapping.
 * Mirrors `mojing-native/examples/shadows_and_bloom.rs` in live WebGPU/WebGL2:
 * a brushed obsidian-and-gold studio with orbiting HDR emissive orbs casting dynamic
 * Reverse-Z directional soft shadows across a matte receiver floor.
 */
export function createShadowsBloomDemo(canvas: HTMLCanvasElement): ShadowsBloomDemo {
  const scene = new Scene();
  scene.background = [0.03, 0.04, 0.065, 1.0];
  scene.environmentIntensity = 0.55;

  const camera = new PerspectiveCamera(45, canvas.width / Math.max(1, canvas.height), 0.05, 50_000);
  camera.position.set(0, 4.4, 9.6);
  camera.lookAt([0, 0.55, 0]);

  const controls = new OrbitControls(camera, canvas, {
    target: [0, 0.55, 0],
    enabled: false,
    minDistance: 3.0,
    maxDistance: 32,
  });

  // Directional key sun with Reverse-Z PCF soft shadows
  const keySun = new DirectionalLight({
    direction: [0.52, 0.86, 0.42],
    color: [1.0, 0.95, 0.88],
    intensity: 2.8,
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -9, right: 9, bottom: -9, top: 9, near: 0.5, far: 36 },
    depthBias: 0.0005,
    normalBias: 1.4,
  });
  scene.add(keySun);

  const warmPoint = new PointLight({
    position: [3.0, 2.2, 0.0],
    color: [1.0, 0.62, 0.16],
    intensity: 14.0,
    range: 18.0,
  });
  const cyanPoint = new PointLight({
    position: [-3.0, 1.8, 0.0],
    color: [0.22, 0.74, 1.0],
    intensity: 14.0,
    range: 18.0,
  });
  scene.add(warmPoint, cyanPoint);

  // Matte slate shadow-receiving floor
  const floor = new Mesh(
    PlaneGeometry.create(24, 24),
    new PbrMaterial({
      baseColor: [0.16, 0.18, 0.23, 1.0],
      metallic: 0.08,
      roughness: 0.78,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.2;
  floor.castShadow = false;
  floor.receiveShadow = true;
  scene.add(floor);

  // Central brushed-gold sculptural torus & obsidian plinth
  const plinth = new Mesh(
    BoxGeometry.create(2.6, 0.45, 2.6),
    new PbrMaterial({
      baseColor: [0.1, 0.12, 0.17, 1.0],
      metallic: 0.35,
      roughness: 0.42,
    }),
  );
  plinth.position.set(0, -0.975, 0);
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  scene.add(plinth);

  const centerTorus = new Mesh(
    TorusGeometry.create(1.05, 0.34, 28, 64),
    new PbrMaterial({
      baseColor: [0.95, 0.72, 0.28, 1.0],
      metallic: 0.92,
      roughness: 0.18,
    }),
  );
  centerTorus.position.set(0, 0.95, 0);
  centerTorus.castShadow = true;
  centerTorus.receiveShadow = true;
  scene.add(centerTorus);

  // Flanking metallic/ceramic columns to highlight soft shadow penumbras
  const pillarGeo = BoxGeometry.create(0.75, 2.6, 0.75);
  const pillarMat = new PbrMaterial({
    baseColor: [0.76, 0.79, 0.85, 1.0],
    metallic: 0.18,
    roughness: 0.35,
  });
  const pillarPositions: Array<[number, number, number]> = [
    [-3.2, 0.1, -2.2],
    [3.2, 0.1, -2.2],
    [-3.6, 0.1, 1.8],
    [3.6, 0.1, 1.8],
  ];
  for (const [x, y, z] of pillarPositions) {
    const pillar = new Mesh(pillarGeo, pillarMat);
    pillar.position.set(x, y, z);
    pillar.castShadow = true;
    pillar.receiveShadow = true;
    scene.add(pillar);
  }

  // Orbiting HDR emissive orbs (emissive > 1.0 drives 6-level Karis Bloom)
  const orbGeo = SphereGeometry.create(0.38, 32, 24);
  const amberOrb = new Mesh(
    orbGeo,
    new PbrMaterial({
      baseColor: [1.0, 0.72, 0.25, 1.0],
      metallic: 0.1,
      roughness: 0.15,
      emissive: [4.8, 2.5, 0.45],
    }),
  );
  amberOrb.castShadow = true;

  const cyanOrb = new Mesh(
    orbGeo,
    new PbrMaterial({
      baseColor: [0.3, 0.82, 1.0, 1.0],
      metallic: 0.1,
      roughness: 0.15,
      emissive: [0.45, 3.0, 5.2],
    }),
  );
  cyanOrb.castShadow = true;
  scene.add(amberOrb, cyanOrb);

  let orbitAnimated = true;
  let simTime = 0;

  return {
    scene,
    camera,
    setActive(active: boolean) {
      controls.enabled = active;
    },
    setShadowsEnabled(enabled: boolean) {
      keySun.castShadow = enabled;
    },
    setOrbitAnimated(animated: boolean) {
      orbitAnimated = animated;
    },
    update(dt: number, _elapsed: number) {
      if (orbitAnimated) {
        simTime += dt;
      }
      centerTorus.rotation.set(simTime * 0.45, simTime * 0.75, 0);

      const ax = Math.cos(simTime * 1.15) * 2.9;
      const az = Math.sin(simTime * 1.15) * 2.9;
      const ay = 1.45 + Math.sin(simTime * 2.3) * 0.45;
      amberOrb.position.set(ax, ay, az);
      warmPoint.position.set(ax, ay, az);

      const cx = Math.cos(simTime * 1.15 + Math.PI) * 2.9;
      const cz = Math.sin(simTime * 1.15 + Math.PI) * 2.9;
      const cy = 1.45 + Math.cos(simTime * 2.3) * 0.45;
      cyanOrb.position.set(cx, cy, cz);
      cyanPoint.position.set(cx, cy, cz);

      controls.update(dt);
    },
  };
}
