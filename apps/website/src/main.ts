import type { ToneMappingMode } from '@gpujs-org/core';

import { type HeroStageController, createHeroStage } from './hero-stage.js';
import {
  CODE_EXAMPLES,
  HERO_SCENES,
  HeroCarouselState,
  MobileMenuState,
  SITE_LOCALE_KEY,
  type SlideDirection,
  buildPlaygroundUrl,
  createSiteI18n,
  resolveInitialSiteLocale,
} from './site-state.js';

const i18n = createSiteI18n(
  typeof localStorage !== 'undefined' ? localStorage : null,
  typeof window !== 'undefined' ? window.location.search : '',
);
const carousel = new HeroCarouselState(HERO_SCENES.length);
const mobileMenu = new MobileMenuState(980);

/** Lightweight, zero-dependency syntax highlighter for the DX TypeScript code panel. */
function highlightTs(src: string): string {
  const esc = src.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(
    /(\/\/[^\n]*|'(?:\\.|[^'])*'|`[\s\S]*?`|\b(?:import|from|const|let|await|async|new|for|if|return)\b|\b(?:WebGPURenderer|Scene|PerspectiveCamera|OrbitControls|DirectionalLight|Mesh|BoxGeometry|PlaneGeometry|PbrMaterial|CustomShaderMaterial|DirtyMask)\b|\b\d+(?:[._]\d+)*\b)/g,
    (m) => {
      if (m.startsWith('//')) return `<span class="tok-cm">${m}</span>`;
      if (m.startsWith("'") || m.startsWith('`')) return `<span class="tok-str">${m}</span>`;
      if (/^\d/.test(m)) return `<span class="tok-num">${m}</span>`;
      if (/^[A-Z]/.test(m)) return `<span class="tok-ty">${m}</span>`;
      return `<span class="tok-kw">${m}</span>`;
    },
  );
}

