/**
 * Pure state, bilingual i18n (`en` default / `zh` toggle), Hero scene metadata,
 * horizontal carousel state machine, and TypeScript code examples for the `gpujs` website.
 */

export type SiteLocale = 'en' | 'zh';
export type SlideDirection = 'next' | 'prev';
export type HeroSceneId = 'wave-100k' | 'custom-wgsl' | 'pbr-studio' | 'live-picking';

export const DEFAULT_SITE_LOCALE: SiteLocale = 'en';
export const SITE_LOCALE_KEY = 'gpujs.locale';
const LEGACY_SITE_LOCALE_KEY = 'gpujs.website.locale';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface HeroSceneMeta {
  readonly id: HeroSceneId;
  readonly indexLabel: string;
  readonly playgroundDemo: 'instancing' | 'custom-wgsl' | 'pbr' | 'picking';
  readonly poster: string;
  readonly videoMp4: string;
  readonly videoWebm: string;
  readonly titleKey: SiteI18nKey;
  readonly tagKey: SiteI18nKey;
  readonly descKey: SiteI18nKey;
  readonly hintKey: SiteI18nKey;
}

export interface CodeExampleMeta {
  readonly id: 'pbr' | 'instancing' | 'picking' | 'wgsl';
  readonly labelKey: SiteI18nKey;
  readonly file: string;
  readonly code: string;
}

