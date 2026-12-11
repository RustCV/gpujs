/**
 * Zero-dependency internationalization (`en` default / `zh` toggle, synced with the website
 * via shared `gpujs.locale` storage) and smart back-navigation resolver for the `gpujs` Playground.
 */

export type Locale = 'zh' | 'en';

export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_STORAGE_KEY = 'gpujs.locale';
const LEGACY_WEBSITE_LOCALE_KEY = 'gpujs.website.locale';
const LEGACY_PLAYGROUND_LOCALE_KEY = 'gpujs.playground.locale';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const ZH_MESSAGES = {
  pageTitle: 'gpujs 演示台 — WebGPU PBR、10 万实例化、双轨拾取与自定义 WGSL',
  appTitle: 'gpujs 演示台',
  backHome: '← 返回首页',
  backHomeTitle: '返回 gpujs 官网首页',
  backPrevious: '← 返回',
  backPreviousTitle: '返回上一页',
  hudControlsShow: '参数 ▾',
  hudControlsHide: '收起 ▴',
  hudControlsToggleTitle: '展开或收起参数面板',
  langButton: 'EN',
  langButtonTitle: '切换为英文 / Switch to English',
  statsInit: '正在初始化 WebGPU...',
  labelDemo: '场景演示',
  demoPbr: 'Demo 1：PBR、阴影、泛光与 glTF',
  demoInstancing: 'Demo 2：10 万 GPU 驱动视锥剔除',
  demoBenchmark: 'Demo 3：Three.js 同场性能对比',
  demoPicking: 'Demo 4：双轨拾取（10 万 GPU + BVH）',
  demoCustomWgsl: 'Demo 5：自定义 WGSL（Raw + PBR 钩子）',
  demoShadowsBloom: 'Demo 6：Reverse-Z 软阴影、Bloom 与 ACES/AgX',
  demoOffscreenPng: 'Demo 7：离屏 PBR 工作室与高清 PNG 导出',
  demoHierarchy: 'Demo 0：Reverse-Z 场景层级',

  // Demo 1
  labelBackground: '场景背景',
  bgSkybox: 'HDR 天空盒',
  bgSolid: '深色纯底',
  bgTransparent: '透明画布（显示棋盘格）',
  labelShadows: 'PCF 软阴影',
  labelSkyboxBlur: '天空盒模糊',
  labelEnvIntensity: '环境光强度',
  btnHelmet: '加载头盔 DamagedHelmet.glb',
  btnFile: '打开 .glb / .hdr',

  // Demo 2
  labelInstances: '实例数量',
  labelGpuCulling: 'GPU 计算剔除',
  labelFreezeFrustum: '冻结剔除视锥',
  btnReserve: '压测扩容 reserve(200k)',
  telemetryWaiting: '等待 GPU 统计数据...',

  // Demo 3
  labelEngine: '渲染引擎',
  engineGpujs: 'gpujs（WebGPU TRS + GPU 剔除）',
  engineThreeWebgl: 'Three.js（WebGL 实例化）',
  engineThreeWebgpu: 'Three.js（WebGPU 实例化）',
  labelCubeCount: '立方体数量',
  benchHint: '所有引擎使用完全一致的几何体、PBR 材质、随机种子与波浪方程。',
  benchAutoRun: '一键三引擎对比 (~15s)',
  benchStopAuto: '停止自动对比',
  benchRerun: '重测当前',
  benchClear: '清空记录',
  benchCopyMd: '复制 MD',
  benchCopied: '已复制 Markdown 对比表！',
  benchFairBadge: '公平基准对齐：1x MSAA · 关闭 Bloom · 纯色背景 · 1s 预热',
  benchBoardTitle: '跨引擎性能对比记分板',
  benchWarmup: '预热中...',
  benchSampling: '采样中...',
  benchLockedBadge: '已锁',
  benchRerunRowTitle: '重新测试该引擎（不影响其他引擎成绩）',
  benchPreservedHint: '已保留该引擎锁定成绩，当前为实时预览；点击「重测当前」或行尾 ↻ 可重新采样。',
  benchNotRun: '未测试',
  benchBaseline: '基准 (1.0×)',
  colEngine: '引擎',
  colFps: 'Avg FPS',
  colOnePctLow: '1% 最低帧',
  colCpuSplit: 'CPU (更新/提交)',
  colVisible: '绘制实例 (剔除率)',
  colUpload: '上传/帧',
  colRatio: 'CPU 耗时倍率',
  colAction: '操作',

  // Demo 4
  labelBvhHover: 'CPU BVH 悬停法线指示',
  btnClearPick: '清除选中',
  pickingDefault: '点击任意立方体体验 O(1) GPU 拾取，或按住 Shift 拖拽框选。',
  pickingCleared: '已清除选中状态。',

  // Demo 5
  labelWaveAmp: '波浪振幅',
  btnBrokenWgsl: '测试错误 WGSL（非破坏性恢复）',
  shaderDiagDefault: '左侧：Raw WGSL 全息球；右侧：PBR 钩子波浪与同步形变阴影。',
  shaderDiagValidating: '正在 WebGPU 校验作用域内编译故意损坏的 WGSL...',
  shaderDiagUnexpectedPass: '意外通过了编译（未触发预期错误）',

  // Demo 6 & Demo 7
  labelOrbitOrbs: '发光球环绕动画',
  sbHint: '拖动下方色调映射（ACES / AgX）与 HDR Bloom 滑块，实时对比高光过渡与软阴影。',
  labelExportRes: '导出分辨率',
  resViewport: '当前视口尺寸',
  labelTurntable: '光环自动旋转',
  btnExportPng: '导出高清 PNG',
  pngExportDefault: '点击「导出高清 PNG」直接从 GPU 帧缓冲捕获并下载无损 PNG 图像。',
  pngExportSaved: '已导出 PNG：',

  // Post-processing
  labelMsaa: 'MSAA 抗锯齿',
  msaa4: '4x MSAA',
  msaa1: '1x（关闭）',
  labelTonemap: '色调映射',
  tonemapAces: 'ACES 电影曲线',
  tonemapAgx: 'AgX',
  tonemapNone: '无（线性直出）',
  labelExposure: '曝光度',
  labelBloom: 'HDR 泛光（Bloom）',
  labelBloomIntensity: '泛光强度',

  // Status hints
  hintInitial: 'PBR + Reverse-Z PCF 软阴影 + 4x MSAA + 多级泛光 + ACES/AgX 色调映射。',
  hintPbr: '鼠标拖拽旋转视角，或将本地 .glb 模型 / .hdr 环境贴图拖入画布。',
  hintInstancing: '100,000 个动态 PBR 立方体仅需 1 次间接绘制；勾选「冻结剔除视锥」可观察 GPU 视锥剔除效果。',
  hintPicking: '拖拽旋转视角，左键点击执行 O(1) GPU 拾取，Shift+拖拽执行框选，或开启 BVH 悬停法线。',
  hintCustomWgsl: '拖拽旋转视角。左侧为 Raw WGSL 菲涅尔全息球，右侧为 PBR 钩子波浪与同步形变软阴影。',
  hintShadowsBloom: '拖拽旋转视角。双 HDR 发光球环绕投射 Reverse-Z PCF 软阴影、4x MSAA 与 6 级 Karis Bloom。',
  hintOffscreenPng: '拖拽调整构图，点击「导出高清 PNG」一键捕获并下载当前 GPU 渲染帧。',
  hintHierarchy: 'Reverse-Z 层级变换演示（0.05..50,000 超大景深范围）。',

  // Error banner & backend badge
  backendWebGpu: 'WebGPU',
  backendWebGl2: 'WebGL2 兼容',
  webgl2CompatNotice: '当前设备未开放 WebGPU，已自动启用独立 WebGL2 兼容后端（部分 Compute 剔除与 WGSL 钩子将自动降级）。',
  errorBannerTitle: 'WebGPU / WebGL2 初始化失败',
  errorCodePrefix: '错误码',
  errorGuidance: '当前浏览器同时不支持 WebGPU 与 WebGL2。请尝试在系统最新版 Chrome / Safari 中打开，或返回官网观看高清演示视频。',
  errorBackHome: '← 返回官网首页',
} as const;

