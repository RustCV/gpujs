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
} from '@gpujs-org/core';

import {
  BENCHMARK_AUTORUN_SAMPLE_MS,
  BENCHMARK_AUTO_LOCK_MS,
  BENCHMARK_ENGINES,
  BENCHMARK_ENGINE_COLORS,
  BENCHMARK_WARMUP_MS,
  BenchmarkStore,
  computeFramePercentiles,
  engineDisplayName,
  exportBenchmarkMarkdown,
} from './demos/benchmark-store.js';
import { createCustomWgslDemo } from './demos/custom-wgsl-demo.js';
import { createInstancing100kDemo } from './demos/instancing-100k.js';
import { createOffscreenPngDemo } from './demos/offscreen-png-demo.js';
import { createPickingDemo } from './demos/picking-demo.js';
import { createShadowsBloomDemo } from './demos/shadows-bloom-demo.js';
import { type BenchmarkEngineMode, ThreeBenchmarkRunner } from './demos/three-benchmark.js';
import {
  HudCollapseState,
  LOCALE_STORAGE_KEY,
  MOBILE_HUD_BREAKPOINT_PX,
  createI18n,
  formatAutoRunDone,
  formatAutoRunProgress,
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
  parseBackendQueryParam,
  resolveBackTarget,
  resolveInitialLocale,
} from './i18n.js';

const i18n = createI18n(
  typeof localStorage !== 'undefined' ? localStorage : null,
  typeof window !== 'undefined' ? window.location.search : '',
);

/** Reference Khronos glTF 2.0 PBR model used for the one-click "Load DamagedHelmet" button. */
const HELMET_URL =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb';

