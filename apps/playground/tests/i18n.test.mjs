import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_LOCALE,
  I18N_MESSAGES,
  createI18n,
  formatBenchTelemetry,
  formatBrokenShaderCaught,
  formatCpuBvhHit,
  formatGpuPickHit,
  formatGpuPickNull,
  formatGpuPickRect,
  formatInstancingTelemetry,
  formatStats,
  resolveInitialLocale,
  toggleLocale,
} from '../src/i18n.ts';

test('defaults to Chinese (zh) and resolves stored locale safely', () => {
  assert.equal(DEFAULT_LOCALE, 'zh');
  assert.equal(resolveInitialLocale(null), 'zh');
  assert.equal(resolveInitialLocale(''), 'zh');
  assert.equal(resolveInitialLocale('fr'), 'zh');
  assert.equal(resolveInitialLocale('zh'), 'zh');
  assert.equal(resolveInitialLocale('en'), 'en');
  assert.equal(toggleLocale('zh'), 'en');
  assert.equal(toggleLocale('en'), 'zh');
});

test('zh and en dictionaries have identical keys and non-empty translations', () => {
  const zhKeys = Object.keys(I18N_MESSAGES.zh).sort();
  const enKeys = Object.keys(I18N_MESSAGES.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(zhKeys.length >= 40, `Expected comprehensive dictionary, got ${zhKeys.length} keys`);
  for (const key of zhKeys) {
    assert.ok(I18N_MESSAGES.zh[key].trim().length > 0, `Empty zh string for key: ${key}`);
    assert.ok(I18N_MESSAGES.en[key].trim().length > 0, `Empty en string for key: ${key}`);
  }
});

test('createI18n switches locale, persists to storage, and notifies listeners', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const i18n = createI18n(storage);
  assert.equal(i18n.getLocale(), 'zh');
  assert.match(i18n.t('appTitle'), /gpujs/i);
  assert.notEqual(i18n.t('labelDemo'), 'Demo');

  const events = [];
  i18n.onChange((loc) => events.push(loc));

  i18n.toggle();
  assert.equal(i18n.getLocale(), 'en');
  assert.equal(i18n.t('labelDemo'), 'Demo');
  assert.equal(store.get('gpujs.playground.locale'), 'en');
  assert.deepEqual(events, ['en']);

  i18n.setLocale('zh');
  assert.equal(i18n.getLocale(), 'zh');
  assert.equal(store.get('gpujs.playground.locale'), 'zh');
  assert.deepEqual(events, ['en', 'zh']);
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