const EN_MESSAGES = {
  pageTitle: 'gpujs — Modern GPU-Driven 3D Rendering Engine for WebGPU & Native',
  navFeatures: 'Features',
  navShowcase: 'Showcase',
  navBenchmarks: 'Benchmarks',
  navExamples: 'Code',
  navArchitecture: 'Architecture',
  navDocs: 'Docs',
  navMojing: 'Mojing (Rust) ↗',
  navPlayground: 'Playground',
  langToggle: '中文',
  langToggleTitle: '切换为简体中文',
  mobileMenuOpenAria: 'Open navigation menu',
  mobileMenuCloseAria: 'Close navigation menu',
  mobileMenuAria: 'Mobile navigation',

  // Hero (kept in lockstep with packages/gpujs/package.json version; verified by site-state.test.mjs)
  heroBadge: 'v0.1.1 · Powered by Mojing (Rust + wgpu) · 328.3 KB WASM Brotli',
  heroTitleA: 'GPU-Driven 3D Rendering',
  heroTitleB: 'Built for WebGPU & Native.',
  heroSubtitle:
    'A modern Rust + wgpu engine with a familiar zero-dependency TypeScript API — Compute frustum culling, Cook-Torrance PBR, Reverse-Z soft shadows, dual-track picking, and live custom WGSL.',
  heroCtaPrimary: 'Launch Live Playground',
  heroCtaSecondary: 'Quick Start',
  heroCopyInstall: 'Copy',
  heroCopied: 'Copied!',
  heroLiveBadge: 'LIVE WebGPU · Powered by gpujs',
  heroFallbackBadge: 'Recorded WebGPU Preview',
  heroPureView: 'Pure 3D',
  heroShowUi: 'Show UI',
  heroOpenScene: 'Open in Playground →',
  heroPrevAria: 'Previous live scene',
  heroNextAria: 'Next live scene',

  // Hero 4 live scenes
  scene01Title: '100k GPU-Driven Wave Ocean',
  scene01Tag: 'Compute Culling · Indirect Draw',
  scene01Desc:
    '65,536+ dynamic metallic cubes written directly into WASM linear memory (48B TRS) and culled on the GPU in a single indirect draw call.',
  scene01Hint: 'Move your cursor to tilt the camera — real GPU compute culling running live.',

  scene02Title: 'Custom WGSL & Displaced Shadows',
  scene02Tag: 'Raw WGSL · PBR Hook · Bloom',
  scene02Desc:
    'Raw WGSL Fresnel hologram alongside a PBR-Hook metallic wave casting a live displaced Reverse-Z PCF soft shadow.',
  scene02Hint: 'Hooks splice into the PBR & shadow depth passes inside non-destructive validation scopes.',

  scene03Title: 'PBR, HDR IBL & Bloom Studio',
  scene03Tag: 'Cook-Torrance · MSAA 4× · ACES / AgX',
  scene03Desc:
    'Physically-based metallic-roughness calibration grid lit by Compute-prefiltered HDR IBL, soft PCF shadows, and 6-level Karis Bloom.',
  scene03Hint: 'Switch tone mapping live right here: ACES Filmic vs AgX.',

  scene04Title: 'O(1) Live GPU Picking',
  scene04Tag: 'Rgba32Uint ID-Buffer · CPU SAH BVH',
  scene04Desc:
    'Click any cube in the 3D scene behind this card to run a live O(1) GPU ID-Buffer pick with Reverse-Z world-position reconstruction.',
  scene04Hint: 'Click any cube on the canvas right now to highlight it in real time!',

  // Hero stat strip
  statWasmLabel: 'WASM Binary (Brotli · 418.7 KB gzip)',
  statCullLabel: 'GPU Frustum Culling',
  statDepsLabel: 'TS Runtime Dependencies',
  statBvhLabel: '50k-Tri SAH BVH Raycast',

  // Core Features section
  featEyebrow: 'CAPABILITIES',
  featTitle: 'Modern Graphics Architecture, Zero Legacy Baggage',
  featSub:
    'Designed from day one around WebGPU, StorageBuffers, Compute Shaders, and Reverse-Z depth precision.',
  f1Title: 'GPU-Driven Instancing',
  f1Desc:
    'Zero-copy Float32Array views over WebAssembly.Memory write compact 48-byte TRS transforms; GPU Compute culls 6 frustum planes into 1 draw_indexed_indirect call.',
  f2Title: 'HDR Render Graph & PBR',
  f2Desc:
    'Declarative 5-pass HDR pipeline: Cook-Torrance GGX, Compute HDR IBL, texel-snapped PCF shadows, 4×/1× MSAA, 6-level Karis Bloom, and ACES / AgX tone mapping.',
  f3Title: 'Rust-Native Asset Pipeline',
  f3Desc:
    'Decode glTF 2.0 (.glb), Radiance (.hdr), PNG, JPEG, and WebP natively inside Rust/WASM with GPU Compute mipmap generation.',
  f4Title: 'Dual-Track CPU & GPU Picking',
  f4Desc:
    'Lazy flat 8-bin SAH BVH for exact triangle/normal raycasting (< 0.5 ms on 50k tris) paired with O(1) Rgba32Uint single-pixel & marquee GPU picking.',
  f5Title: 'Dual-Mode Custom WGSL',
  f5Desc:
    'Author full Raw WGSL shaders or concise PBR Hook vertex/fragment overrides with automatic displaced shadow casting and non-destructive error scopes.',
  f6Title: 'WebGPU + Native + Mobile WebGL2',
  f6Desc:
    'One Rust wgpu core runs identically on Browser WebGPU and Native Metal/Vulkan/DX12 (with Golden Image CI), plus an isolated 28 KB lazy WebGL2 fallback for mobile.',

  // Showcase gallery section
  showEyebrow: 'SHOWCASE',
  showTitle: 'Interactive Demos, Verified at 60 FPS',
  showSub:
    'Every feature ships with an interactive Playground scene and automated headless GPU verification.',
  showCard1Title: 'PBR, HDR IBL & glTF 2.0',
  showCard1Desc:
    'Khronos DamagedHelmet.glb decoded in Rust with rotated Poisson PCF shadows, 4× MSAA, and Mipmap Bloom.',
  showCard2Title: '100k GPU Compute Culling',
  showCard2Desc:
    'Freeze-Frustum inspector exposes the exact GPU-culled wedge and live reserve(200k) linear-memory expansion.',
  showCard3Title: 'Dual-Track Picking (100k + BVH)',
  showCard3Desc:
    'Click any instance for O(1) GPU pick(), Shift+Drag for marquee pickRect(), or hover for 0.10 ms CPU BVH normals.',
  showCard4Title: 'Raw WGSL & PBR Hook Shaders',
  showCard4Desc:
    'Live animated vertex wave casting displaced PCF shadows plus non-destructive SHADER_COMPILATION_ERROR recovery.',
  showOpenDemo: 'Open Demo →',

  // Benchmarks section
  benchEyebrow: 'BENCHMARKS',
  benchTitle: 'Transparent Cross-Engine Comparison',
  benchSub:
    'Measured on Apple Silicon Chrome WebGPU (100,000 dynamic PBR cubes, 1675×1072px, 1× MSAA, Bloom off, identical geometry, seed, and wave equation, 1s warm-up skipped).',
  benchBarCullTitle: 'Drawn Instances per Frame (Lower = Less GPU Work)',
  benchGpujsCull: 'gpujs (GPU Cull)',
  benchGpujsCullVal: '30,012 (70% culled)',
  benchBarBwTitle: 'CPU → GPU Upload Bandwidth per Frame (Lower = Less Bus Traffic)',
  benchBwGpujsVal: '4.8 MB / frame',
  benchBwThreeVal: '6.4 MB / frame',
  benchBarCpuTitle: 'CPU Frame Time: Update + Submit (Lower = More Main-Thread Headroom)',
  benchFootnote:
    'At 60 Hz VSync, all three engines finish 12-triangle boxes inside 16.67 ms (~59.9 FPS). gpujs cuts GPU vertex shading by 3.3× (70% culled) and upload traffic by 25% (4.8 vs 6.4 MB/frame), scaling dramatically on higher-poly meshes, shadows, and mobile GPUs.',
  benchRunOwn: 'Run Live 3-Engine Benchmark →',

  // Code DX section
  codeEyebrow: 'DEVELOPER EXPERIENCE',
  codeTitle: 'Familiar Ergonomics. Modern Performance.',
  codeSub:
    'Zero runtime npm dependencies. Automatic binary command batching for everyday scenes and direct linear-memory pools when you need 100k+ dynamic instances.',
  codeTabPbr: 'Minimal PBR',
  codeTabInst: '100k Instancing',
  codeTabPick: 'Dual Picking',
  codeTabWgsl: 'Custom WGSL',

  // Architecture section
  archEyebrow: 'ARCHITECTURE',
  archTitle: 'One Rust Core. Two Zero-Overhead Bridges.',
  archSub:
    'Scene graph mutations batch into a 4-byte-aligned binary Command Buffer (1 FFI call/frame), while InstancedPools write straight into WASM linear memory.',
  archStage1: 'TypeScript SDK',
  archStage1Sub: '0 runtime deps · Command Buffer + Zero-Copy Views',
  archStage2: 'Mojing Core (Rust + wgpu)',
  archStage2Sub: 'Standalone Rust Crate (crates.io/crates/mojing) · SlotMap · SAH BVH · glTF/HDR',
  archMojingPill: 'Powered by Mojing (Rust)',
  archMojingCta: 'Explore Mojing Rust Core →',
  archRustCallout:
    'Building a native Rust desktop, headless, or embedded 3D app? Use the underlying Mojing core directly via cargo add mojing.',
  archRustCalloutCta: 'Visit mojing.gpujs.org →',
  archStage3: '5-Pass HDR Render Graph',
  archStage3Sub: 'Shadow → Compute Cull → MSAA HDR → Karis Bloom → ACES/AgX',
  archStage4: 'WebGPU, Native & Mobile WebGL2',
  archStage4Sub: '328.3 KB Brotli WASM (SIMD128) · Metal / Vulkan / DX12 · 28 KB Lazy WebGL2',

  // Briefings & Docs section
  docsEyebrow: 'ENGINEERING BRIEFINGS',
  docsTitle: 'Deep-Dive Graphics & WebGPU Notes',
  docsSub:
    'Six concise technical briefings documenting the real production shaders, memory layouts, and WebGPU subtleties behind gpujs.',
  b1Title: 'wgpu Resource Model & Reverse-Z',
  b1Desc: 'Lifecycles, Swapchain safety, and why [1, 0] Reverse-Z eliminates Z-fighting.',
  b2Title: 'WGSL PBR & Compute HDR IBL',
  b2Desc: 'Cook-Torrance GGX, 16B alignment invariants, and GPU Compute cubemap prefiltering.',
  b3Title: 'GPU-Driven Culling & Indirect Draw',
  b3Desc: '6-plane sphere culling, atomic compaction, and WASM memory.grow() view rebinding.',
  b4Title: 'Render Graph, PCF Shadows & Bloom',
  b4Desc: 'Texel snapping, textureSampleCompareLevel uniformity, Karis Average, and AgX.',
  b5Title: 'Dual Picking & Custom WGSL',
  b5Desc: '8-bin flat SAH BVH, Rgba32Uint depth-bit packing, and push_error_scope isolation.',
  b6Title: 'WASM Budgeting & Packaging',
  b6Desc: 'Staying under 500 KB gzip with LTO + wasm-opt -Oz across npm, pnpm, and bun.',

  // Roadmap section (lockstep with packages/gpujs/package.json; verified by site-state.test.mjs)
  roadEyebrow: 'ROADMAP',
  roadTitle: 'Built for the Next Decade of Web 3D',
  roadV1Badge: 'v0.1.1 · Released',
  roadV1Title: 'PBR, 100k GPU Culling, Picking & Mobile WebGL2',
  roadV1Desc:
    'Cook-Torrance PBR, Compute IBL, glTF 2.0, Render Graph, PCF shadows, MSAA 4×, Bloom, ACES/AgX, SAH BVH + GPU ID picking, Custom WGSL, OrbitControls, and isolated lazy WebGL2 fallback.',
  roadV2Badge: 'v0.2 · Next',
  roadV2Title: 'Public Compute API & 3DGS',
  roadV2Desc:
    'First-class Compute Shader API (zero-copy StorageBuffer ↔ RenderPass), GPU Radix-Sort 3D Gaussian Splatting, million-point clouds, and node materials.',
  roadV3Badge: 'v0.3 · Horizon',
  roadV3Title: 'CAD & Digital Twin Scale',
  roadV3Desc:
    'Meshlets & hierarchical LOD, real-time clipping planes, wireframe/edge overlays, OffscreenCanvas Web Workers, and React/Vue adapters.',

  // Footer
  footerTagline: 'Open-source GPU-driven 3D engine in Rust, wgpu & TypeScript.',
  footerLicense: 'Dual-licensed under MIT OR Apache-2.0 · Created by',
} as const;

