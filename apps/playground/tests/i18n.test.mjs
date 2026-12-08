import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_LOCALE,
  HudCollapseState,
  I18N_MESSAGES,
  LOCALE_STORAGE_KEY,
  createI18n,
  formatBenchTelemetry,
  formatBrokenShaderCaught,
  formatCpuBvhHit,
  formatGpuPickHit,
  formatGpuPickNull,
  formatGpuPickRect,
  formatInstancingTelemetry,
  formatStats,
  parseBackendQueryParam,
  resolveBackTarget,
  resolveInitialLocale,
  toggleLocale,
} from '../src/i18n.ts';

test('defaults to English (en) to match website homepage and resolves stored locale safely', () => {
  assert.equal(DEFAULT_LOCALE, 'en');
  assert.equal(LOCALE_STORAGE_KEY, 'gpujs.locale');
  assert.equal(resolveInitialLocale(null), 'en');
  assert.equal(resolveInitialLocale(''), 'en');
  assert.equal(resolveInitialLocale('fr'), 'en');
  assert.equal(resolveInitialLocale('zh'), 'zh');
  assert.equal(resolveInitialLocale('en'), 'en');
  assert.equal(toggleLocale('zh'), 'en');
  assert.equal(toggleLocale('en'), 'zh');
});

test('zh and en dictionaries have identical keys and non-empty translations', () => {
  const zhKeys = Object.keys(I18N_MESSAGES.zh).sort();
  const enKeys = Object.keys(I18N_MESSAGES.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(zhKeys.length >= 44, `Expected comprehensive dictionary, got ${zhKeys.length} keys`);
  for (const key of zhKeys) {
    assert.ok(I18N_MESSAGES.zh[key].trim().length > 0, `Empty zh string for key: ${key}`);
    assert.ok(I18N_MESSAGES.en[key].trim().length > 0, `Empty en string for key: ${key}`);
  }
});

test('createI18n resolves ?lang= > shared gpujs.locale > legacy keys > en default and persists to shared key', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  // Fresh visit defaults to English (matching homepage)
  const i18n = createI18n(storage);
  assert.equal(i18n.getLocale(), 'en');
  assert.equal(i18n.t('labelDemo'), 'Demo');

  const events = [];
  i18n.onChange((loc) => events.push(loc));

  i18n.toggle();
  assert.equal(i18n.getLocale(), 'zh');
  assert.notEqual(i18n.t('labelDemo'), 'Demo');
  assert.equal(store.get('gpujs.locale'), 'zh');
  assert.deepEqual(events, ['zh']);

  i18n.setLocale('en');
  assert.equal(i18n.getLocale(), 'en');
  assert.equal(store.get('gpujs.locale'), 'en');
  assert.deepEqual(events, ['zh', 'en']);

  // Legacy website key fallback when shared key absent
  const legacyStore = new Map([['gpujs.website.locale', 'zh']]);
  const legacyStorage = {
    getItem: (k) => legacyStore.get(k) ?? null,
    setItem: (k, v) => legacyStore.set(k, v),
  };
  assert.equal(createI18n(legacyStorage).getLocale(), 'zh');

  // Explicit URL ?lang= overrides stored locale
  assert.equal(createI18n(legacyStorage, '?demo=pbr&lang=en').getLocale(), 'en');
  assert.equal(createI18n(storage, '?lang=zh').getLocale(), 'zh');
});

test('resolveBackTarget handles docs referrer, home referrer, direct visit, external referrer, and standalone dev', () => {
  // 1. Came from same-origin Docs tutorial -> smart back to exact tutorial page
  assert.deepEqual(
    resolveBackTarget({
      origin: 'https://gpujs.org',
      pathname: '/playground/',
      referrer: 'https://gpujs.org/docs/tutorials/instancing-100k.html',
    }),
    {
      href: 'https://gpujs.org/docs/tutorials/instancing-100k.html',
      kind: 'back',
      canUseHistoryBack: true,
    },
  );

  // 2. Came from same-origin homepage -> home label + history back
  assert.deepEqual(
    resolveBackTarget({
      origin: 'https://gpujs.org',
      pathname: '/playground/',
      referrer: 'https://gpujs.org/',
    }),
    {
      href: 'https://gpujs.org/',
      kind: 'home',
      canUseHistoryBack: true,
    },
  );

  // 3. Direct visit (empty referrer) on embedded /playground/ -> relative ../ to website home
  assert.deepEqual(
    resolveBackTarget({
      origin: 'https://gpujs.org',
      pathname: '/playground/',
      referrer: '',
    }),
    {
      href: '../',
      kind: 'home',
      canUseHistoryBack: false,
    },
  );

  // 4. External referrer (e.g. GitHub) -> never navigate back to external site; go to ../
  assert.deepEqual(
    resolveBackTarget({
      origin: 'https://gpujs.org',
      pathname: '/playground/',
      referrer: 'https://github.com/gpujs-org/gpujs',
    }),
    {
      href: '../',
      kind: 'home',
      canUseHistoryBack: false,
    },
  );

  // 5. Same-origin referrer that is Playground itself (e.g. reload or demo switch) -> ../
  assert.deepEqual(
    resolveBackTarget({
      origin: 'https://gpujs.org',
      pathname: '/playground/',
      referrer: 'https://gpujs.org/playground/?demo=pbr',
    }),
    {
      href: '../',
      kind: 'home',
      canUseHistoryBack: false,
    },
  );

  // 6. Standalone local dev server running Playground at root / -> https://gpujs.org/
  assert.deepEqual(
    resolveBackTarget({
      origin: 'http://localhost:5173',
      pathname: '/',
      referrer: '',
    }),
    {
      href: 'https://gpujs.org/',
      kind: 'home',
      canUseHistoryBack: false,
    },
  );
});

