import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CODE_EXAMPLES,
  DEFAULT_SITE_LOCALE,
  HERO_SCENES,
  HeroCarouselState,
  MobileMenuState,
  SITE_MESSAGES,
  buildDocsUrl,
  buildMojingUrl,
  buildPlaygroundUrl,
  createSiteI18n,
  resolveInitialSiteLocale,
  toggleSiteLocale,
} from '../src/site-state.ts';

test('site i18n defaults to English (en), toggles cleanly to zh, and has 100% key parity', () => {
  assert.equal(DEFAULT_SITE_LOCALE, 'en');
  assert.equal(resolveInitialSiteLocale(null), 'en');
  assert.equal(resolveInitialSiteLocale('invalid'), 'en');
  assert.equal(resolveInitialSiteLocale('en'), 'en');
  assert.equal(resolveInitialSiteLocale('zh'), 'zh');
  assert.equal(toggleSiteLocale('en'), 'zh');
  assert.equal(toggleSiteLocale('zh'), 'en');

  const enKeys = Object.keys(SITE_MESSAGES.en).sort();
  const zhKeys = Object.keys(SITE_MESSAGES.zh).sort();
  assert.deepEqual(enKeys, zhKeys);
  assert.ok(enKeys.length >= 60, `Expected rich site dictionary, got ${enKeys.length} keys`);
  for (const k of enKeys) {
    assert.ok(SITE_MESSAGES.en[k].trim().length > 0, `Empty en key: ${k}`);
    assert.ok(SITE_MESSAGES.zh[k].trim().length > 0, `Empty zh key: ${k}`);
  }
});

test('createSiteI18n persists locale selection to shared gpujs.locale, migrates legacy key, and notifies listeners', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  const i18n = createSiteI18n(storage);
  assert.equal(i18n.getLocale(), 'en');

  const seen = [];
  i18n.onChange((loc) => seen.push(loc));
  i18n.toggle();
  assert.equal(i18n.getLocale(), 'zh');
  assert.equal(mem.get('gpujs.locale'), 'zh');
  assert.deepEqual(seen, ['zh']);

  // Backwards-compatible read of legacy key
  const legacyMem = new Map([['gpujs.website.locale', 'zh']]);
  const legacyI18n = createSiteI18n({
    getItem: (k) => legacyMem.get(k) ?? null,
    setItem: (k, v) => legacyMem.set(k, v),
  });
  assert.equal(legacyI18n.getLocale(), 'zh');
});

test('HERO_SCENES defines the exact 4 interactive showcase slides with Playground deep links', () => {
  assert.equal(HERO_SCENES.length, 4);
  assert.deepEqual(
    HERO_SCENES.map((s) => s.id),
    ['wave-100k', 'custom-wgsl', 'pbr-studio', 'live-picking'],
  );
  assert.equal(buildPlaygroundUrl('instancing'), './playground/?demo=instancing');
  assert.equal(buildPlaygroundUrl('custom-wgsl'), './playground/?demo=custom-wgsl');
  assert.equal(buildPlaygroundUrl('pbr'), './playground/?demo=pbr');
  assert.equal(buildPlaygroundUrl('picking'), './playground/?demo=picking');
});

test('HeroCarouselState handles manual horizontal navigation, wrap-around, and direction tracking', () => {
  const carousel = new HeroCarouselState(HERO_SCENES.length);
  assert.equal(carousel.index, 0);
  assert.equal(carousel.direction, 'next');

  assert.equal(carousel.next(), 1);
  assert.equal(carousel.direction, 'next');

  assert.equal(carousel.prev(), 0);
  assert.equal(carousel.direction, 'prev');

  // Wrap-around backwards from 0 -> 3
  assert.equal(carousel.prev(), 3);
  assert.equal(carousel.direction, 'prev');

  // Wrap-around forwards from 3 -> 0
  assert.equal(carousel.next(), 0);
  assert.equal(carousel.direction, 'next');

  // Direct jump sets accurate direction
  assert.equal(carousel.goTo(2), 2);
  assert.equal(carousel.direction, 'next');
  assert.equal(carousel.goTo(1), 1);
  assert.equal(carousel.direction, 'prev');
  // Jumping to same index is a no-op
  assert.equal(carousel.goTo(1), 1);
});

test('CODE_EXAMPLES includes all 4 developer DX tabs with non-empty TypeScript snippets', () => {
  assert.deepEqual(
    CODE_EXAMPLES.map((c) => c.id),
    ['pbr', 'instancing', 'picking', 'wgsl'],
  );
  for (const ex of CODE_EXAMPLES) {
    assert.ok(ex.code.includes("from '@gpujs-org/core'"), `Snippet ${ex.id} should import from @gpujs-org/core`);
    assert.ok(ex.code.length > 120, `Snippet ${ex.id} should be meaningful`);
  }
});