export type SiteI18nKey = keyof typeof EN_MESSAGES;

const ZH_MESSAGES: Record<SiteI18nKey, string> = {
  pageTitle: 'gpujs — 基于 Rust、wgpu 与 WebGPU 的现代 GPU-Driven 3D 渲染引擎',
  navFeatures: '核心特性',
  navShowcase: '效果展示',
  navBenchmarks: '性能对比',
  navExamples: '代码示例',
  navArchitecture: '架构原理',
  navDocs: '文档',
  navMojing: 'Mojing 墨经 ↗',
  navPlayground: '在线演示台',
  langToggle: 'EN',
  langToggleTitle: 'Switch to English',
  mobileMenuOpenAria: '打开导航菜单',
  mobileMenuCloseAria: '关闭导航菜单',
  mobileMenuAria: '移动端导航菜单',

  // Hero（与 packages/gpujs/package.json 版本号保持强一致，由 site-state.test.mjs 自动校验）
  heroBadge: 'v0.1.1 · 由 Mojing（Rust + wgpu）驱动 · 328.3 KB WASM Brotli',
  heroTitleA: 'GPU-Driven 现代 3D 引擎',
  heroTitleB: '原生为 WebGPU 与桌面而生',
  heroSubtitle:
    '基于 Rust + wgpu 打造内核，提供零运行时依赖的直观 TypeScript API —— 内置 Compute 视锥剔除、Cook-Torrance PBR、Reverse-Z 软阴影、双轨拾取与实时自定义 WGSL。',
  heroCtaPrimary: '启动在线 Playground',
  heroCtaSecondary: '快速上手',
  heroCopyInstall: '复制',
  heroCopied: '已复制！',
  heroLiveBadge: 'WebGPU 实时渲染 · 由 gpujs 驱动',
  heroFallbackBadge: '实机 WebGPU 录制预览',
  heroPureView: '纯净 3D',
  heroShowUi: '显示文字',
  heroOpenScene: '在 Playground 中打开 →',
  heroPrevAria: '上一个实时场景',
  heroNextAria: '下一个实时场景',

  // Hero 4 live scenes
  scene01Title: '10 万 GPU 驱动波浪海洋',
  scene01Tag: 'Compute 视锥剔除 · Indirect Draw',
  scene01Desc:
    '数万个动态金属渐变立方体通过零拷贝 WASM 线性内存直写（48B TRS），由 GPU 计算着色器实时视锥剔除并单次间接绘制。',
  scene01Hint: '移动鼠标可体验实时镜头视差 —— 画面正在你的显卡上通过 WebGPU 实时渲染。',

  scene02Title: '自定义 WGSL 与同步形变阴影',
  scene02Tag: 'Raw WGSL · PBR 钩子 · HDR 泛光',
  scene02Desc:
    '左侧为 Raw WGSL 菲涅尔扫描全息球，右侧为 PBR 钩子动态金属波浪，并在地面投射随形变实时摆动的 Reverse-Z PCF 软阴影。',
  scene02Hint: 'PBR 钩子自动无缝注入主渲染与阴影通道，并在非破坏性校验作用域内安全编译。',

  scene03Title: 'PBR、HDR IBL 与多级泛光',
  scene03Tag: 'Cook-Torrance · 4× MSAA · ACES / AgX',
  scene03Desc:
    '基于 Compute 预滤波 HDR IBL 环境照明的金属/粗糙度 PBR 校准阵列，搭配软阴影与 6 级 Karis 防闪烁泛光。',
  scene03Hint: '可直接点击下方按钮实时切换 ACES 电影曲线与 AgX 色调映射对比高光表现。',

  scene04Title: 'O(1) 实时 GPU 拾取交互',
  scene04Tag: 'Rgba32Uint ID-Buffer · CPU SAH BVH',
  scene04Desc:
    '直接点击本页背景中的任意 3D 立方体，即可触发真实 O(1) GPU ID-Buffer 单点拾取并反投影出精确世界坐标。',
  scene04Hint: '现在就用鼠标点一下画面中的任意立方体试试实时拾取！',

  // Hero stat strip
  statWasmLabel: 'WASM 核心体积（Brotli · 418.7 KB gzip）',
  statCullLabel: 'GPU 视锥剔除率',
  statDepsLabel: 'TS 外部运行时依赖',
  statBvhLabel: '5 万面 SAH BVH 求交',

  // Core Features section
  featEyebrow: '核心能力',
  featTitle: '现代图形学架构，零历史包袱',
  featSub: '从第一天起即围绕 WebGPU、StorageBuffer、Compute Shader 与 Reverse-Z 深度精度构建。',
  f1Title: 'GPU-Driven 实例化渲染',
  f1Desc:
    '通过零拷贝 Float32Array 视图向 WASM 线性内存直写 48 字节紧凑 TRS 变换；Compute Shader 执行 6 平面视锥剔除并单次 draw_indexed_indirect 绘制。',
  f2Title: '声明式 HDR Render Graph',
  f2Desc:
    '5-Pass 离屏 HDR 管线：Cook-Torrance GGX、Compute HDR IBL、纹素吸附 PCF 软阴影、4×/1× MSAA、6 级 Karis Bloom 与 ACES / AgX 色调映射。',
  f3Title: 'Rust 原生资产解码管线',
  f3Desc:
    '在 Rust/WASM 内部原生解码 glTF 2.0（.glb）、Radiance（.hdr）、PNG/JPEG/WebP 纹理，并通过 GPU Compute 自动生成多级 Mipmap。',
  f4Title: 'CPU + GPU 双轨拾取',
  f4Desc:
    '按需懒构建的扁平 8-bin SAH BVH（5 万面精确求交 < 0.5 ms），配合 O(1) Rgba32Uint 单像素点选与海量实例矩形框选。',
  f5Title: '双模式自定义 WGSL',
  f5Desc:
    '支持编写完整 Raw WGSL 或简洁的 PBR 钩子（自动继承 PBR 光照、IBL、Bloom 与同步形变阴影），具备非破坏性错误隔离。',
  f6Title: 'WebGPU、桌面原生与移动端 WebGL2',
  f6Desc:
    '同一套 Rust wgpu 内核同时运行于浏览器 WebGPU 与桌面 Metal / Vulkan / DX12（配套 Golden Image 回归），移动端无 WebGPU 时自动懒加载 28 KB 隔离式 WebGL2 后端。',

  // Showcase gallery section
  showEyebrow: '场景画廊',
  showTitle: '全套交互式演示，实测锁定 60 FPS',
  showSub: '每项核心能力均提供交互式 Playground 实机演示与自动化无头 GPU 测试验证。',
  showCard1Title: 'PBR、HDR IBL 与 glTF 2.0',
  showCard1Desc:
    'Rust 原生解码 Khronos DamagedHelmet.glb，叠加旋转 Poisson PCF 软阴影、4× MSAA 与多级 Bloom。',
  showCard2Title: '10 万实例 GPU 视锥剔除',
  showCard2Desc:
    '冻结视锥模式直观展示被 GPU 剔除的视锥切面，并支持实时 reserve(200k) 线性内存扩容压测。',
  showCard3Title: '双轨拾取（10 万框选 + BVH）',
  showCard3Desc:
    '左键 O(1) GPU pick()、Shift+拖拽 pickRect() 框选高亮，以及 0.10 ms CPU BVH 悬停法线指示。',
  showCard4Title: 'Raw WGSL 与 PBR 钩子着色器',
  showCard4Desc:
    '动态形变波浪同步投射扭动 PCF 软阴影，并演示损坏 WGSL 的非破坏性错误捕获恢复。',
  showOpenDemo: '打开演示 →',

  // Benchmarks section
  benchEyebrow: '性能实测',
  benchTitle: '透明、可复现的跨引擎性能对比',
  benchSub:
    'Apple Silicon Chrome WebGPU 实测（100,000 动态 PBR 立方体、1675×1072px、1× MSAA、关闭 Bloom、统一几何体/随机种子/波浪方程，跳过首 1 秒预热）。',
  benchBarCullTitle: '每帧实际绘制实例数（越低 = GPU 顶点负载越小）',
  benchGpujsCull: 'gpujs（GPU 剔除）',
  benchGpujsCullVal: '30,012（剔除 70%）',
  benchBarBwTitle: '每帧 CPU → GPU 上传带宽（越低 = 总线占用越低）',
  benchBwGpujsVal: '4.8 MB / 帧',
  benchBwThreeVal: '6.4 MB / 帧',
  benchBarCpuTitle: '单帧 CPU 总耗时：更新 + 提交（越低 = 主线程余量越大）',
  benchFootnote:
    '60 Hz VSync 下三者对 12 面简易方块均在 16.67 ms 内完成（~59.9 FPS）。gpujs 凭借 70% GPU 视锥剔除（减少 3.3 倍顶点着色）与 25% 更低上传带宽（4.8 vs 6.4 MB/帧），在中高模、多阴影与移动端 GPU 场景下优势会成倍放大。',
  benchRunOwn: '亲自运行三引擎实机对比 →',

  // Code DX section
  codeEyebrow: '开发体验',
  codeTitle: '熟悉的心智模型，现代引擎的性能',
  codeSub:
    '零外部 npm 运行时依赖：常规场景自动合批进二进制 Command Buffer，海量实例直写 WASM 线性内存。',
  codeTabPbr: '极简 PBR',
  codeTabInst: '10 万实例化',
  codeTabPick: '双轨拾取',
  codeTabWgsl: '自定义 WGSL',

  // Architecture section
  archEyebrow: '系统架构',
  archTitle: '一套 Rust 内核，双层零开销桥接',
  archSub:
    '常规场景变更合批为 4 字节对齐二进制 Command Buffer（每帧仅 1 次 FFI），InstancedPool 直写 WASM 线性内存。',
  archStage1: 'TypeScript SDK',
  archStage1Sub: '零运行时依赖 · 批处理 Command Buffer + 零拷贝视图',
  archStage2: 'Mojing 墨经内核（Rust + wgpu）',
  archStage2Sub: '独立 Rust Crate（crates.io/crates/mojing）· SlotMap · SAH BVH · glTF/HDR',
  archMojingPill: 'Powered by Mojing（Rust 内核）',
  archMojingCta: '探索 Mojing 墨经引擎 →',
  archRustCallout:
    '正在开发 Rust 原生桌面、无头离屏或嵌入式 3D 应用？可直接通过 cargo add mojing 使用独立底层渲染内核。',
  archRustCalloutCta: '访问 mojing.gpujs.org →',
  archStage3: '5-Pass HDR Render Graph',
  archStage3Sub: '阴影 → Compute 剔除 → MSAA HDR → Karis Bloom → ACES/AgX',
  archStage4: 'WebGPU、桌面原生与移动 WebGL2',
  archStage4Sub: '328.3 KB Brotli WASM（SIMD128）· Metal / Vulkan / DX12 · 28 KB 懒加载 WebGL2',

  // Briefings & Docs section
  docsEyebrow: '工程技术简报',
  docsTitle: 'WebGPU 与现代图形学深度笔记',
  docsSub: '6 篇结合真实生产代码的深度技术简报，覆盖着色器内存布局、剔除管线与 WASM 极致瘦身。',
  b1Title: 'wgpu 资源模型与 Reverse-Z',
  b1Desc: '渲染管线生命周期、Swapchain 安全重建与 [1, 0] Reverse-Z 精度原理。',
  b2Title: 'WGSL PBR 与 Compute HDR IBL',
  b2Desc: 'Cook-Torrance GGX、16 字节对齐红线与 Compute 立方体贴图预滤波。',
  b3Title: 'GPU-Driven 剔除与间接绘制',
  b3Desc: '6 平面包围球剔除、原子压缩与 WASM memory.grow() 视图自动重绑定。',
  b4Title: 'Render Graph、PCF 阴影与 Bloom',
  b4Desc: '纹素吸附、textureSampleCompareLevel 一致性控制流、Karis Average 与 AgX。',
  b5Title: '双轨拾取与自定义 WGSL',
  b5Desc: '8-bin 扁平 SAH BVH、Rgba32Uint 深度位打包与 push_error_scope 错误隔离。',
  b6Title: 'WASM 体积审计与多包管理器分发',
  b6Desc: 'LTO + wasm-opt -Oz 守住 500 KB gzip 红线，覆盖 npm / pnpm / bun 矩阵。',

  // Roadmap section（版本号与 packages/gpujs/package.json 自动对齐）
  roadEyebrow: '版本路线图',
  roadTitle: '面向未来十年的 Web 3D 渲染底座',
  roadV1Badge: 'v0.1.1 · 已发布',
  roadV1Title: 'PBR、10 万 GPU 剔除、双轨拾取与移动 WebGL2',
  roadV1Desc:
    'Cook-Torrance PBR、Compute IBL、glTF 2.0、Render Graph、PCF 软阴影、4× MSAA、Karis Bloom、ACES/AgX、SAH BVH + GPU ID 拾取、自定义 WGSL、OrbitControls 与隔离式懒加载 WebGL2。',
  roadV2Badge: 'v0.2 · 下一里程碑',
  roadV2Title: '一等公民 Compute API 与 3DGS',
  roadV2Desc:
    '开放通用 Compute Shader API（StorageBuffer 与 RenderPass 零拷贝互通）、原生 GPU Radix Sort 3DGS、百万级点云渲染与声明式节点材质原型。',
  roadV3Badge: 'v0.3 · 长期规划',
  roadV3Title: '工业 CAD 与数字孪生大场景',
  roadV3Desc:
    'Meshlet 与层次 LOD、实时剖切平面、高质量线框与边缘轮廓渲染、OffscreenCanvas Web Worker 多线程以及 React / Vue 生态适配。',

  // Footer
  footerTagline: '基于 Rust、wgpu 与 TypeScript 的开源 GPU-Driven 3D 渲染引擎。',
  footerLicense: 'MIT 或 Apache-2.0 双协议开源 · 作者',
};