test('parseBackendQueryParam parses ?backend=webgl2|webgpu and defaults safely to auto', () => {
  assert.equal(parseBackendQueryParam(''), 'auto');
  assert.equal(parseBackendQueryParam('?demo=pbr'), 'auto');
  assert.equal(parseBackendQueryParam('?backend=webgl2'), 'webgl2');
  assert.equal(parseBackendQueryParam('?demo=instancing&backend=webgpu'), 'webgpu');
  assert.equal(parseBackendQueryParam('?backend=invalid'), 'auto');
  assert.ok(I18N_MESSAGES.en.backendWebGl2.includes('WebGL2'));
  assert.ok(I18N_MESSAGES.zh.backendWebGl2.includes('WebGL2'));
});

test('HudCollapseState defaults collapsed on mobile (<= 768px) and expanded on desktop (> 768px)', () => {
  const mobileHud = new HudCollapseState(390);
  assert.equal(mobileHud.collapsed, true);
  assert.equal(mobileHud.toggle(), false);
  assert.equal(mobileHud.collapsed, false);
  assert.equal(mobileHud.collapse(), true);
  assert.equal(mobileHud.collapsed, true);

  const desktopHud = new HudCollapseState(1440);
  assert.equal(desktopHud.collapsed, false);
  const events = [];
  desktopHud.onChange((c) => events.push(c));
  desktopHud.collapse();
  desktopHud.collapse(); // idempotent
  desktopHud.expand();
  assert.deepEqual(events, [true, false]);

  // Auto-adapts when crossing mobile/desktop breakpoint if user has not manually toggled
  const autoHud = new HudCollapseState(1280);
  assert.equal(autoHud.collapsed, false);
  autoHud.handleViewportResize(390);
  assert.equal(autoHud.collapsed, true);
  autoHud.handleViewportResize(1280);
  assert.equal(autoHud.collapsed, false);
});

test('dynamic telemetry and picking formatters localize cleanly in zh and en', () => {
  assert.match(formatStats('zh', 60, 1280, 720, 4), /60\.0 FPS.*1280×720px.*4 次绘制/);
  assert.match(formatStats('en', 60, 1280, 720, 4), /60\.0 FPS.*1280×720px.*4 draw\(s\)/);

  const instZh = formatInstancingTelemetry('zh', 100000, 42000, 58.0, 2, 1.25);
  assert.match(instZh, /总实例数/);
  assert.match(instZh, /58\.0%/);
  const instEn = formatInstancingTelemetry('en', 100000, 42000, 58.0, 2, 1.25);
  assert.match(instEn, /Total Instances/);
  assert.match(instEn, /58\.0%/);

  const benchZh = formatBenchTelemetry('zh', 'gpujs', 60.0, 58.5, 1.4, 100000, 52000);
  assert.match(benchZh, /1% 最低帧/);
  const benchEn = formatBenchTelemetry('en', 'gpujs', 60.0, 58.5, 1.4, 100000, 52000);
  assert.match(benchEn, /1% Low/);

  assert.match(formatGpuPickHit('zh', 12.3, 2, 54684, [1.5, 0.2, 3.4]), /GPU 拾取.*54684/);
  assert.match(formatGpuPickHit('en', 12.3, 2, 54684, [1.5, 0.2, 3.4]), /GPU pick.*54684/);
  assert.match(formatGpuPickNull('zh', 4.1), /背景/);
  assert.match(formatGpuPickNull('en', 4.1), /background/);
  assert.match(formatGpuPickRect('zh', 35.2, 76, 77), /框选.*76/);
  assert.match(formatGpuPickRect('en', 35.2, 76, 77), /pickRect.*76/);
  assert.match(formatCpuBvhHit('zh', 0.12, 30, 6537, [0, 1, 0]), /CPU BVH.*#6537/);
  assert.match(formatCpuBvhHit('en', 0.12, 30, 6537, [0, 1, 0]), /CPU BVH.*#6537/);
  assert.match(
    formatBrokenShaderCaught('zh', 'SHADER_COMPILATION_ERROR', 'line 201'),
    /非破坏性捕获.*SHADER_COMPILATION_ERROR/,
  );
  assert.match(
    formatBrokenShaderCaught('en', 'SHADER_COMPILATION_ERROR', 'line 201'),
    /Caught non-destructive \[SHADER_COMPILATION_ERROR\]/,
  );
});