test('buildDocsUrl resolves locale-aware English (/docs/) and Chinese (/docs/zh/) paths', () => {
  assert.equal(buildDocsUrl('en'), './docs/');
  assert.equal(buildDocsUrl('zh'), './docs/zh/');
  assert.equal(buildDocsUrl('en', 'guide/quick-start.html'), './docs/guide/quick-start.html');
  assert.equal(buildDocsUrl('zh', '/guide/quick-start.html'), './docs/zh/guide/quick-start.html');
});

test('MobileMenuState manages open/close/toggle, breakpoint auto-close, and listener notifications', () => {
  const menu = new MobileMenuState(980);
  assert.equal(menu.isOpen, false);

  const states = [];
  menu.onChange((open) => states.push(open));

  assert.equal(menu.toggle(), true);
  assert.equal(menu.isOpen, true);
  assert.equal(menu.open(), true); // idempotent: no duplicate notify
  assert.equal(menu.close(), false);
  assert.equal(menu.close(), false); // idempotent: no duplicate notify

  menu.open();
  // Narrow viewport keeps menu open
  menu.handleViewportResize(390);
  assert.equal(menu.isOpen, true);
  // Expanding to desktop (> 980px) auto-closes the drawer
  menu.handleViewportResize(1280);
  assert.equal(menu.isOpen, false);

  assert.deepEqual(states, [true, false, true, false]);
});

/**
 * Anti-drift guard (Spec 008 — FR-001, FR-002):
 * Ensures the landing page (`index.html` and bilingual `SITE_MESSAGES`) always reflects the
 * exact `@gpujs-org/core` release version from `packages/gpujs/package.json` and never pins a
 * brittle `wgpu <major>` version number (e.g., `wgpu 31`) in user-facing marketing copy.
 */
test('website hero and roadmap badges match @gpujs-org/core version and omit pinned wgpu version numbers', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const sdkPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'packages/gpujs/package.json'), 'utf8'),
  );
  const expectedTag = `v${sdkPkg.version}`;
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'apps/website/index.html'), 'utf8');

  // 1. Version lockstep across EN/ZH badges and static fallback HTML
  assert.ok(
    SITE_MESSAGES.en.heroBadge.includes(expectedTag),
    `EN heroBadge must include ${expectedTag}, got: "${SITE_MESSAGES.en.heroBadge}"`,
  );
  assert.ok(
    SITE_MESSAGES.zh.heroBadge.includes(expectedTag),
    `ZH heroBadge must include ${expectedTag}, got: "${SITE_MESSAGES.zh.heroBadge}"`,
  );
  assert.ok(
    SITE_MESSAGES.en.roadV1Badge.includes(expectedTag),
    `EN roadV1Badge must include ${expectedTag}, got: "${SITE_MESSAGES.en.roadV1Badge}"`,
  );
  assert.ok(
    SITE_MESSAGES.zh.roadV1Badge.includes(expectedTag),
    `ZH roadV1Badge must include ${expectedTag}, got: "${SITE_MESSAGES.zh.roadV1Badge}"`,
  );
  assert.ok(
    indexHtml.includes(expectedTag),
    `apps/website/index.html static fallback copy must include ${expectedTag}`,
  );

  // 2. No pinned `wgpu <digits>` (e.g. `wgpu 31`) in landing HTML or EN/ZH dictionaries
  const pinnedWgpuPattern = /\bwgpu\s+\d+\b/i;
  assert.doesNotMatch(
    indexHtml,
    pinnedWgpuPattern,
    'apps/website/index.html must reference "wgpu" without a pinned major version number',
  );
  for (const locale of ['en', 'zh']) {
    for (const [key, value] of Object.entries(SITE_MESSAGES[locale])) {
      assert.doesNotMatch(
        value,
        pinnedWgpuPattern,
        `SITE_MESSAGES.${locale}.${key} must reference "wgpu" without a pinned version number: "${value}"`,
      );
    }
  }
});

test('website briefing cards use locale-aware data-docs-path links and footer avoids internal ADR jargon', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'apps/website/index.html'), 'utf8');

  const briefingSlugs = [
    'wgpu-and-reverse-z',
    'wgsl-pbr-and-ibl-compute',
    'gpu-driven-culling-indirect',
    'render-graph-shadows-bloom',
    'dual-picking-and-custom-wgsl',
    'wasm-perf-and-release',
  ];

  for (const slug of briefingSlugs) {
    assert.ok(
      indexHtml.includes(`href="./docs/briefings/${slug}.html"`),
      `Website briefing card must default to English href="./docs/briefings/${slug}.html"`,
    );
    assert.ok(
      indexHtml.includes(`data-docs-path="briefings/${slug}.html"`),
      `Website briefing card must declare data-docs-path="briefings/${slug}.html" for bilingual locale switching`,
    );
  }

  assert.equal(
    indexHtml.includes('>ADR</a>'),
    false,
    'Public website footer should link to user-facing Architecture docs rather than internal "ADR" jargon',
  );
  assert.equal(
    indexHtml.includes('github.com/gpujs-org/gpujs'),
    false,
    'Website HTML must point GitHub links to mojing-org/gpujs',
  );
  assert.ok(
    indexHtml.includes('https://github.com/mojing-org/gpujs'),
    'Website HTML must link to https://github.com/mojing-org/gpujs',
  );
  assert.ok(
    SITE_MESSAGES.en.archStage2.includes('Mojing') && SITE_MESSAGES.zh.archStage2.includes('Mojing'),
    'Website architecture layer 2 must highlight the Mojing Rust core in both EN and ZH',
  );
});