export type I18nKey = keyof typeof ZH_MESSAGES;

const EN_MESSAGES: Record<I18nKey, string> = {
  pageTitle: 'gpujs Playground — WebGPU PBR, 100k Instancing, Picking & Custom WGSL',
  appTitle: 'gpujs Playground',
  backHome: '← Home',
  backHomeTitle: 'Back to gpujs Home',
  backPrevious: '← Back',
  backPreviousTitle: 'Return to previous page',
  hudControlsShow: 'Controls ▾',
  hudControlsHide: 'Hide ▴',
  hudControlsToggleTitle: 'Expand or collapse controls',
  langButton: '中文',
  langButtonTitle: 'Switch to Chinese / 切换为中文',
  statsInit: 'Initializing WebGPU...',
  labelDemo: 'Demo',
  demoPbr: 'Demo 1: PBR, Shadows, Bloom & glTF',
  demoInstancing: 'Demo 2: 100k GPU-Driven Culling',
  demoBenchmark: 'Demo 3: Fair Three.js Benchmark',
  demoPicking: 'Demo 4: Dual Picking (100k GPU + BVH)',
  demoCustomWgsl: 'Demo 5: Custom WGSL (Raw + PBR Hook)',
  demoShadowsBloom: 'Demo 6: Reverse-Z Shadows, Bloom & ACES/AgX',
  demoOffscreenPng: 'Demo 7: Offscreen Studio & PNG Export',
  demoHierarchy: 'Demo 0: Reverse-Z Hierarchy',

  // Demo 1
  labelBackground: 'Background',
  bgSkybox: 'HDR Skybox',
  bgSolid: 'Solid Dark',
  bgTransparent: 'Transparent (DOM Grid)',
  labelShadows: 'PCF Soft Shadows',
  labelSkyboxBlur: 'Skybox Blur',
  labelEnvIntensity: 'Env Intensity',
  btnHelmet: 'Load DamagedHelmet.glb',
  btnFile: 'Open .glb / .hdr',

  // Demo 2
  labelInstances: 'Instances',
  labelGpuCulling: 'GPU Compute Culling',
  labelFreezeFrustum: 'Freeze Culling Frustum',
  btnReserve: 'Stress reserve(200k)',
  telemetryWaiting: 'Waiting for GPU telemetry...',

  // Demo 3
  labelEngine: 'Engine',
  engineGpujs: 'gpujs (WebGPU TRS + GPU Culling)',
  engineThreeWebgl: 'Three.js (WebGL InstancedMesh)',
  engineThreeWebgpu: 'Three.js (WebGPU InstancedMesh)',
  labelCubeCount: 'Cube Count',
  benchHint: 'Identical geometry, PBR material, PRNG seed, and wave equation across all engines.',
  benchAutoRun: 'Auto Run All (~15s)',
  benchStopAuto: 'Stop Auto Run',
  benchRerun: 'Re-run',
  benchClear: 'Clear',
  benchCopyMd: 'Copy MD',
  benchCopied: 'Copied Markdown comparison table!',
  benchFairBadge: 'Fair Parity: 1x MSAA · Bloom Off · Solid BG · 1s Warm-up',
  benchBoardTitle: 'Cross-Engine Comparison Scoreboard',
  benchWarmup: 'Warming up...',
  benchSampling: 'Sampling...',
  benchLockedBadge: 'Locked',
  benchRerunRowTitle: 'Re-run only this engine (preserves other scores)',
  benchPreservedHint: 'Locked score preserved while viewing live. Click Re-run or ↻ to re-measure.',
  benchNotRun: 'Not run',
  benchBaseline: 'Baseline (1.0×)',
  colEngine: 'Engine',
  colFps: 'Avg FPS',
  colOnePctLow: '1% Low',
  colCpuSplit: 'CPU (Upd/Sub)',
  colVisible: 'Drawn (Culled)',
  colUpload: 'Upload/F',
  colRatio: 'CPU Ratio',
  colAction: 'Re-run',

  // Demo 4
  labelBvhHover: 'CPU BVH Hover Normal Pin',
  btnClearPick: 'Clear Selection',
  pickingDefault: 'Click any cube for O(1) GPU pick(), or Shift+Drag for marquee pickRect().',
  pickingCleared: 'Selection cleared.',

  // Demo 5
  labelWaveAmp: 'Wave Amplitude',
  btnBrokenWgsl: 'Test Broken WGSL (Error Recovery)',
  shaderDiagDefault: 'Raw WGSL Hologram (left) + PBR-Hook Wave & Displaced Shadow (right).',
  shaderDiagValidating: 'Validating intentionally broken WGSL inside WebGPU error scope...',
  shaderDiagUnexpectedPass: 'Unexpectedly compiled without error',

  // Demo 6 & Demo 7
  labelOrbitOrbs: 'Orbit Emissive Orbs',
  sbHint: 'Adjust Tone Mapping (ACES / AgX) and HDR Bloom sliders below to inspect highlight roll-off.',
  labelExportRes: 'Export Resolution',
  resViewport: 'Current Viewport',
  labelTurntable: 'Rotate Accent Rings',
  btnExportPng: 'Export PNG Frame',
  pngExportDefault: 'Click Export PNG Frame to capture a crisp RGBA8 PNG directly from the GPU framebuffer.',
  pngExportSaved: 'Exported PNG: ',

  // Post-processing
  labelMsaa: 'MSAA',
  msaa4: '4x MSAA',
  msaa1: '1x (Off)',
  labelTonemap: 'Tone Mapping',
  tonemapAces: 'ACES Filmic',
  tonemapAgx: 'AgX',
  tonemapNone: 'None (Linear)',
  labelExposure: 'Exposure',
  labelBloom: 'HDR Bloom',
  labelBloomIntensity: 'Bloom Intensity',

  // Status hints
  hintInitial: 'PBR + Reverse-Z PCF Soft Shadows + MSAA 4x + Mipmap Bloom + ACES/AgX Tone Mapping.',
  hintPbr: 'Drag to orbit, or drop any .glb model / .hdr environment onto the canvas.',
  hintInstancing:
    '100,000 dynamic PBR cubes in 1 indirect draw call. Toggle Freeze Frustum to inspect GPU culling.',
  hintPicking:
    'Drag to orbit, Click to O(1) GPU pick(), Shift+Drag for marquee pickRect(), or toggle BVH hover.',
  hintCustomWgsl:
    'Drag to orbit. Raw WGSL Fresnel hologram (left) + PBR-Hook wave with displaced shadow (right).',
  hintShadowsBloom:
    'Drag to orbit. Orbiting HDR emissive orbs with Reverse-Z PCF soft shadows, 4x MSAA, and 6-level Karis Bloom.',
  hintOffscreenPng:
    'Orbit to frame the brushed-gold studio, then click Export PNG Frame to download a GPU-rendered PNG.',
  hintHierarchy: 'Reverse-Z hierarchy demo (0.05..50,000 depth range).',

  // Error banner & backend badge
  backendWebGpu: 'WebGPU',
  backendWebGl2: 'WebGL2 Compat',
  webgl2CompatNotice: 'WebGPU unavailable on this device — running on the isolated WebGL2 compatibility backend (Compute culling & WGSL hooks gracefully downgraded).',
  errorBannerTitle: 'Graphics Initialization Failed',
  errorCodePrefix: 'Error Code',
  errorGuidance: 'Neither WebGPU nor WebGL2 is available in this browser. Try opening in the latest Chrome or Safari, or return home to watch the recorded previews.',
  errorBackHome: '← Back to Home',
};