/** Initializes the `gpujs` renderer, constructs all demo scenes, wires UI controls, and starts the loop. */
async function bootstrap() {
  const btnBack = document.getElementById('btn-back') as HTMLAnchorElement | null;
  if (btnBack) {
    const backTarget = resolveBackTarget({
      origin: window.location.origin,
      pathname: window.location.pathname,
      referrer: document.referrer,
    });
    btnBack.href = backTarget.href;
    btnBack.dataset.i18n = backTarget.kind === 'back' ? 'backPrevious' : 'backHome';
    btnBack.dataset.i18nTitle = backTarget.kind === 'back' ? 'backPreviousTitle' : 'backHomeTitle';
    btnBack.addEventListener('click', (e) => {
      // Preserve native Cmd/Ctrl/Shift/middle-click behavior for opening in a new tab.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (backTarget.canUseHistoryBack && window.history.length > 1) {
        e.preventDefault();
        window.history.back();
      }
    });
  }

  i18n.applyToDocument(document);

  const hudEl = document.getElementById('hud')!;
  const btnHudToggle = document.getElementById('btn-hud-toggle') as HTMLButtonElement | null;
  const statsCompactEl = document.getElementById('stats-compact');
  const hudCollapse = new HudCollapseState(window.innerWidth, MOBILE_HUD_BREAKPOINT_PX);
  const syncHudCollapseUi = () => {
    const collapsed = hudCollapse.collapsed;
    hudEl.classList.toggle('collapsed', collapsed);
    if (btnHudToggle) {
      btnHudToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btnHudToggle.textContent = collapsed ? i18n.t('hudControlsShow') : i18n.t('hudControlsHide');
    }
  };
  hudCollapse.onChange(syncHudCollapseUi);
  syncHudCollapseUi();

  btnHudToggle?.addEventListener('click', () => {
    hudCollapse.toggle();
  });
  window.addEventListener('resize', () => {
    hudCollapse.handleViewportResize(window.innerWidth);
  });

  const btnLang = document.getElementById('btn-lang') as HTMLButtonElement;
  const gpuCanvas = document.getElementById('canvas') as HTMLCanvasElement;
  // On mobile, tapping the 3D canvas while controls are expanded collapses the drawer immediately
  // so users can orbit and interact with the 3D scene unobstructed.
  gpuCanvas.addEventListener('pointerdown', () => {
    if (window.innerWidth <= MOBILE_HUD_BREAKPOINT_PX && !hudCollapse.collapsed) {
      hudCollapse.collapse();
    }
  });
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
  const secShadowsBloom = document.getElementById('sec-shadows-bloom')!;
  const secOffscreenPng = document.getElementById('sec-offscreen-png')!;
  const secPost = document.getElementById('sec-post')!;

  const toggleSbShadows = document.getElementById('toggle-sb-shadows') as HTMLInputElement;
  const toggleSbOrbit = document.getElementById('toggle-sb-orbit') as HTMLInputElement;
  const pngResSelect = document.getElementById('png-res-select') as HTMLSelectElement;
  const togglePngSpin = document.getElementById('toggle-png-spin') as HTMLInputElement;
  const btnExportPng = document.getElementById('btn-export-png') as HTMLButtonElement;
  const pngExportStatus = document.getElementById('png-export-status')!;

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
  const btnBenchAuto = document.getElementById('btn-bench-auto') as HTMLButtonElement;
  const btnBenchRerun = document.getElementById('btn-bench-rerun') as HTMLButtonElement;
  const btnBenchClear = document.getElementById('btn-bench-clear') as HTMLButtonElement;
  const btnBenchCopy = document.getElementById('btn-bench-copy') as HTMLButtonElement;
  const benchBoard = document.getElementById('bench-board') as HTMLDivElement;
  const benchBoardMeta = document.getElementById('bench-board-meta') as HTMLSpanElement;
  const benchBoardBody = document.getElementById('bench-board-body') as HTMLTableSectionElement;

  const sharedWasmMeta = document
    .querySelector<HTMLMetaElement>('meta[name="gpujs-wasm-url"]')
    ?.getAttribute('content');
  const backendPref = parseBackendQueryParam(window.location.search);
  const renderer = await WebGPURenderer.create(gpuCanvas, {
    autoResize: true,
    maxDevicePixelRatio: 2,
    backend: backendPref,
    fallback: 'webgl2',
    ...(sharedWasmMeta ? { wasmUrl: new URL(sharedWasmMeta, window.location.href) } : {}),
  });
  renderer.onDeviceLost((err) => showError(err));

  const backendBadge = document.getElementById('backend-badge');
  const webgl2Notice = document.getElementById('webgl2-notice');
  const isWebGl2Compat = renderer.backend === 'webgl2';
  const syncBackendBadgeUi = () => {
    if (backendBadge) {
      backendBadge.className = isWebGl2Compat ? 'webgl2' : 'webgpu';
      backendBadge.textContent = isWebGl2Compat
        ? i18n.t('backendWebGl2')
        : i18n.t('backendWebGpu');
    }
    if (webgl2Notice) {
      webgl2Notice.classList.toggle('visible', isWebGl2Compat);
    }
  };
  syncBackendBadgeUi();
  if (isWebGl2Compat) {
    instCountSelect.value = '10000';
    benchCountSelect.value = '10000';
  }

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

  // --- Demo 2 & Demo 3 (gpujs side): Dynamic PBR Instancing (100k WebGPU / 10k default WebGL2) ---
  const initialAspect = gpuCanvas.width / Math.max(gpuCanvas.height, 1);
  const defaultInstCount = isWebGl2Compat ? 10_000 : 100_000;
  const instancingDemo = createInstancing100kDemo(renderer, initialAspect, defaultInstCount);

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

  // --- Demo 6 & Demo 7: Reverse-Z Shadows/Bloom & Offscreen Studio PNG Export ---
  const shadowsBloomDemo = createShadowsBloomDemo(gpuCanvas);
  const offscreenPngDemo = createOffscreenPngDemo(gpuCanvas);
  let pendingPngExport = false;

  let threeRunner: ThreeBenchmarkRunner | null = null;
  let activeBenchEngine: BenchmarkEngineMode = 'gpujs';
  const benchStore = new BenchmarkStore();
  let gpuBenchStartMs = 0;
  let gpuSmoothedUpdateMs = 0;
  let gpuSmoothedRenderMs = 0;
  let gpuSmoothedCpuMs = 0;
  let autoRunToken = 0;
  let autoRunActive = false;

  /** Redraws the multi-engine overlaid FPS sparkline for the selected cube count. */
  const drawSparkline = () => {
    const count = parseInt(benchCountSelect.value, 10);
    const w = sparkline.width;
    const h = sparkline.height;
    sparkCtx.clearRect(0, 0, w, h);
    // Horizontal 60 FPS midpoint reference guideline.
    sparkCtx.strokeStyle = 'rgba(255,255,255,0.14)';
    sparkCtx.lineWidth = 1;
    sparkCtx.beginPath();
    sparkCtx.moveTo(0, h * 0.5);
    sparkCtx.lineTo(w, h * 0.5);
    sparkCtx.stroke();

    let maxSamples = 2;
    for (const eng of BENCHMARK_ENGINES) {
      maxSamples = Math.max(maxSamples, benchStore.getFpsHistory(eng, count).length);
    }
    const denom = Math.max(maxSamples - 1, 1);

    for (const eng of BENCHMARK_ENGINES) {
      const hist = benchStore.getFpsHistory(eng, count);
      if (hist.length < 2) continue;
      sparkCtx.strokeStyle = BENCHMARK_ENGINE_COLORS[eng];
      sparkCtx.lineWidth = eng === activeBenchEngine ? 2.0 : 1.4;
      sparkCtx.globalAlpha = eng === activeBenchEngine ? 1.0 : 0.72;
      sparkCtx.beginPath();
      for (let i = 0; i < hist.length; i++) {
        const x = (i / denom) * w;
        const y = h - (hist[i] / 120) * (h - 6) - 3;
        if (i === 0) sparkCtx.moveTo(x, y);
        else sparkCtx.lineTo(x, y);
      }
      sparkCtx.stroke();
    }
    sparkCtx.globalAlpha = 1.0;
  };

  /** Re-renders the floating cross-engine comparison scoreboard for the active cube count & locale. */
  const renderBenchBoard = () => {
    const count = parseInt(benchCountSelect.value, 10);
    const loc = i18n.getLocale();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = renderer.pixelWidth > 0 ? renderer.pixelWidth : Math.round(window.innerWidth * dpr);
    const ph = renderer.pixelHeight > 0 ? renderer.pixelHeight : Math.round(window.innerHeight * dpr);
    benchBoardMeta.textContent = `${count.toLocaleString()} ${loc === 'zh' ? '立方体' : 'cubes'} · ${pw}×${ph}px`;

    const rows = benchStore.getComparisonRows(count);
    const rerunTitle = i18n.t('benchRerunRowTitle');
    benchBoardBody.innerHTML = rows
      .map((row) => {
        const activeClass = row.engine === activeBenchEngine ? 'active-row' : '';
        const dot = `<i class="dot" style="background:${BENCHMARK_ENGINE_COLORS[row.engine]};margin-right:6px"></i>`;
        const s = row.snapshot;
        const badge =
          s && !s.errorMessage && s.status === 'locked'
            ? `<span class="lock-pill">✓ ${i18n.t('benchLockedBadge')}</span>`
            : s && !s.errorMessage && s.status === 'sampling'
              ? `<span class="sampling-pill">${i18n.t('benchSampling')}</span>`
              : '';
        const name = `${dot}${engineDisplayName(row.engine, loc)}${badge}`;
        const rerunBtn = `<button class="btn-row-rerun" data-rerun-engine="${row.engine}" title="${rerunTitle}">↻</button>`;

        if (!s) {
          return `<tr class="${activeClass}"><td>${name}</td><td class="muted">${i18n.t('benchNotRun')}</td><td class="muted">—</td><td class="muted">—</td><td class="muted">—</td><td class="muted">—</td><td class="muted">—</td><td>${rerunBtn}</td></tr>`;
        }
        if (s.errorMessage) {
          return `<tr class="${activeClass}"><td>${name}</td><td colspan="6" class="slower">${s.errorMessage}</td><td>${rerunBtn}</td></tr>`;
        }
        if (s.status === 'warmup') {
          return `<tr class="${activeClass}"><td>${name}</td><td colspan="6" class="muted">${i18n.t('benchWarmup')}</td><td>${rerunBtn}</td></tr>`;
        }

        const fpsCls = row.isBestFps ? 'best' : '';
        const lowCls = row.isBestOnePctLow ? 'best' : '';
        const cpuCls = row.isBestCpu ? 'best' : '';
        const cpuText = `${s.cpuMs.toFixed(2)} ms (${s.updateMs.toFixed(1)}/${s.renderMs.toFixed(1)})`;
        const visText = `${s.visibleInstances.toLocaleString()} (${(s.culledRatio * 100).toFixed(0)}%)`;
        const upText = `${s.uploadMBPerFrame.toFixed(1)} MB`;

        let ratioHtml = '<td class="muted">—</td>';
        if (row.cpuRelativeRatio !== null) {
          if (row.engine === 'gpujs') {
            ratioHtml = `<td class="best">${i18n.t('benchBaseline')}</td>`;
          } else {
            const slower = row.cpuRelativeRatio > 1.05;
            const cls = slower ? 'slower' : 'best';
            const label =
              loc === 'zh'
                ? slower
                  ? `慢 ${row.cpuRelativeRatio.toFixed(1)}×`
                  : `${row.cpuRelativeRatio.toFixed(2)}×`
                : slower
                  ? `${row.cpuRelativeRatio.toFixed(1)}× slower`
                  : `${row.cpuRelativeRatio.toFixed(2)}×`;
            ratioHtml = `<td class="${cls}">${label}</td>`;
          }
        }

        return (
          `<tr class="${activeClass}">` +
          `<td>${name}</td>` +
          `<td class="${fpsCls}">${s.avgFps.toFixed(1)}</td>` +
          `<td class="${lowCls}">${s.onePercentLowFps.toFixed(1)}</td>` +
          `<td class="${cpuCls}">${cpuText}</td>` +
          `<td>${visText}</td>` +
          `<td>${upText}</td>` +
          `${ratioHtml}` +
          `<td>${rerunBtn}</td>` +
          `</tr>`
        );
      })
      .join('');
    drawSparkline();
  };

  /** Cancels any active 3-engine auto-benchmark sequence and restores the Run button label. */
  const cancelAutoRun = () => {
    autoRunToken++;
    autoRunActive = false;
    btnBenchAuto.textContent = i18n.t('benchAutoRun');
    btnBenchAuto.classList.remove('danger');
    btnBenchAuto.classList.add('primary');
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
  const applyBenchmarkMode = async (forceRerun = false) => {
    const mode = benchEngineSelect.value as BenchmarkEngineMode;
    const count = parseInt(benchCountSelect.value, 10);
    // If leaving a previously sampled engine before its auto-lock timer fired, preserve its
    // valid measurement as locked so switching back later never wipes it.
    if (demoSelect.value === 'benchmark' && activeBenchEngine !== mode) {
      benchStore.lock(activeBenchEngine, count);
    }
    activeBenchEngine = mode;
    const shouldRecord = demoSelect.value === 'benchmark' && benchStore.beginRun(mode, count, forceRerun);

    if (demoSelect.value !== 'benchmark' || mode === 'gpujs') {
      stopThreeRunner();
      if (demoSelect.value === 'benchmark') {
        // Align gpujs render pipeline to Three.js benchmark parity (1x MSAA, Bloom off, matching dark BG).
        renderer.setMsaa(1);
        renderer.setBloom({ enabled: false });
        instancingDemo.scene.background = [0.059, 0.071, 0.102, 1.0];
        instancingDemo.setFreezeFrustum(false);
        instancingDemo.setGpuCulling(true);
        instancingDemo.setInstanceCount(count);
        gpuFrameTimes.length = 0;
        gpuBenchStartMs = performance.now();
        gpuSmoothedUpdateMs = 0;
        gpuSmoothedRenderMs = 0;
        gpuSmoothedCpuMs = 0;
        if (shouldRecord) {
          benchStore.record({
            engine: 'gpujs',
            count,
            avgFps: 0,
            onePercentLowFps: 0,
            p95FrameMs: 0,
            cpuMs: 0,
            updateMs: 0,
            renderMs: 0,
            visibleInstances: count,
            status: 'warmup',
          });
          statusHint.textContent = formatBenchStatus(i18n.getLocale(), i18n.t('engineGpujs'), count);
        } else {
          statusHint.textContent = i18n.t('benchPreservedHint');
        }
        renderBenchBoard();
      }
      return;
    }

    stopThreeRunner();
    gpuCanvas.style.display = 'none';
    threeHost.style.display = 'block';
    const freshCanvas = document.createElement('canvas');
    threeHost.appendChild(freshCanvas);
    threeRunner = new ThreeBenchmarkRunner(freshCanvas);
    if (shouldRecord) {
      benchStore.record({
        engine: mode,
        count,
        avgFps: 0,
        onePercentLowFps: 0,
        p95FrameMs: 0,
        cpuMs: 0,
        updateMs: 0,
        renderMs: 0,
        visibleInstances: count,
        status: 'warmup',
      });
      statusHint.textContent = formatBenchStatus(i18n.getLocale(), mode, count, true);
    } else {
      statusHint.textContent = i18n.t('benchPreservedHint');
    }
    renderBenchBoard();
    try {
      await threeRunner.start(mode, count, (m) => {
        if (m.warmingUp) {
          benchTelemetry.textContent = `${engineDisplayName(mode, i18n.getLocale())} · ${i18n.t('benchWarmup')}`;
          return;
        }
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
        // Only record into the scoreboard if this engine slot is unlocked; once steady-state
        // duration reaches `BENCHMARK_AUTO_LOCK_MS`, auto-lock it so future switches preserve it.
        if (!benchStore.isLocked(mode, count)) {
          benchStore.pushFpsSample(mode, count, m.fps);
          const nextStatus = m.sampleElapsedMs >= BENCHMARK_AUTO_LOCK_MS ? 'locked' : 'sampling';
          benchStore.record({
            engine: mode,
            count,
            avgFps: m.fps,
            onePercentLowFps: m.onePercentLowFps,
            p95FrameMs: m.p95FrameMs,
            cpuMs: m.cpuMs,
            updateMs: m.updateMs,
            renderMs: m.renderMs,
            visibleInstances: m.instanceCount,
            status: nextStatus,
          });
          renderBenchBoard();
        }
      });
      if (shouldRecord) {
        statusHint.textContent = formatBenchStatus(i18n.getLocale(), mode, count);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      benchStore.unlock(mode, count);
      benchStore.record({
        engine: mode,
        count,
        avgFps: 0,
        onePercentLowFps: 0,
        p95FrameMs: 0,
        cpuMs: 0,
        updateMs: 0,
        renderMs: 0,
        visibleInstances: count,
        status: 'done',
        errorMessage: msg.slice(0, 70),
      });
      renderBenchBoard();
      statusHint.textContent = formatLoadFailed(i18n.getLocale(), 'THREE_INIT_ERROR', msg);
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
    secShadowsBloom.classList.toggle('active', demo === 'shadows-bloom');
    secOffscreenPng.classList.toggle('active', demo === 'offscreen-png');
    benchBoard.classList.toggle('active', demo === 'benchmark');
    secPost.classList.toggle('bench-locked', demo === 'benchmark');

    pbrControls.enabled = demo === 'pbr';
    pickingDemo.setActive(demo === 'picking');
    customWgslDemo.setActive(demo === 'custom-wgsl');
    shadowsBloomDemo.setActive(demo === 'shadows-bloom');
    offscreenPngDemo.setActive(demo === 'offscreen-png');

    if (demo !== 'benchmark') {
      cancelAutoRun();
      stopThreeRunner();
      // Restore user's MSAA/Bloom/skybox preferences when leaving Demo 3 fair parity mode.
      applyPostControls();
      instancingDemo.scene.background = { type: 'skybox', blur: 0.55, intensity: 0.65 };
    }
    if (demo === 'instancing') {
      instancingDemo.setInstanceCount(parseInt(instCountSelect.value, 10));
      instancingDemo.setGpuCulling(toggleCulling.checked);
      instancingDemo.setFreezeFrustum(toggleFreeze.checked);
      statusHint.textContent = i18n.t('hintInstancing');
    } else if (demo === 'benchmark') {
      renderBenchBoard();
      void applyBenchmarkMode();
    } else if (demo === 'picking') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintPicking');
    } else if (demo === 'custom-wgsl') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintCustomWgsl');
    } else if (demo === 'shadows-bloom') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintShadowsBloom');
    } else if (demo === 'offscreen-png') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintOffscreenPng');
    } else if (demo === 'pbr') {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintPbr');
    } else {
      instancingDemo.setFreezeFrustum(false);
      statusHint.textContent = i18n.t('hintHierarchy');
    }
  };

  const applyLocaleUi = () => {
    i18n.applyToDocument(document);
    syncBackendBadgeUi();
    syncHudCollapseUi();
    // Refresh active demo hint & force immediate live telemetry re-render on next frame.
    const demo = demoSelect.value;
    if (demo === 'instancing') statusHint.textContent = i18n.t('hintInstancing');
    else if (demo === 'picking') statusHint.textContent = i18n.t('hintPicking');
    else if (demo === 'custom-wgsl') statusHint.textContent = i18n.t('hintCustomWgsl');
    else if (demo === 'shadows-bloom') statusHint.textContent = i18n.t('hintShadowsBloom');
    else if (demo === 'offscreen-png') statusHint.textContent = i18n.t('hintOffscreenPng');
    else if (demo === 'pbr') statusHint.textContent = i18n.t('hintPbr');
    else if (demo === 'hierarchy') statusHint.textContent = i18n.t('hintHierarchy');
    else if (demo === 'benchmark') {
      const count = parseInt(benchCountSelect.value, 10);
      const label = activeBenchEngine === 'gpujs' ? i18n.t('engineGpujs') : activeBenchEngine;
      statusHint.textContent = formatBenchStatus(i18n.getLocale(), label, count);
      btnBenchAuto.textContent = autoRunActive ? i18n.t('benchStopAuto') : i18n.t('benchAutoRun');
      renderBenchBoard();
    }
    uiTimer = 1;
  };
  const syncLocaleFromStorage = () => {
    try {
      const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (stored === 'en' || stored === 'zh') {
        const next = resolveInitialLocale(stored);
        if (next !== i18n.getLocale()) {
          i18n.setLocale(next);
          applyLocaleUi();
        }
      }
    } catch {
      // Ignore storage errors in private browsing mode.
    }
  };

  btnLang.addEventListener('click', () => {
    i18n.toggle();
    applyLocaleUi();
  });
  window.addEventListener('pageshow', syncLocaleFromStorage);
  window.addEventListener('storage', (e) => {
    if (e.key === LOCALE_STORAGE_KEY) syncLocaleFromStorage();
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
  toggleSbShadows.addEventListener('change', () => {
    shadowsBloomDemo.setShadowsEnabled(toggleSbShadows.checked);
  });
  toggleSbOrbit.addEventListener('change', () => {
    shadowsBloomDemo.setOrbitAnimated(toggleSbOrbit.checked);
  });
  togglePngSpin.addEventListener('change', () => {
    offscreenPngDemo.setTurntable(togglePngSpin.checked);
  });
  btnExportPng.addEventListener('click', () => {
    pendingPngExport = true;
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
  benchEngineSelect.addEventListener('change', () => {
    cancelAutoRun();
    void applyBenchmarkMode(false);
  });
  benchCountSelect.addEventListener('change', () => {
    cancelAutoRun();
    renderBenchBoard();
    void applyBenchmarkMode(false);
  });
  btnBenchRerun.addEventListener('click', () => {
    cancelAutoRun();
    void applyBenchmarkMode(true);
  });
  benchBoardBody.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-rerun-engine]');
    if (!btn) return;
    const eng = btn.dataset.rerunEngine as BenchmarkEngineMode | undefined;
    if (!eng) return;
    cancelAutoRun();
    benchEngineSelect.value = eng;
    void applyBenchmarkMode(true);
  });
  btnBenchClear.addEventListener('click', () => {
    cancelAutoRun();
    const count = parseInt(benchCountSelect.value, 10);
    benchStore.clearCount(count);
    renderBenchBoard();
    void applyBenchmarkMode(true);
  });
  btnBenchCopy.addEventListener('click', async () => {
    const count = parseInt(benchCountSelect.value, 10);
    const md = exportBenchmarkMarkdown(benchStore, count, i18n.getLocale(), {
      width: renderer.pixelWidth,
      height: renderer.pixelHeight,
    });
    try {
      await navigator.clipboard.writeText(md);
      statusHint.textContent = i18n.t('benchCopied');
    } catch {
      // Fallback for non-secure contexts
      console.log(md);
      statusHint.textContent = i18n.t('benchCopied');
    }
  });
  btnBenchAuto.addEventListener('click', async () => {
    if (autoRunActive) {
      cancelAutoRun();
      return;
    }
    const myToken = ++autoRunToken;
    autoRunActive = true;
    btnBenchAuto.textContent = i18n.t('benchStopAuto');
    btnBenchAuto.classList.remove('primary');
    btnBenchAuto.classList.add('danger');

    const count = parseInt(benchCountSelect.value, 10);
    benchStore.clearCount(count);
    renderBenchBoard();

    const waitMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    for (let idx = 0; idx < BENCHMARK_ENGINES.length; idx++) {
      if (myToken !== autoRunToken || demoSelect.value !== 'benchmark') return;
      const eng = BENCHMARK_ENGINES[idx];
      benchEngineSelect.value = eng;
      statusHint.textContent = formatAutoRunProgress(
        i18n.getLocale(),
        idx + 1,
        BENCHMARK_ENGINES.length,
        engineDisplayName(eng, i18n.getLocale()),
      );
      await applyBenchmarkMode(true);
      await waitMs(BENCHMARK_WARMUP_MS + BENCHMARK_AUTORUN_SAMPLE_MS);
      if (myToken !== autoRunToken || demoSelect.value !== 'benchmark') return;
      benchStore.lock(eng, count);
      renderBenchBoard();
    }

    if (myToken === autoRunToken) {
      // Return smoothly to gpujs at the end so the live viewport stays active and responsive
      // while keeping Three.js WebGL & WebGPU final scores preserved on the scoreboard.
      stopThreeRunner();
      activeBenchEngine = 'gpujs';
      benchEngineSelect.value = 'gpujs';
      instancingDemo.setInstanceCount(count);
      cancelAutoRun();
      statusHint.textContent = formatAutoRunDone(i18n.getLocale(), count);
      renderBenchBoard();
    }
  });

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

  // Support deep-links from the project website (`?demo=instancing|custom-wgsl|pbr|picking|benchmark|hierarchy`)
  // and optional clean capture mode (`?clean=1`) hiding HUD chrome for promotional screenshots/videos.
  const urlParams = new URLSearchParams(window.location.search);
  const initialDemo = urlParams.get('demo');
  if (
    initialDemo &&
    [
      'pbr',
      'instancing',
      'benchmark',
      'picking',
      'custom-wgsl',
      'shadows-bloom',
      'offscreen-png',
      'hierarchy',
    ].includes(initialDemo)
  ) {
    demoSelect.value = initialDemo;
    syncDemoSections();
  }
  if (urlParams.get('clean') === '1') {
    const hudEl = document.getElementById('hud');
    if (hudEl) hudEl.style.display = 'none';
    benchBoard.style.display = 'none';
  }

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
      const t0 = performance.now();
      instancingDemo.update(dt, elapsed);
      const t1 = performance.now();
      renderer.render(instancingDemo.scene, instancingDemo.camera);
      const t2 = performance.now();
      if (demo === 'benchmark' && performance.now() - gpuBenchStartMs >= BENCHMARK_WARMUP_MS) {
        const upd = t1 - t0;
        const ren = t2 - t1;
        const tot = t2 - t0;
        gpuSmoothedUpdateMs = gpuSmoothedUpdateMs === 0 ? upd : gpuSmoothedUpdateMs * 0.85 + upd * 0.15;
        gpuSmoothedRenderMs = gpuSmoothedRenderMs === 0 ? ren : gpuSmoothedRenderMs * 0.85 + ren * 0.15;
        gpuSmoothedCpuMs = gpuSmoothedCpuMs === 0 ? tot : gpuSmoothedCpuMs * 0.85 + tot * 0.15;
      }
    } else if (demo === 'picking') {
      pickingDemo.update(dt, elapsed);
      renderer.render(pickingDemo.scene, pickingDemo.camera);
    } else if (demo === 'custom-wgsl') {
      customWgslDemo.update(dt, elapsed);
      renderer.render(customWgslDemo.scene, customWgslDemo.camera);
    } else if (demo === 'shadows-bloom') {
      shadowsBloomDemo.update(dt, elapsed);
      renderer.render(shadowsBloomDemo.scene, shadowsBloomDemo.camera);
    } else if (demo === 'offscreen-png') {
      offscreenPngDemo.update(dt, elapsed);
      renderer.render(offscreenPngDemo.scene, offscreenPngDemo.camera);
      if (pendingPngExport) {
        pendingPngExport = false;
        const resVal = pngResSelect.value;
        let outW = gpuCanvas.width;
        let outH = gpuCanvas.height;
        if (resVal === '1280x720') {
          outW = 1280;
          outH = 720;
        } else if (resVal === '1920x1080') {
          outW = 1920;
          outH = 1080;
        }
        const snap = document.createElement('canvas');
        snap.width = outW;
        snap.height = outH;
        const ctx2d = snap.getContext('2d');
        if (ctx2d) {
          ctx2d.drawImage(gpuCanvas, 0, 0, outW, outH);
          snap.toBlob((blob) => {
            if (!blob) return;
            const filename = `mojing-render-${outW}x${outH}.png`;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            pngExportStatus.textContent = `${i18n.t('pngExportSaved')}${filename} (${(blob.size / 1024).toFixed(1)} KB)`;
          }, 'image/png');
        }
      }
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
    const gpuWarmupDone = demo !== 'benchmark' || performance.now() - gpuBenchStartMs >= BENCHMARK_WARMUP_MS;
    if (gpuWarmupDone && frameMs > 0.1 && frameMs < 500) {
      gpuFrameTimes.push(frameMs);
      if (gpuFrameTimes.length > 120) gpuFrameTimes.shift();
    }

    // Throttle DOM telemetry updates to ~3 Hz (every 350ms) to avoid layout/paint overhead during benchmarks.
    uiTimer += dt;
    if (uiTimer >= 0.35) {
      uiTimer = 0;
      const st = renderer.getFrameStats();
      const loc = i18n.getLocale();
      const statsStr = formatStats(
        loc,
        st.fps,
        renderer.pixelWidth,
        renderer.pixelHeight,
        st.drawCalls,
      );
      statsEl.textContent = statsStr;
      if (statsCompactEl) {
        statsCompactEl.textContent = `${st.fps.toFixed(1)} FPS · ${st.drawCalls} draw`;
      }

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
        const count = parseInt(benchCountSelect.value, 10);
        if (!gpuWarmupDone) {
          benchTelemetry.textContent = `${engineDisplayName('gpujs', loc)} · ${i18n.t('benchWarmup')}`;
        } else if (gpuFrameTimes.length > 2) {
          const pct = computeFramePercentiles(gpuFrameTimes);
          const cpuMs = gpuSmoothedCpuMs > 0 ? gpuSmoothedCpuMs : st.cpuFrameTimeMs;
          benchTelemetry.textContent = formatBenchTelemetry(
            loc,
            i18n.t('engineGpujs'),
            pct.avgFps,
            pct.onePercentLowFps,
            cpuMs,
            st.totalInstances || count,
            st.visibleInstances,
          );
          if (!benchStore.isLocked('gpujs', count)) {
            const sampleElapsed = performance.now() - gpuBenchStartMs - BENCHMARK_WARMUP_MS;
            const nextStatus = sampleElapsed >= BENCHMARK_AUTO_LOCK_MS ? 'locked' : 'sampling';
            benchStore.pushFpsSample('gpujs', count, pct.avgFps);
            benchStore.record({
              engine: 'gpujs',
              count,
              avgFps: pct.avgFps,
              onePercentLowFps: pct.onePercentLowFps,
              p95FrameMs: pct.p95FrameMs,
              cpuMs,
              updateMs: gpuSmoothedUpdateMs,
              renderMs: gpuSmoothedRenderMs,
              visibleInstances: st.visibleInstances,
              status: nextStatus,
            });
            renderBenchBoard();
          }
        }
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