export const SITE_MESSAGES: Record<SiteLocale, Record<SiteI18nKey, string>> = {
  en: EN_MESSAGES,
  zh: ZH_MESSAGES,
};

export const HERO_SCENES: readonly HeroSceneMeta[] = [
  {
    id: 'wave-100k',
    indexLabel: '01',
    playgroundDemo: 'instancing',
    poster: './assets/gpu-culling-100k.png',
    videoMp4: './media/hero-wave.mp4',
    videoWebm: './media/hero-wave.webm',
    titleKey: 'scene01Title',
    tagKey: 'scene01Tag',
    descKey: 'scene01Desc',
    hintKey: 'scene01Hint',
  },
  {
    id: 'custom-wgsl',
    indexLabel: '02',
    playgroundDemo: 'custom-wgsl',
    poster: './assets/custom-wgsl-shaders.png',
    videoMp4: './media/hero-wgsl.mp4',
    videoWebm: './media/hero-wgsl.webm',
    titleKey: 'scene02Title',
    tagKey: 'scene02Tag',
    descKey: 'scene02Desc',
    hintKey: 'scene02Hint',
  },
  {
    id: 'pbr-studio',
    indexLabel: '03',
    playgroundDemo: 'pbr',
    poster: './assets/pbr-gltf-helmet.png',
    videoMp4: './media/hero-pbr.mp4',
    videoWebm: './media/hero-pbr.webm',
    titleKey: 'scene03Title',
    tagKey: 'scene03Tag',
    descKey: 'scene03Desc',
    hintKey: 'scene03Hint',
  },
  {
    id: 'live-picking',
    indexLabel: '04',
    playgroundDemo: 'picking',
    poster: './assets/dual-picking-100k.png',
    videoMp4: './media/hero-picking.mp4',
    videoWebm: './media/hero-picking.webm',
    titleKey: 'scene04Title',
    tagKey: 'scene04Tag',
    descKey: 'scene04Desc',
    hintKey: 'scene04Hint',
  },
] as const;