export const I18N_MESSAGES: Record<Locale, Record<I18nKey, string>> = {
  zh: ZH_MESSAGES,
  en: EN_MESSAGES,
};

/** Resolves a persisted locale value, defaulting safely to English (`'en'`) to match the website. */
export function resolveInitialLocale(stored: string | null | undefined): Locale {
  if (stored === 'en' || stored === 'zh') return stored;
  return DEFAULT_LOCALE;
}

/** Toggles between `'zh'` and `'en'`. */
export function toggleLocale(locale: Locale): Locale {
  return locale === 'zh' ? 'en' : 'zh';
}

/** Parses optional `?backend=webgpu|webgl2` URL query override, defaulting safely to `'auto'`. */
export function parseBackendQueryParam(search: string): 'auto' | 'webgpu' | 'webgl2' {
  if (!search) return 'auto';
  try {
    const val = new URLSearchParams(search).get('backend');
    if (val === 'webgpu' || val === 'webgl2') return val;
  } catch {
    // Ignore malformed query strings.
  }
  return 'auto';
}

export const MOBILE_HUD_BREAKPOINT_PX = 768;

/**
 * Responsive HUD drawer state machine:
 * - Collapsed by default on mobile/narrow viewports (`<= 768px`) so ~88% of the screen stays unobstructed for 3D.
 * - Expanded by default on desktop (`> 768px`), while still allowing one-click collapse/expand.
 */
