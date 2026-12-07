/**
 * Interactive Playground entry point orchestrating all `gpujs` showcase demos:
 * 1. **Demo 0 — Reverse-Z Hierarchy**: Parent-child transform propagation across a `0.05..50,000` depth range.
 * 2. **Demo 1 — PBR, HDR IBL & glTF 2.0**: 4×5 metallic/roughness sphere grid, live environment controls,
 *    `OrbitControls`, and drag-and-drop / one-click `.glb` and `.hdr` loading directly in Rust.
 * 3. **Demo 2 — 100k Dynamic PBR Instancing**: Zero-copy WASM TRS updates, GPU frustum culling telemetry,
 *    Freeze-Frustum visual inspection, and live `reserve()` capacity doubling stress test.
 * 4. **Demo 3 — Benchmark Arena**: Apples-to-apples FPS, 1% low FPS, CPU frame time, and live sparkline
 *    comparison between `gpujs` (WebGPU), Three.js (WebGL), and Three.js (WebGPU).
 * 5. **Demo 4 — Dual Picking (100k GPU + BVH)**: O(1) GPU ID-Buffer click `pick()`, Shift+Drag `pickRect()`
 *    marquee selection on 100k cubes, and CPU SAH BVH `scene.raycast()` surface normal indicator.
 * 6. **Demo 5 — Custom WGSL (Raw + PBR Hook)**: Raw WGSL Fresnel hologram, PBR-Hook animated vertex wave
 *    with displaced Reverse-Z PCF shadows, and non-destructive `SHADER_COMPILATION_ERROR` recovery.
 */
import {
  BasicMaterial,
  BoxGeometry,
  DirectionalLight,
  GpuJsError,
  Mesh,
  ObjectNode,
  OrbitControls,
  PbrMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SphereGeometry,
  SpotLight,
  type ToneMappingMode,
  TorusGeometry,
  WebGPURenderer,
} from 'gpujs';

import { createCustomWgslDemo } from './demos/custom-wgsl-demo.js';
import { createInstancing100kDemo } from './demos/instancing-100k.js';
import { createPickingDemo } from './demos/picking-demo.js';
import { type BenchmarkEngineMode, ThreeBenchmarkRunner } from './demos/three-benchmark.js';
import {
  createI18n,
  formatBenchStatus,
  formatBenchTelemetry,
  formatHdrReady,
  formatInstancingTelemetry,
  formatLoadFailed,
  formatLoadedGlb,
  formatLoadingAsset,
  formatReserveSuccess,
  formatStats,
  formatThreeStats,
} from './i18n.js';

const i18n = createI18n(typeof localStorage !== 'undefined' ? localStorage : null);

/** Reference Khronos glTF 2.0 PBR model used for the one-click "Load DamagedHelmet" button. */
const HELMET_URL =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb';