export const CODE_EXAMPLES: readonly CodeExampleMeta[] = [
  {
    id: 'pbr',
    labelKey: 'codeTabPbr',
    file: 'pbr-shadows.ts',
    code: `import {
  BoxGeometry, DirectionalLight, Mesh, OrbitControls,
  PbrMaterial, PerspectiveCamera, Scene, WebGPURenderer,
} from '@gpujs-org/core';

const renderer = await WebGPURenderer.create(canvas, { autoResize: true });
renderer.setMsaa(4);
renderer.setToneMapping('aces');
renderer.setBloom({ enabled: true, intensity: 0.35 });

const scene = new Scene();
scene.background = { type: 'skybox', blur: 0.3, intensity: 0.9 };
scene.add(new DirectionalLight({ direction: [0.5, 0.85, 0.4], intensity: 2.6, castShadow: true }));

const camera = new PerspectiveCamera(45, canvas.width / canvas.height, 0.05, 50_000);
camera.position.set(0, 2.2, 6);
const controls = new OrbitControls(camera, canvas);

const cube = new Mesh(
  BoxGeometry.create(1.2, 1.2, 1.2),
  new PbrMaterial({ baseColor: [0.92, 0.72, 0.34, 1], metallic: 0.85, roughness: 0.2 }),
);
scene.add(cube);

renderer.setAnimationLoop((dt, elapsed) => {
  cube.rotation.set(elapsed * 0.5, elapsed * 0.8, 0);
  controls.update(dt);
  renderer.render(scene, camera);
});`,
  },
  {
    id: 'instancing',
    labelKey: 'codeTabInst',
    file: 'instancing-100k.ts',
    code: `import { BoxGeometry, DirtyMask, PbrMaterial } from '@gpujs-org/core';

// Zero-copy WASM linear-memory pool: 48 B/instance TRS + GPU compute frustum culling
const pool = scene.createInstancedPool({
  geometry: BoxGeometry.create(0.5, 0.5, 0.5),
  material: new PbrMaterial({ metallic: 0.72, roughness: 0.28 }),
  capacity: 100_000,
  transformMode: 'trs',
  gpuCulling: true,
});
pool.setCount(100_000);

pool.writeTransforms((f32, count, stride) => {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const x = ((i % 316) - 158) * 0.92;
    const z = (Math.floor(i / 316) - 158) * 0.92;
    f32[o] = x;
    f32[o + 1] = Math.sin(x * 0.08 + elapsed) * Math.cos(z * 0.08 + elapsed) * 4.5;
    f32[o + 2] = z;
    f32[o + 7] = 1; // unit quaternion w
    f32[o + 8] = f32[o + 9] = f32[o + 10] = 1;
  }
});
pool.markDirtyRange(0, 100_000, DirtyMask.TRANSFORMS);`,
  },
  {
    id: 'picking',
    labelKey: 'codeTabPick',
    file: 'dual-picking.ts',
    code: `import { PerspectiveCamera, Scene, WebGPURenderer } from '@gpujs-org/core';

// 1) O(1) GPU ID-Buffer single-pixel pick with Reverse-Z world-position reconstruction
const gpuHit = await renderer.pick(cssX, cssY, camera);
if (gpuHit) {
  console.log(gpuHit.nodeId, gpuHit.instanceId, gpuHit.worldPosition);
}

// 2) O(1) GPU marquee box pick across 100,000 instances (deduplicated)
const selected = await renderer.pickRect(boxX, boxY, boxW, boxH, camera);

// 3) Synchronous CPU SAH BVH raycast (< 0.5 ms on 50k triangles)
const ray = camera.screenPointToRay(cssX, cssY, cssWidth, cssHeight);
const hits = scene.raycast(ray, { maxDistance: 500 });
// -> [{ nodeId, distance, point, normal, uv, triangleIndex }]`,
  },
  {
    id: 'wgsl',
    labelKey: 'codeTabWgsl',
    file: 'custom-wgsl-hook.ts',
    code: `import { CustomShaderMaterial, Mesh, PlaneGeometry } from '@gpujs-org/core';

// PBR Hook mode: displace geometry AND automatically displace Reverse-Z PCF shadows
const waveMat = new CustomShaderMaterial({
  mode: 'pbr-hook',
  vertexHookWgsl: \`
    fn hook_vertex(v: PbrHookVertexInput) -> vec3<f32> {
      let w = sin(v.position.x * 2.1 + v.time * 2.2) * cos(v.position.y * 2.1 - v.time * 1.6);
      return vec3<f32>(0.0, 0.0, w * custom[0].x);
    }
  \`,
  baseColor: [0.22, 0.48, 0.92, 1.0],
  metallic: 0.88,
  roughness: 0.22,
  uniforms: { params: [0.42, 0.9, 0, 0] },
});

// Non-destructive WebGPU validation scope -> GpuJsError('SHADER_COMPILATION_ERROR')
await renderer.compileCustomMaterial(waveMat);
scene.add(new Mesh(PlaneGeometry.create(3.4, 3.4, 56, 56), waveMat));`,
  },
] as const;