test('gpujs website highlights Powered by Mojing (Rust) and cross-links to mojing.gpujs.org with ?lang= continuity', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'apps/website/index.html'), 'utf8');

  assert.equal(buildMojingUrl('en'), 'https://mojing.gpujs.org/?lang=en');
  assert.equal(buildMojingUrl('zh'), 'https://mojing.gpujs.org/?lang=zh');

  assert.ok(
    SITE_MESSAGES.en.heroBadge.includes('Mojing') && SITE_MESSAGES.zh.heroBadge.includes('Mojing'),
    'Hero badge must highlight Powered by Mojing in both EN and ZH',
  );
  assert.ok(SITE_MESSAGES.en.navMojing.includes('Mojing'));
  assert.ok(SITE_MESSAGES.zh.navMojing.includes('Mojing'));
  assert.ok(SITE_MESSAGES.en.archMojingPill.includes('Powered by Mojing'));
  assert.ok(SITE_MESSAGES.zh.archMojingPill.includes('Mojing'));

  // index.html must cross-link to https://mojing.gpujs.org/ across nav, drawer, architecture, and footer
  const mojingLinks = indexHtml.match(/data-mojing-link/g) ?? [];
  assert.ok(
    mojingLinks.length >= 4,
    `Expected at least 4 data-mojing-link elements (nav, mobile drawer, architecture, footer), found ${mojingLinks.length}`,
  );
  assert.ok(indexHtml.includes('https://mojing.gpujs.org/'));

  // Query parameter ?lang=zh overrides stored/default locale for seamless subdomain arrival
  const mem = new Map([['gpujs.locale', 'en']]);
  const i18nFromMojing = createSiteI18n(
    {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, v),
    },
    '?lang=zh',
  );
  assert.equal(i18nFromMojing.getLocale(), 'zh');

  // Author attribution (dofollow SEO equity: target="_blank" without noreferrer) & 4 animated showcase videos
  assert.match(
    indexHtml,
    /<a[^>]+href="https:\/\/liyang\.me"[^>]+target="_blank"[^>]+rel="noopener"[^>]*>Leon Li<\/a>/,
    'gpujs website must credit Leon Li with target="_blank" rel="noopener" (no noreferrer)',
  );
  assert.ok(
    !indexHtml.includes('href="https://liyang.me" target="_blank" rel="noreferrer"'),
    'Leon Li link must not use rel="noreferrer"',
  );
  for (const stem of ['hero-pbr', 'hero-wave', 'hero-picking', 'hero-wgsl']) {
    assert.ok(
      indexHtml.includes(`./media/${stem}.mp4`),
      `Showcase section must embed animated video ./media/${stem}.mp4`,
    );
  }
});

test('gpujs website satisfies SEO and GEO structured data requirements (author Leon Li)', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'apps/website/index.html'), 'utf8');
  const robotsTxt = fs.readFileSync(path.join(repoRoot, 'apps/website/public/robots.txt'), 'utf8');
  const llmsTxt = fs.readFileSync(path.join(repoRoot, 'apps/website/public/llms.txt'), 'utf8');

  assert.match(indexHtml, /<link\s+rel="canonical"\s+href="https:\/\/gpujs\.org\/"/);
  assert.match(indexHtml, /hreflang="en"/);
  assert.match(indexHtml, /hreflang="zh-CN"/);
  assert.match(indexHtml, /hreflang="x-default"/);
  assert.match(indexHtml, /name="author"\s+content="Leon Li"/);
  assert.match(indexHtml, /property="og:url"\s+content="https:\/\/gpujs\.org\/"/);
  assert.match(indexHtml, /name="twitter:card"/);

  const ldMatch = indexHtml.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, 'Missing JSON-LD script in gpujs website index.html');
  const ld = JSON.parse(ldMatch[1]);
  assert.ok(Array.isArray(ld['@graph']), 'JSON-LD must contain @graph array');
  const types = new Set(ld['@graph'].map((node) => node['@type']));
  for (const requiredType of ['SoftwareSourceCode', 'Organization', 'Person', 'FAQPage']) {
    assert.ok(types.has(requiredType), `JSON-LD @graph missing ${requiredType}`);
  }
  const person = ld['@graph'].find((node) => node['@type'] === 'Person');
  assert.equal(person.name, 'Leon Li');
  assert.equal(person.url, 'https://liyang.me');

  assert.ok(robotsTxt.includes('Sitemap: https://gpujs.org/sitemap.xml'));
  assert.ok(llmsTxt.includes('Leon Li') && llmsTxt.includes('https://liyang.me'));
});