async function bootstrap() {
  i18n.applyToDocument(document);

  const heroSection = document.getElementById('top')!;
  const heroCanvas = document.getElementById('hero-canvas') as HTMLCanvasElement;
  const fallbackVideo = document.getElementById('hero-fallback-video') as HTMLVideoElement;

  const btnLang = document.getElementById('btn-site-lang') as HTMLButtonElement;
  const btnMobileMenu = document.getElementById('btn-mobile-menu') as HTMLButtonElement | null;
  const mobileNavDrawer = document.getElementById('mobile-nav-drawer');
  const mobileNavBackdrop = document.getElementById('mobile-nav-backdrop');
  const btnPrev = document.getElementById('btn-hero-prev') as HTMLButtonElement;
  const btnNext = document.getElementById('btn-hero-next') as HTMLButtonElement;
  const btnPure = document.getElementById('btn-pure-3d') as HTMLButtonElement;
  const btnCopyInstall = document.getElementById('btn-copy-install') as HTMLButtonElement;
  const btnCopyCode = document.getElementById('btn-copy-code') as HTMLButtonElement;

  const sceneInfoCard = document.getElementById('scene-info-card')!;
  const sceneNum = document.getElementById('scene-num')!;
  const sceneTitle = document.getElementById('scene-title')!;
  const sceneTag = document.getElementById('scene-tag')!;
  const sceneDesc = document.getElementById('scene-desc')!;
  const sceneHint = document.getElementById('scene-hint')!;
  const sceneOpenLink = document.getElementById('scene-open-link') as HTMLAnchorElement;
  const sceneTonemapBar = document.getElementById('scene-tonemap-bar')!;
  const heroPrimaryCta = document.getElementById('hero-primary-cta') as HTMLAnchorElement;
  const heroLiveText = document.getElementById('hero-live-text')!;
  const heroLiveDot = document.getElementById('hero-live-dot')!;
  const heroPickToast = document.getElementById('hero-pick-toast')!;

  const sceneTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.scene-tab'));
  const codeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.code-tab'));
  const codeFilename = document.getElementById('code-filename')!;
  const codeContent = document.getElementById('code-content')!;

  let stage: HeroStageController | null = null;
  let isLiveWebGpu = false;
  let pure3d = false;
  let activeCodeId: (typeof CODE_EXAMPLES)[number]['id'] = 'pbr';

  const renderCodeExample = (id: (typeof CODE_EXAMPLES)[number]['id']) => {
    activeCodeId = id;
    const item = CODE_EXAMPLES.find((c) => c.id === id) ?? CODE_EXAMPLES[0];
    codeFilename.textContent = item.file;
    codeContent.innerHTML = highlightTs(item.code);
    for (const tab of codeTabs) {
      tab.classList.toggle('active', tab.dataset.code === id);
    }
  };
  renderCodeExample('pbr');

  for (const tab of codeTabs) {
    tab.addEventListener('click', () => {
      const id = tab.dataset.code as (typeof CODE_EXAMPLES)[number]['id'] | undefined;
      if (id) renderCodeExample(id);
    });
  }

  const flashCopy = (btn: HTMLButtonElement, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    btn.textContent = i18n.t('heroCopied');
    setTimeout(() => {
      btn.textContent = i18n.t('heroCopyInstall');
    }, 1500);
  };
  btnCopyInstall.addEventListener('click', () =>
    flashCopy(btnCopyInstall, 'npm install @gpujs-org/core'),
  );
  btnCopyCode.addEventListener('click', () => {
    const item = CODE_EXAMPLES.find((c) => c.id === activeCodeId) ?? CODE_EXAMPLES[0];
    flashCopy(btnCopyCode, item.code);
  });

  const updateFallbackVideo = (meta: (typeof HERO_SCENES)[number]) => {
    if (isLiveWebGpu) return;
    fallbackVideo.poster = meta.poster;
    fallbackVideo.innerHTML =
      `<source src="${meta.videoMp4}" type="video/mp4" />` +
      `<source src="${meta.videoWebm}" type="video/webm" />`;
    fallbackVideo.load();
    void fallbackVideo.play().catch(() => {});
  };

  const renderHeroSceneUi = (animateDirection?: SlideDirection) => {
    const meta = HERO_SCENES[carousel.index];
    sceneNum.textContent = meta.indexLabel;
    sceneTitle.textContent = i18n.t(meta.titleKey);
    sceneTag.textContent = i18n.t(meta.tagKey);
    sceneDesc.textContent = i18n.t(meta.descKey);
    sceneHint.textContent = i18n.t(meta.hintKey);
    const deepUrl = buildPlaygroundUrl(meta.playgroundDemo);
    sceneOpenLink.href = deepUrl;
    heroPrimaryCta.href = deepUrl;
    sceneTonemapBar.style.display = meta.id === 'pbr-studio' ? 'inline-flex' : 'none';
    if (meta.id !== 'live-picking') {
      heroPickToast.classList.remove('visible');
    }

    for (let i = 0; i < sceneTabs.length; i++) {
      const active = i === carousel.index;
      sceneTabs[i].classList.toggle('active', active);
      sceneTabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }

    if (animateDirection) {
      sceneInfoCard.classList.remove('slide-next', 'slide-prev');
      // Force CSS reflow to restart directional horizontal animation cleanly
      void sceneInfoCard.offsetWidth;
      sceneInfoCard.classList.add(animateDirection === 'next' ? 'slide-next' : 'slide-prev');
    }

    if (!isLiveWebGpu) {
      updateFallbackVideo(meta);
    }
  };

  const commitSlideChange = (dir: SlideDirection) => {
    const meta = HERO_SCENES[carousel.index];
    renderHeroSceneUi(dir);
    stage?.switchScene(meta.id, dir);
  };

  btnPrev.addEventListener('click', () => {
    carousel.prev();
    commitSlideChange('prev');
  });
  btnNext.addEventListener('click', () => {
    carousel.next();
    commitSlideChange('next');
  });

  for (const tab of sceneTabs) {
    tab.addEventListener('click', () => {
      const target = Number(tab.dataset.slide ?? 0);
      if (target === carousel.index) return;
      carousel.goTo(target);
      commitSlideChange(carousel.direction);
    });
  }

  const syncMobileMenuUi = (open: boolean) => {
    if (btnMobileMenu) {
      btnMobileMenu.classList.toggle('open', open);
      btnMobileMenu.setAttribute('aria-expanded', open ? 'true' : 'false');
      btnMobileMenu.setAttribute(
        'aria-label',
        open ? i18n.t('mobileMenuCloseAria') : i18n.t('mobileMenuOpenAria'),
      );
    }
    if (mobileNavDrawer) {
      mobileNavDrawer.classList.toggle('open', open);
      mobileNavDrawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    if (mobileNavBackdrop) {
      mobileNavBackdrop.hidden = !open;
      mobileNavBackdrop.classList.toggle('open', open);
    }
    document.body.classList.toggle('mobile-menu-open', open);
  };

  mobileMenu.onChange(syncMobileMenuUi);
  syncMobileMenuUi(false);

  btnMobileMenu?.addEventListener('click', () => {
    mobileMenu.toggle();
  });
  mobileNavBackdrop?.addEventListener('click', () => {
    mobileMenu.close();
  });
  if (mobileNavDrawer) {
    for (const link of mobileNavDrawer.querySelectorAll<HTMLAnchorElement>('a')) {
      link.addEventListener('click', () => {
        mobileMenu.close();
      });
    }
  }
  window.addEventListener('resize', () => {
    mobileMenu.handleViewportResize(window.innerWidth);
  });

  // Keyboard Escape closes mobile drawer; ← / → switches Hero scenes when near top
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mobileMenu.isOpen) {
      mobileMenu.close();
      btnMobileMenu?.focus();
      return;
    }
    if (window.scrollY > window.innerHeight * 0.7) return;
    if (e.key === 'ArrowRight') {
      carousel.next();
      commitSlideChange('next');
    } else if (e.key === 'ArrowLeft') {
      carousel.prev();
      commitSlideChange('prev');
    }
  });

  // Touch swipe horizontal switching on mobile/tablet
  let touchStartX: number | null = null;
  heroSection.addEventListener(
    'touchstart',
    (e) => {
      touchStartX = e.touches[0]?.clientX ?? null;
    },
    { passive: true },
  );
  heroSection.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null) return;
      const endX = e.changedTouches[0]?.clientX ?? touchStartX;
      const dx = endX - touchStartX;
      touchStartX = null;
      if (Math.abs(dx) > 48) {
        if (dx < 0) {
          carousel.next();
          commitSlideChange('next');
        } else {
          carousel.prev();
          commitSlideChange('prev');
        }
      }
    },
    { passive: true },
  );

  // Inline ACES / AgX tone mapping toggle on Scene 03
  for (const btn of sceneTonemapBar.querySelectorAll<HTMLButtonElement>('[data-tm]')) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.tm as ToneMappingMode;
      stage?.setToneMapping(mode);
      for (const b of sceneTonemapBar.querySelectorAll<HTMLButtonElement>('[data-tm]')) {
        b.classList.toggle('active', b === btn);
      }
    });
  }

  // Pure 3D view toggle (hides Hero copy so visitors can inspect the live WebGPU canvas unobstructed)
  btnPure.addEventListener('click', () => {
    pure3d = !pure3d;
    heroSection.classList.toggle('hero--pure', pure3d);
    btnPure.textContent = pure3d ? i18n.t('heroShowUi') : i18n.t('heroPureView');
  });

  // Language switcher (EN default <-> 中文), plus BFCache (`pageshow`) & cross-tab `storage` sync
  const applyLocaleUi = () => {
    i18n.applyToDocument(document);
    btnPure.textContent = pure3d ? i18n.t('heroShowUi') : i18n.t('heroPureView');
    syncMobileMenuUi(mobileMenu.isOpen);
    renderHeroSceneUi();
    if (!isLiveWebGpu) {
      heroLiveText.textContent = i18n.t('heroFallbackBadge');
    }
  };
  const syncLocaleFromStorage = () => {
    try {
      const stored = localStorage.getItem(SITE_LOCALE_KEY);
      if (stored === 'en' || stored === 'zh') {
        const next = resolveInitialSiteLocale(stored);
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
    if (e.key === SITE_LOCALE_KEY) syncLocaleFromStorage();
  });

  renderHeroSceneUi();

  // Attempt LIVE WebGPU Hero powered directly by gpujs; seamlessly fall back to recorded looping
  // video + poster if WebGPU is unavailable or user prefers reduced motion.
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (!prefersReduced) {
    try {
      stage = await createHeroStage(heroCanvas, {
        onTelemetry: (t) => {
          const loc = i18n.getLocale();
          const cullPart =
            t.totalInstances > 0
              ? loc === 'zh'
                ? ` · 剔除 ${(t.culledRatio * 100).toFixed(0)}%`
                : ` · Culled ${(t.culledRatio * 100).toFixed(0)}%`
              : '';
          heroLiveText.textContent =
            loc === 'zh'
              ? `WebGPU 实时 · ${t.fps.toFixed(1)} FPS · ${t.drawCalls} 次绘制${cullPart}`
              : `LIVE WebGPU · ${t.fps.toFixed(1)} FPS · ${t.drawCalls} draw(s)${cullPart}`;
        },
        onPick: (hit) => {
          const loc = i18n.getLocale();
          if (hit) {
            const p = hit.worldPosition.map((v) => v.toFixed(2)).join(', ');
            heroPickToast.textContent =
              loc === 'zh'
                ? `GPU 拾取 (${hit.ms.toFixed(1)} ms)：实例 #${hit.instanceId} · 坐标 (${p})`
                : `GPU pick (${hit.ms.toFixed(1)} ms): instance #${hit.instanceId} · pos (${p})`;
          } else {
            heroPickToast.textContent =
              loc === 'zh' ? '点击到了背景区域，请点击任意立方体' : 'Clicked background — click any cube';
          }
          heroPickToast.classList.add('visible');
        },
      });
      isLiveWebGpu = true;
      heroCanvas.classList.add('ready');

      // Pause Hero WebGPU rendering automatically when scrolled out of viewport
      const observer = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting);
          stage?.setVisible(visible);
        },
        { threshold: 0.05 },
      );
      observer.observe(heroSection);
    } catch {
      isLiveWebGpu = false;
    }
  }

  if (!isLiveWebGpu) {
    fallbackVideo.classList.add('active');
    heroLiveDot.style.background = '#58a6ff';
    heroLiveDot.style.boxShadow = '0 0 8px #58a6ff';
    heroLiveText.textContent = i18n.t('heroFallbackBadge');
    updateFallbackVideo(HERO_SCENES[carousel.index]);
  }
}

void bootstrap();