export function resolveInitialSiteLocale(stored: string | null | undefined): SiteLocale {
  if (stored === 'en' || stored === 'zh') return stored;
  return DEFAULT_SITE_LOCALE;
}

export function toggleSiteLocale(locale: SiteLocale): SiteLocale {
  return locale === 'en' ? 'zh' : 'en';
}

export function buildPlaygroundUrl(
  demo: 'pbr' | 'instancing' | 'benchmark' | 'picking' | 'custom-wgsl' | 'hierarchy',
): string {
  return `./playground/?demo=${demo}`;
}

export function buildDocsUrl(locale: SiteLocale, subPath = ''): string {
  const clean = subPath.replace(/^\/+/, '');
  const prefix = locale === 'zh' ? './docs/zh/' : './docs/';
  return `${prefix}${clean}`;
}

export function buildMojingUrl(locale: SiteLocale): string {
  return `https://mojing.gpujs.org/?lang=${locale === 'zh' ? 'zh' : 'en'}`;
}

export interface SiteI18nController {
  getLocale(): SiteLocale;
  setLocale(locale: SiteLocale): void;
  toggle(): SiteLocale;
  t(key: SiteI18nKey): string;
  onChange(listener: (locale: SiteLocale) => void): () => void;
  applyToDocument(doc: Document): void;
}