/** Initializes the `gpujs` renderer, constructs all demo scenes, wires UI controls, and starts the loop. */
async function bootstrap() {
  i18n.applyToDocument(document);

  const btnLang = document.getElementById('btn-lang') as HTMLButtonElement;
  const gpuCanvas = document.getElementById('canvas') as HTMLCanvasElement;
  const threeHost = document.getElementById('three-host') as HTMLDivElement;
  const marqueeBox = document.getElementById('marquee-box') as HTMLDivElement;
  const statsEl = document.getElementById('stats')!;
  const statusHint = document.getElementById('status-hint')!;
  const telemetryBox = document.getElementById('telemetry-box')!;
  const benchTelemetry = document.getElementById('bench-telemetry')!;
  const pickingTelemetry = document.getElementById('picking-telemetry')!;
  const shaderDiag = document.getElementById('shader-diag')!;
  const sparkline = document.getElementById('sparkline') as HTMLCanvasElement;
  const sparkCtx = sparkline.getContext('2d')!;

  const demoSelect = document.getElementById('demo-select') as HTMLSelectElement;
  const secPbr = document.getElementById('sec-pbr')!;
  const secInst = document.getElementById('sec-instancing')!;
  const secBench = document.getElementById('sec-benchmark')!;
  const secPicking = document.getElementById('sec-picking')!;
  const secCustomWgsl = document.getElementById('sec-custom-wgsl')!;

  const toggleBvh = document.getElementById('toggle-bvh') as HTMLInputElement;
  const btnClearPick = document.getElementById('btn-clear-pick') as HTMLButtonElement;
  const waveAmpSlider = document.getElementById('wave-amp-slider') as HTMLInputElement;
  const btnBrokenWgsl = document.getElementById('btn-broken-wgsl') as HTMLButtonElement;

  const bgSelect = document.getElementById('bg-select') as HTMLSelectElement;
  const toggleShadows = document.getElementById('toggle-shadows') as HTMLInputElement;
  const blurSlider = document.getElementById('blur-slider') as HTMLInputElement;
  const envSlider = document.getElementById('env-slider') as HTMLInputElement;
  const btnHelmet = document.getElementById('btn-helmet') as HTMLButtonElement;
  const btnFile = document.getElementById('btn-file') as HTMLButtonElement;
  const fileInput = document.getElementById('file-input') as HTMLInputElement;

  const msaaSelect = document.getElementById('msaa-select') as HTMLSelectElement;
  const tonemapSelect = document.getElementById('tonemap-select') as HTMLSelectElement;
  const exposureSlider = document.getElementById('exposure-slider') as HTMLInputElement;
  const toggleBloom = document.getElementById('toggle-bloom') as HTMLInputElement;
  const bloomSlider = document.getElementById('bloom-slider') as HTMLInputElement;

  const instCountSelect = document.getElementById('inst-count') as HTMLSelectElement;
  const toggleCulling = document.getElementById('toggle-culling') as HTMLInputElement;
  const toggleFreeze = document.getElementById('toggle-freeze') as HTMLInputElement;
  const btnReserve = document.getElementById('btn-reserve') as HTMLButtonElement;

  const benchEngineSelect = document.getElementById('bench-engine') as HTMLSelectElement;
  const benchCountSelect = document.getElementById('bench-count') as HTMLSelectElement;

  const renderer = await WebGPURenderer.create(gpuCanvas, {
    autoResize: true,
    maxDevicePixelRatio: 2,
  });
  renderer.onDeviceLost((err) => showError(err));

  // --- Demo 0: Reverse-Z Hierarchy ---
  const hierarchyScene = new Scene();
  const hierarchyCamera = new PerspectiveCamera(50, gpuCanvas.width / gpuCanvas.height, 0.05, 50_000);
  hierarchyCamera.position.set(0, 1.8, 5.5);
  hierarchyCamera.lookAt([0, 0, 0]);
  const rootCube = new Mesh(
    BoxGeometry.create(1.5, 1.5, 1.5),
    new BasicMaterial({ color: [0.24, 0.56, 0.96, 1.0] }),
  );
  const childOrbit = new Mesh(
    TorusGeometry.create(0.42, 0.14, 16, 32),
    new BasicMaterial({ color: [0.98, 0.44, 0.28, 1.0] }),
  );
  childOrbit.position.set(1.85, 0.35, 0);
  rootCube.add(childOrbit);
  hierarchyScene.add(rootCube);

  // --- Demo 1: PBR, Reverse-Z PCF Soft Shadows, HDR Bloom & glTF ---
  const pbrScene = new Scene();
  const pbrCamera = new PerspectiveCamera(45, gpuCanvas.width / gpuCanvas.height, 0.05, 50_000);
  pbrCamera.position.set(0, 1.4, 9.6);
  pbrCamera.lookAt([0, -0.35, 0]);
  const pbrControls = new OrbitControls(pbrCamera, gpuCanvas, {
    target: [0, -0.35, 0],
    enabled: true,
    minDistance: 2.2,
    maxDistance: 45,
  });
  const keySun = new DirectionalLight({
    direction: [0.55, 0.85, 0.45],
    color: [1.0, 0.96, 0.9],
    intensity: 2.6,
    castShadow: true,
    shadowMapSize: 2048,
    shadowBounds: { left: -10, right: 10, bottom: -10, top: 10, near: 0.5, far: 40 },
    depthBias: 0.0005,
    normalBias: 1.5,
  });
  pbrScene.add(
    keySun,
    new PointLight({ position: [-4.5, -1.5, 4.0], color: [0.25, 0.78, 1.0], intensity: 16, range: 18 }),
    new SpotLight({
      position: [4.5, 3.0, 5.0],
      direction: [-0.5, -0.35, -0.75],
      color: [1.0, 0.52, 0.28],
      intensity: 22,
      range: 22,
    }),
  );

  // Ground shadow receiver plane underneath the PBR spheres and loaded glTF models.
  const groundPlane = new Mesh(
    PlaneGeometry.create(24, 24, 1, 1),
    new PbrMaterial({
      baseColor: [0.68, 0.71, 0.76, 1.0],
      metallic: 0.05,
      roughness: 0.82,
      cullMode: 'none',
    }),
  );
  groundPlane.position.set(0, -2.55, 0);
  groundPlane.rotation.set(-Math.PI * 0.5, 0, 0);
  groundPlane.castShadow = false;
  groundPlane.receiveShadow = true;
  pbrScene.add(groundPlane);

  // 4 rows (metallic 0 -> 1) x 5 columns (roughness 0.08 -> 1.0) golden PBR calibration grid
  // plus a bright HDR emissive core orb to showcase physical Mipmap Bloom & AgX/ACES curves.
  const pbrShowcaseGroup = new ObjectNode();
  const sphereGeo = SphereGeometry.create(0.52, 32, 24);
  for (let row = 0; row < 4; row++) {
    const metallic = row / 3;
    for (let col = 0; col < 5; col++) {
      const roughness = 0.08 + (col / 4) * 0.92;
      const mat = new PbrMaterial({ baseColor: [0.92, 0.72, 0.34, 1.0], metallic, roughness });
      const sphere = new Mesh(sphereGeo, mat);
      sphere.position.set((col - 2) * 1.4, (row - 1.2) * 1.35, 0);
      pbrShowcaseGroup.add(sphere);
    }
  }
  const emissiveOrb = new Mesh(
    SphereGeometry.create(0.45, 24, 16),
    new PbrMaterial({
      baseColor: [0.1, 0.1, 0.1, 1.0],
      emissive: [6.0, 2.2, 0.5],
      metallic: 0.0,
      roughness: 0.25,
    }),
  );
  emissiveOrb.position.set(4.1, 0.35, 0.6);
  emissiveOrb.receiveShadow = false;
  pbrShowcaseGroup.add(emissiveOrb);
  pbrScene.add(pbrShowcaseGroup);
  let loadedModel: ObjectNode | null = null;

  // --- Demo 2 & Demo 3 (gpujs side): 100k Dynamic PBR Instancing ---
  const initialAspect = gpuCanvas.width / Math.max(gpuCanvas.height, 1);
  const instancingDemo = createInstancing100kDemo(renderer, initialAspect, 100_000);

  // --- Demo 4: Dual Picking (100k GPU ID-Buffer + CPU SAH BVH) ---
  const pickingDemo = createPickingDemo(
    renderer,
    gpuCanvas,
    marqueeBox,
    (summary) => {
      pickingTelemetry.textContent = summary;
    },
    initialAspect,
    i18n,
  );

  // --- Demo 5: Dual-Mode Custom WGSL (Raw Hologram + PBR Hook Animated Wave) ---
  const customWgslDemo = await createCustomWgslDemo(renderer, gpuCanvas, initialAspect, i18n);

  let threeRunner: ThreeBenchmarkRunner | null = null;
  let activeBenchEngine: BenchmarkEngineMode = 'gpujs';
  const fpsHistory: number[] = [];

  /** Appends an FPS sample (capped at 120 FPS) and redraws the 90-sample benchmark sparkline. */
  const drawSparkline = (fps: number) => {
    fpsHistory.push(Math.min(fps, 120));
    if (fpsHistory.length > 90) fpsHistory.shift();
    const w = sparkline.width;
    const h = sparkline.height;
    sparkCtx.clearRect(0, 0, w, h);
    // Horizontal 60 FPS midpoint reference guideline.
    sparkCtx.strokeStyle = 'rgba(255,255,255,0.12)';
    sparkCtx.beginPath();
    sparkCtx.moveTo(0, h * 0.5);
    sparkCtx.lineTo(w, h * 0.5);
    sparkCtx.stroke();

    if (fpsHistory.length < 2) return;
    sparkCtx.strokeStyle = activeBenchEngine === 'gpujs' ? '#3fb950' : '#f0883e';
    sparkCtx.lineWidth = 1.75;
    sparkCtx.beginPath();
    for (let i = 0; i < fpsHistory.length; i++) {
      const x = (i / 89) * w;
      const y = h - (fpsHistory[i] / 120) * (h - 6) - 3;
      if (i === 0) sparkCtx.moveTo(x, y);
      else sparkCtx.lineTo(x, y);
    }
    sparkCtx.stroke();
  };

  /** Tears down any running Three.js benchmark instance and restores the primary `gpujs` canvas. */
  const stopThreeRunner = () => {
    if (threeRunner) {
      threeRunner.stop();
      threeRunner = null;
    }
    threeHost.innerHTML = '';
    threeHost.style.display = 'none';
    gpuCanvas.style.display = 'block';
  };

  /**
   * Switches Benchmark Arena between `gpujs`, Three.js WebGL, and Three.js WebGPU.
   * Each Three.js run receives a freshly created `<canvas>` inside `#three-host` so WebGL and
   * WebGPU contexts never collide on the same DOM canvas element.
   */
  const applyBenchmarkMode = async () => {
    const mode = benchEngineSelect.value as BenchmarkEngineMode;
    const count = parseInt(benchCountSelect.value, 10);
    activeBenchEngine = mode;
    fpsHistory.length = 0;

    if (demoSelect.value !== 'benchmark' || mode === 'gpujs') {
      stopThreeRunner();
      if (demoSelect.value === 'benchmark') {
        instancingDemo.setFreezeFrustum(false);
        instancingDemo.setGpuCulling(true);
        instancingDemo.setInstanceCount(count);
        statusHint.textContent = formatBenchStatus(i18n.getLocale(), i18n.t('engineGpujs'), count);
      }
      return;
    }

    stopThreeRunner();
    gpuCanvas.style.display = 'none';
    threeHost.style.display = 'block';
    const freshCanvas = document.createElement('canvas');
    threeHost.appendChild(freshCanvas);
    threeRunner = new ThreeBenchmarkRunner(freshCanvas);
    statusHint.textContent = formatBenchStatus(i18n.getLocale(), mode, count, true);
    try {
      await threeRunner.start(mode, count, (m) => {
        statsEl.textContent = formatThreeStats(
          i18n.getLocale(),
          m.fps,
          m.onePercentLowFps,
          m.engineLabel,
        );
        benchTelemetry.textContent = formatBenchTelemetry(
          i18n.getLocale(),
          m.engineLabel,
          m.fps,
          m.onePercentLowFps,
          m.cpuMs,
          m.instanceCount,
        );
        drawSparkline(m.fps);
      });
      statusHint.textContent = formatBenchStatus(i18n.getLocale(), mode, count);
    } catch (err) {
      statusHint.textContent = formatLoadFailed(
        i18n.getLocale(),
        'THREE_INIT_ERROR',
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  /** Shows the control panel for the active demo and resets cross-demo state (e.g. Freeze Frustum). */
  const syncDemoSections = () => {
    const demo = demoSelect.value;
    secPbr.classList.toggle('active', demo === 'pbr');
    secInst.classList.toggle('active', demo === 'instancing');
    secBench.classList.toggle('active', demo === 'benchmark');
    secPicking.classList.toggle('active', demo === 'picking');
    secCustomWgsl.classList.toggle('active', demo === 'custom-wgsl');

    pbrControls.enabled = demo === 'pbr';
    pickingDemo.setActive(demo === 'picking');
    customWgslDemo.setActive(demo === 'custom-wgsl');

    if (demo !== 'benchmark') {
      stopThreeRunner();
    }
    if (demo === 'instancing') {
      instancingDemo.setInstanceCount(parseInt(instCountSelect.value, 10));
      instancingDemo.setGpuCulling(toggleCulling.checked);
      instancingDemo.setFreezeFrustum(toggleFreeze.checked);
      statusHint.textContent = i18n.t('hintInstancing');
    } else if (demo === 'benchmark') {
      void applyBenchmarkMode();
    } else if (demo === 'picking') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintPicking');
    } else if (demo === 'custom-wgsl') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintCustomWgsl');
    } else if (demo === 'pbr') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintPbr');
    } else {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintHierarchy');
    }
  };

  btnLang.addEventListener('click', () => {
    i18n.toggle();
    i18n.applyToDocument(document);
    // Refresh active demo hint & force immediate live telemetry re-render on next frame.
    const demo = demoSelect.value;
    if (demo === 'instancing') statusHint.textContent = i18n.t('hintInstancing');
    else if (demo === 'picking') statusHint.textContent = i18n.t('hintPicking');
    else if (demo === 'custom-wgsl') statusHint.textContent = i18n.t('hintCustomWgsl');
    else if (demo === 'pbr') statusHint.textContent = i18n.t('hintPbr');
    else if (demo === 'hierarchy') statusHint.textContent = i18n.t('hintHierarchy');
    else if (demo === 'benchmark') {
      const count = parseInt(benchCountSelect.value, 10);
      const label = activeBenchEngine === 'gpujs' ? i18n.t('engineGpujs') : activeBenchEngine;
      statusHint.textContent = formatBenchStatus(i18n.getLocale(), label, count);
    }
    uiTimer = 1;
  });

  toggleBvh.addEventListener('change', () => {
    pickingDemo.setBvhMode(toggleBvh.checked);
  });
  btnClearPick.addEventListener('click', () => {
    pickingDemo.clearSelection();
  });
  waveAmpSlider.addEventListener('input', () => {
    customWgslDemo.setWaveAmplitude(parseFloat(waveAmpSlider.value));
  });
  btnBrokenWgsl.addEventListener('click', async () => {
    shaderDiag.textContent = i18n.t('shaderDiagValidating');
    shaderDiag.textContent = await customWgslDemo.testBrokenShaderError();
  });

  demoSelect.addEventListener('change', syncDemoSections);
  instCountSelect.addEventListener('change', () => {
    instancingDemo.setInstanceCount(parseInt(instCountSelect.value, 10));
  });
  toggleCulling.addEventListener('change', () => {
    instancingDemo.setGpuCulling(toggleCulling.checked);
  });
  toggleFreeze.addEventListener('change', () => {
    instancingDemo.setFreezeFrustum(toggleFreeze.checked);
  });
  btnReserve.addEventListener('click', () => {
    const newCap = instancingDemo.stressReserve200k();
    statusHint.textContent = formatReserveSuccess(i18n.getLocale(), newCap);
  });
  benchEngineSelect.addEventListener('change', () => void applyBenchmarkMode());
  benchCountSelect.addEventListener('change', () => void applyBenchmarkMode());

  const applyPostControls = () => {
    renderer.setMsaa(parseInt(msaaSelect.value, 10) >= 4 ? 4 : 1);
    renderer.setToneMapping(tonemapSelect.value as ToneMappingMode);
    renderer.setExposure(parseFloat(exposureSlider.value));
    renderer.setBloom({
      enabled: toggleBloom.checked,
      intensity: parseFloat(bloomSlider.value),
    });
    keySun.castShadow = toggleShadows.checked;
  };
  msaaSelect.addEventListener('change', applyPostControls);
  tonemapSelect.addEventListener('change', applyPostControls);
  exposureSlider.addEventListener('input', applyPostControls);
  toggleBloom.addEventListener('change', applyPostControls);
  bloomSlider.addEventListener('input', applyPostControls);
  toggleShadows.addEventListener('change', applyPostControls);
  applyPostControls();

  const applyEnvControls = () => {
    const blur = parseFloat(blurSlider.value);
    const envI = parseFloat(envSlider.value);
    const bgMode = bgSelect.value;
    const bg =
      bgMode === 'skybox'
        ? { type: 'skybox' as const, blur, intensity: 0.9 }
        : bgMode === 'transparent'
          ? ('transparent' as const)
          : ([0.06, 0.07, 0.1, 1.0] as [number, number, number, number]);
    pbrScene.background = bg;
    pbrScene.environmentIntensity = envI;
    hierarchyScene.background = bg;
  };
  bgSelect.addEventListener('change', applyEnvControls);
  blurSlider.addEventListener('input', applyEnvControls);
  envSlider.addEventListener('input', applyEnvControls);
  applyEnvControls();

  /** Loads a `.glb` URL or local `ArrayBuffer` into `pbrScene`, disposing any previously imported model. */
  const loadGlbSource = async (source: string | ArrayBuffer, label: string) => {
    statusHint.textContent = formatLoadingAsset(i18n.getLocale(), label);
    try {
      const root = await pbrScene.loadGLB(source);
      if (loadedModel) {
        pbrScene.remove(loadedModel);
        loadedModel.dispose();
      }
      pbrShowcaseGroup.visible = false;
      loadedModel = root;
      loadedModel.scale.set(1.85, 1.85, 1.85);
      loadedModel.position.set(0, -0.35, 0);
      pbrCamera.position.set(0, 0.95, 5.8);
      pbrControls.setTarget(0, -0.55, 0);
      pbrControls.syncFromCamera();
      demoSelect.value = 'pbr';
      syncDemoSections();
      statusHint.textContent = formatLoadedGlb(i18n.getLocale(), label);
    } catch (err) {
      const e = GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
      statusHint.textContent = formatLoadFailed(i18n.getLocale(), e.code, e.message);
    }
  };

  btnHelmet.addEventListener('click', () => void loadGlbSource(HELMET_URL, 'DamagedHelmet.glb'));
  btnFile.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith('.hdr')) {
      await pbrScene.setEnvironmentHDR(buf);
      statusHint.textContent = formatHdrReady(i18n.getLocale(), file.name);
    } else {
      await loadGlbSource(buf, file.name);
    }
  });

  // Enable drag-and-drop for local `.hdr` environments and `.glb` models anywhere on the viewport.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith('.hdr')) {
      await pbrScene.setEnvironmentHDR(buf);
      statusHint.textContent = formatHdrReady(i18n.getLocale(), file.name);
    } else if (file.name.toLowerCase().endsWith('.glb')) {
      await loadGlbSource(buf, file.name);
    }
  });

  let uiTimer = 0;
  /** Rolling 120-frame delta history (ms) used to compute `gpujs` 1% low FPS symmetrically with Three.js. */
  const gpuFrameTimes: number[] = [];

  renderer.setAnimationLoop((dt, elapsed) => {
    const demo = demoSelect.value;
    // Pause `gpujs` rendering while Three.js owns the Benchmark Arena viewport.
    if (demo === 'benchmark' && activeBenchEngine !== 'gpujs') {
      return;
    }

    if (demo === 'instancing' || demo === 'benchmark') {
      instancingDemo.update(dt, elapsed);
      renderer.render(instancingDemo.scene, instancingDemo.camera);
    } else if (demo === 'picking') {
      pickingDemo.update(dt, elapsed);
      renderer.render(pickingDemo.scene, pickingDemo.camera);
    } else if (demo === 'custom-wgsl') {
      customWgslDemo.update(dt, elapsed);
      renderer.render(customWgslDemo.scene, customWgslDemo.camera);
    } else if (demo === 'pbr') {
      pbrScene.environmentRotation = elapsed * 0.18;
      if (loadedModel) loadedModel.rotation.y = elapsed * 0.55;
      else pbrShowcaseGroup.rotation.y = Math.sin(elapsed * 0.4) * 0.25;
      pbrControls.update(dt);
      renderer.render(pbrScene, pbrCamera);
    } else {
      rootCube.rotation.set(elapsed * 0.45, elapsed * 0.85, 0);
      childOrbit.rotation.x = elapsed * 1.5;
      renderer.render(hierarchyScene, hierarchyCamera);
    }

    const frameMs = dt * 1000;
    if (frameMs > 0.1 && frameMs < 500) {
      gpuFrameTimes.push(frameMs);
      if (gpuFrameTimes.length > 120) gpuFrameTimes.shift();
    }

    // Throttle DOM telemetry updates to ~3 Hz (every 350ms) to avoid layout/paint overhead during benchmarks.
    uiTimer += dt;
    if (uiTimer >= 0.35) {
      uiTimer = 0;
      const st = renderer.getFrameStats();
      const loc = i18n.getLocale();
      statsEl.textContent = formatStats(
        loc,
        st.fps,
        renderer.pixelWidth,
        renderer.pixelHeight,
        st.drawCalls,
      );

      if (demo === 'instancing') {
        telemetryBox.innerHTML = formatInstancingTelemetry(
          loc,
          st.totalInstances,
          st.visibleInstances,
          st.culledRatio * 100,
          st.drawCalls,
          st.cpuFrameTimeMs,
        );
      } else if (demo === 'benchmark' && activeBenchEngine === 'gpujs') {
        // Compute 1% low FPS identically to `ThreeBenchmarkRunner` (99th-percentile slowest frame delta).
        const sorted = [...gpuFrameTimes].sort((a, b) => b - a);
        const lowIdx = Math.max(0, Math.floor(sorted.length * 0.01));
        const onePctLow = 1000 / Math.max(sorted[lowIdx] ?? 16.6, 0.1);
        benchTelemetry.textContent = formatBenchTelemetry(
          loc,
          i18n.t('engineGpujs'),
          st.fps,
          onePctLow,
          st.cpuFrameTimeMs,
          st.totalInstances,
          st.visibleInstances,
        );
        drawSparkline(st.fps);
      }
    }
  });
}

/** Displays a full-screen fallback banner populated with the structured {@link GpuJsError} code and message. */
function showError(err: unknown) {
  i18n.applyToDocument(document);
  const banner = document.getElementById('error-banner')!;
  const msgEl = document.getElementById('error-message')!;
  const codeEl = document.getElementById('error-code')!;
  const gpuErr = GpuJsError.fromUnknown(err, 'WEBGPU_UNAVAILABLE');
  msgEl.textContent = gpuErr.message;
  codeEl.textContent = `${i18n.t('errorCodePrefix')}: ${gpuErr.code}`;
  banner.style.display = 'flex';
}

bootstrap().catch(showError);