export class HudCollapseState {
  private _collapsed: boolean;
  private manualOverride = false;
  private readonly breakpointPx: number;
  private readonly listeners = new Set<(collapsed: boolean) => void>();

  constructor(viewportWidth: number, breakpointPx = MOBILE_HUD_BREAKPOINT_PX) {
    this.breakpointPx = breakpointPx;
    this._collapsed = viewportWidth <= breakpointPx;
  }

  get collapsed(): boolean {
    return this._collapsed;
  }

  private update(next: boolean): boolean {
    if (this._collapsed === next) return this._collapsed;
    this._collapsed = next;
    for (const cb of this.listeners) cb(this._collapsed);
    return this._collapsed;
  }

  collapse(): boolean {
    this.manualOverride = true;
    return this.update(true);
  }

  expand(): boolean {
    this.manualOverride = true;
    return this.update(false);
  }

  toggle(): boolean {
    this.manualOverride = true;
    return this.update(!this._collapsed);
  }

  handleViewportResize(viewportWidth: number): boolean {
    if (this.manualOverride) return this._collapsed;
    return this.update(viewportWidth <= this.breakpointPx);
  }

  onChange(listener: (collapsed: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export interface BackTarget {
  readonly href: string;
  readonly kind: 'home' | 'back';
  readonly canUseHistoryBack: boolean;
}

/**
 * Resolves the safest, smartest destination for the Playground back button:
 * - Same-origin non-playground referrer (e.g. Docs tutorial or Website home): prefer returning
 *   to that exact page (`history.back()` on unmodified click, direct `href` on middle/Cmd-click).
 * - Direct visit, reload, or external referrer under `/playground/`: fall back to `../` (website home).
 * - Standalone local dev server running Playground at `/`: fall back to `https://gpujs.org/`.
 */
export function resolveBackTarget(input: {
  origin: string;
  pathname: string;
  referrer: string;
}): BackTarget {
  const isEmbedded = input.pathname === '/playground' || input.pathname.startsWith('/playground/');
  const fallbackHref = isEmbedded ? '../' : 'https://gpujs.org/';

  if (input.referrer) {
    try {
      const refUrl = new URL(input.referrer);
      if (refUrl.origin === input.origin) {
        const refPath = refUrl.pathname;
        const isPlaygroundRef = refPath === '/playground' || refPath.startsWith('/playground/');
        if (!isPlaygroundRef) {
          const isHomeRef = refPath === '/' || refPath === '/index.html';
          return {
            href: refUrl.href,
            kind: isHomeRef ? 'home' : 'back',
            canUseHistoryBack: true,
          };
        }
      }
    } catch {
      // Ignore malformed referrer strings and use safe fallback.
    }
  }

  return {
    href: fallbackHref,
    kind: 'home',
    canUseHistoryBack: false,
  };
}

export interface I18nController {
  getLocale(): Locale;
  setLocale(locale: Locale): void;
  toggle(): Locale;
  t(key: I18nKey): string;
  onChange(listener: (locale: Locale) => void): () => void;
  applyToDocument(doc: Document): void;
}

function readLangFromSearch(search?: string): string | null {
  if (!search) return null;
  try {
    const lang = new URLSearchParams(search).get('lang');
    return lang === 'en' || lang === 'zh' ? lang : null;
  } catch {
    return null;
  }
}

/**
 * Creates a stateful locale controller synchronized with the website via `gpujs.locale`.
 * Resolution order: `?lang=` URL param -> `gpujs.locale` -> legacy storage keys -> `'en'`.
 */
export function createI18n(storage?: StorageLike | null, search?: string): I18nController {
  const fromQuery = readLangFromSearch(search);
  let saved: string | null = fromQuery;
  if (!saved) {
    try {
      saved =
        storage?.getItem(LOCALE_STORAGE_KEY) ??
        storage?.getItem(LEGACY_WEBSITE_LOCALE_KEY) ??
        storage?.getItem(LEGACY_PLAYGROUND_LOCALE_KEY) ??
        null;
    } catch {
      saved = null;
    }
  }
  let locale: Locale = resolveInitialLocale(saved);
  const listeners = new Set<(loc: Locale) => void>();

  const setLocale = (next: Locale) => {
    if (locale === next) return;
    locale = next;
    try {
      storage?.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
    for (const cb of listeners) cb(locale);
  };

  return {
    getLocale: () => locale,
    setLocale,
    toggle: () => {
      const next = toggleLocale(locale);
      setLocale(next);
      return next;
    },
    t: (key) => I18N_MESSAGES[locale][key],
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    applyToDocument(doc) {
      doc.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
      doc.title = I18N_MESSAGES[locale].pageTitle;
      const nodes = doc.querySelectorAll<HTMLElement>('[data-i18n]');
      for (const el of nodes) {
        const key = el.dataset.i18n as I18nKey | undefined;
        if (key && key in I18N_MESSAGES[locale]) {
          el.textContent = I18N_MESSAGES[locale][key];
        }
      }
      const titleNodes = doc.querySelectorAll<HTMLElement>('[data-i18n-title]');
      for (const el of titleNodes) {
        const key = el.dataset.i18nTitle as I18nKey | undefined;
        if (key && key in I18N_MESSAGES[locale]) {
          el.title = I18N_MESSAGES[locale][key];
        }
      }
    },
  };
}

// --- Dynamic telemetry & diagnostic formatters ---

export function formatStats(
  locale: Locale,
  fps: number,
  width: number,
  height: number,
  drawCalls: number,
): string {
  return locale === 'zh'
    ? `${fps.toFixed(1)} FPS · ${width}×${height}px · ${drawCalls} 次绘制`
    : `${fps.toFixed(1)} FPS · ${width}×${height}px · ${drawCalls} draw(s)`;
}

export function formatThreeStats(
  locale: Locale,
  fps: number,
  onePercentLowFps: number,
  engineLabel: string,
): string {
  return locale === 'zh'
    ? `${fps.toFixed(1)} FPS · 1% 最低帧 ${onePercentLowFps.toFixed(1)} · ${engineLabel}`
    : `${fps.toFixed(1)} FPS · 1% Low ${onePercentLowFps.toFixed(1)} · ${engineLabel}`;
}

export function formatInstancingTelemetry(
  locale: Locale,
  total: number,
  visible: number,
  culledPct: number,
  drawCalls: number,
  cpuMs: number,
): string {
  if (locale === 'zh') {
    return (
      `总实例数　　　　: ${total.toLocaleString()}<br>` +
      `可见实例 (GPU)　: ${visible.toLocaleString()}<br>` +
      `视锥剔除率　　　: ${culledPct.toFixed(1)}%<br>` +
      `绘制调用　　　　: ${drawCalls}（1 次间接绘制 + 天空盒）<br>` +
      `CPU 单帧耗时　　: ${cpuMs.toFixed(2)} ms`
    );
  }
  return (
    `Total Instances : ${total.toLocaleString()}<br>` +
    `Visible (GPU)   : ${visible.toLocaleString()}<br>` +
    `Culled Ratio    : ${culledPct.toFixed(1)}%<br>` +
    `Draw Calls      : ${drawCalls} (1 indirect + skybox)<br>` +
    `CPU Frame Time  : ${cpuMs.toFixed(2)} ms`
  );
}

export function formatBenchTelemetry(
  locale: Locale,
  engineLabel: string,
  fps: number,
  onePercentLow: number,
  cpuMs: number,
  totalCount: number,
  visibleCount?: number,
): string {
  if (locale === 'zh') {
    const countPart =
      visibleCount !== undefined
        ? `可见: ${visibleCount.toLocaleString()}/${totalCount.toLocaleString()}`
        : `立方体: ${totalCount.toLocaleString()}`;
    return `${engineLabel}：${fps.toFixed(1)} FPS | 1% 最低帧: ${onePercentLow.toFixed(1)} FPS | ${countPart} | CPU: ${cpuMs.toFixed(2)} ms`;
  }
  const countPart =
    visibleCount !== undefined
      ? `Visible: ${visibleCount.toLocaleString()}/${totalCount.toLocaleString()}`
      : `Cubes: ${totalCount.toLocaleString()}`;
  return `${engineLabel}: ${fps.toFixed(1)} FPS | 1% Low: ${onePercentLow.toFixed(1)} FPS | ${countPart} | CPU: ${cpuMs.toFixed(2)} ms`;
}

export function formatBenchStatus(locale: Locale, engineLabel: string, count: number, starting = false): string {
  if (locale === 'zh') {
    return starting
      ? `正在启动 ${engineLabel}（${count.toLocaleString()} 个立方体）...`
      : `正在压测 ${engineLabel}（${count.toLocaleString()} 个立方体）。`;
  }
  return starting
    ? `Starting ${engineLabel} @ ${count.toLocaleString()} cubes...`
    : `Benchmarking ${engineLabel} @ ${count.toLocaleString()} cubes.`;
}

export function formatReserveSuccess(locale: Locale, newCap: number): string {
  return locale === 'zh'
    ? `reserve() 扩容成功 → 实例池容量已达 ${newCap.toLocaleString()}（无 detached-buffer 异常）。`
    : `reserve() succeeded -> pool capacity now ${newCap.toLocaleString()} (zero detached-buffer errors!).`;
}

export function formatLoadingAsset(locale: Locale, label: string): string {
  return locale === 'zh' ? `正在加载 ${label}...` : `Loading ${label}...`;
}

export function formatLoadedGlb(locale: Locale, label: string): string {
  return locale === 'zh'
    ? `已加载 ${label}（Rust glTF 2.0 + HDR IBL）。`
    : `Loaded ${label} (Rust glTF 2.0 + HDR IBL).`;
}

export function formatHdrReady(locale: Locale, fileName: string): string {
  return locale === 'zh' ? `HDR 环境贴图已就绪：${fileName}` : `HDR IBL ready: ${fileName}`;
}

export function formatLoadFailed(locale: Locale, code: string, message: string): string {
  return locale === 'zh'
    ? `加载失败 [${code}]：${message}`
    : `Load failed [${code}]: ${message}`;
}

export function formatGpuPickHit(
  locale: Locale,
  ms: number,
  nodeId: number,
  instanceId: number,
  worldPos: readonly [number, number, number],
): string {
  const coords = worldPos.map((n) => n.toFixed(2)).join(', ');
  return locale === 'zh'
    ? `GPU 拾取 (${ms.toFixed(1)} ms)：nodeId=${nodeId}，instanceId=${instanceId}，世界坐标=(${coords})`
    : `GPU pick (${ms.toFixed(1)} ms): nodeId=${nodeId}, instanceId=${instanceId}, world=(${coords})`;
}

export function formatGpuPickNull(locale: Locale, ms: number): string {
  return locale === 'zh'
    ? `GPU 拾取 (${ms.toFixed(1)} ms)：未命中（背景）`
    : `GPU pick (${ms.toFixed(1)} ms): background (null)`;
}

export function formatGpuPickRect(
  locale: Locale,
  ms: number,
  selectedCubes: number,
  totalHits: number,
): string {
  return locale === 'zh'
    ? `GPU 框选 (${ms.toFixed(1)} ms)：已选中 ${selectedCubes.toLocaleString()} 个立方体（总命中 ${totalHits}）`
    : `GPU pickRect (${ms.toFixed(1)} ms): ${selectedCubes.toLocaleString()} cubes selected (${totalHits} total hits)`;
}

export function formatCpuBvhHit(
  locale: Locale,
  ms: number,
  nodeId: number,
  triangleIndex: number,
  normal: readonly [number, number, number],
): string {
  const n = normal.map((v) => v.toFixed(2)).join(', ');
  return locale === 'zh'
    ? `CPU BVH 光线求交 (${ms.toFixed(2)} ms)：节点=${nodeId}，三角面=#${triangleIndex}，法线=(${n})`
    : `CPU BVH Raycast (${ms.toFixed(2)} ms): node=${nodeId}, tri=#${triangleIndex}, normal=(${n})`;
}

export function formatAutoRunProgress(
  locale: Locale,
  step: number,
  total: number,
  engineLabel: string,
): string {
  return locale === 'zh'
    ? `自动对比进度 (${step}/${total})：正在采样 ${engineLabel}...`
    : `Auto-benchmark (${step}/${total}): sampling ${engineLabel}...`;
}

export function formatAutoRunDone(locale: Locale, count: number): string {
  return locale === 'zh'
    ? `三引擎对比已完成（${count.toLocaleString()} 个立方体），可在右下角对比板查看或复制 Markdown 报告。`
    : `3-engine benchmark complete (${count.toLocaleString()} cubes). Inspect the scoreboard or copy the Markdown report.`;
}

export function formatBrokenShaderCaught(
  locale: Locale,
  code: string,
  message: string,
): string {
  const snippet = message.slice(0, 140);
  return locale === 'zh'
    ? `非破坏性捕获 [${code}]：${snippet}（当前场景仍保持 60 FPS 运行！）`
    : `Caught non-destructive [${code}]: ${snippet} (scene still running at 60 FPS!)`;
}