export function createSiteI18n(
  storage?: StorageLike | null,
  search = '',
): SiteI18nController {
  const queryLang = search ? new URLSearchParams(search).get('lang') : null;
  let saved: string | null = null;
  try {
    saved =
      storage?.getItem(SITE_LOCALE_KEY) ?? storage?.getItem(LEGACY_SITE_LOCALE_KEY) ?? null;
  } catch {
    saved = null;
  }
  let locale = resolveInitialSiteLocale(queryLang === 'zh' || queryLang === 'en' ? queryLang : saved);
  if (queryLang === 'zh' || queryLang === 'en') {
    try {
      storage?.setItem(SITE_LOCALE_KEY, locale);
    } catch {
      // Ignore private-mode storage failures.
    }
  }
  const listeners = new Set<(loc: SiteLocale) => void>();

  const setLocale = (next: SiteLocale) => {
    if (locale === next) return;
    locale = next;
    try {
      storage?.setItem(SITE_LOCALE_KEY, next);
    } catch {
      // Ignore private-mode storage failures.
    }
    for (const cb of listeners) cb(locale);
  };

  return {
    getLocale: () => locale,
    setLocale,
    toggle: () => {
      const next = toggleSiteLocale(locale);
      setLocale(next);
      return next;
    },
    t: (key) => SITE_MESSAGES[locale][key],
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    applyToDocument(doc) {
      doc.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
      doc.title = SITE_MESSAGES[locale].pageTitle;
      for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n]')) {
        const key = el.dataset.i18n as SiteI18nKey | undefined;
        if (key && key in SITE_MESSAGES[locale]) {
          el.textContent = SITE_MESSAGES[locale][key];
        }
      }
      for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
        const key = el.dataset.i18nTitle as SiteI18nKey | undefined;
        if (key && key in SITE_MESSAGES[locale]) {
          el.title = SITE_MESSAGES[locale][key];
        }
      }
      for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
        const key = el.dataset.i18nAria as SiteI18nKey | undefined;
        if (key && key in SITE_MESSAGES[locale]) {
          el.setAttribute('aria-label', SITE_MESSAGES[locale][key]);
        }
      }
      for (const el of doc.querySelectorAll<HTMLAnchorElement>('a[data-docs-path]')) {
        el.href = buildDocsUrl(locale, el.dataset.docsPath ?? '');
      }
      for (const el of doc.querySelectorAll<HTMLAnchorElement>('a[data-mojing-link]')) {
        el.href = buildMojingUrl(locale);
      }
    },
  };
}

/** Manual horizontal carousel state machine with directional tracking and wrap-around. */
export class HeroCarouselState {
  private readonly count: number;
  private _index = 0;
  private _direction: SlideDirection = 'next';

  constructor(count: number) {
    this.count = Math.max(1, count);
  }

  get index(): number {
    return this._index;
  }

  get direction(): SlideDirection {
    return this._direction;
  }

  next(): number {
    this._direction = 'next';
    this._index = (this._index + 1) % this.count;
    return this._index;
  }

  prev(): number {
    this._direction = 'prev';
    this._index = (this._index - 1 + this.count) % this.count;
    return this._index;
  }

  goTo(target: number): number {
    const clamped = ((target % this.count) + this.count) % this.count;
    if (clamped === this._index) return this._index;
    this._direction = clamped > this._index ? 'next' : 'prev';
    this._index = clamped;
    return this._index;
  }
}

/** State machine for the responsive mobile hamburger navigation drawer. */
export class MobileMenuState {
  private _open = false;
  private readonly desktopBreakpointPx: number;
  private readonly listeners = new Set<(open: boolean) => void>();

  constructor(desktopBreakpointPx = 980) {
    this.desktopBreakpointPx = desktopBreakpointPx;
  }

  get isOpen(): boolean {
    return this._open;
  }

  private setOpen(next: boolean): boolean {
    if (this._open === next) return this._open;
    this._open = next;
    for (const cb of this.listeners) cb(this._open);
    return this._open;
  }

  open(): boolean {
    return this.setOpen(true);
  }

  close(): boolean {
    return this.setOpen(false);
  }

  toggle(): boolean {
    return this.setOpen(!this._open);
  }

  handleViewportResize(viewportWidth: number): boolean {
    if (viewportWidth > this.desktopBreakpointPx) {
      return this.close();
    }
    return this._open;
  }

  onChange(listener: (open: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
