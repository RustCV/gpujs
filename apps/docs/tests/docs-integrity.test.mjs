/**
 * Bilingual Developer Documentation Integrity Tests (`apps/docs/tests/docs-integrity.test.mjs`).
 *
 * Guards English (`/`) and Simplified Chinese (`/zh/`) VitePress documentation parity,
 * sidebar wiring, package naming consistency, and coverage of critical `v0.1.1` features
 * including the isolated lazy-loaded WebGL2 compatibility backend (`ADR-011`).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsRoot = path.resolve(__dirname, '..');

/** Zero-to-One 3D Fundamentals curriculum lessons required in BOTH EN and ZH (unnumbered slugs). */
const FUNDAMENTALS_PAGES = [
  'fundamentals/3d-math-and-transforms.md',
  'fundamentals/gpu-pipeline-and-depth.md',
  'fundamentals/lighting-pbr-and-hdr.md',
  'fundamentals/webgpu-wgsl-and-gpu-driven.md',
  'fundamentals/raycasting-bvh-and-picking.md',
  'fundamentals/how-gpujs-was-built.md',
];

/** Pages that MUST exist in both English (`apps/docs/`) and Simplified Chinese (`apps/docs/zh/`). */
const REQUIRED_PAGES = [
  'index.md',
  'guide/introduction.md',
  'guide/installation.md',
  'guide/quick-start.md',
  ...FUNDAMENTALS_PAGES,
  'concepts/coordinates-reverse-z.md',
  'concepts/scene-and-lifecycle.md',
  'concepts/geometry-materials-textures.md',
  'concepts/lighting-ibl-transparency.md',
  'concepts/render-graph-shadows-post.md',
  'concepts/webgl2-compatibility.md',
  'tutorials/gltf-and-hdr.md',
  'tutorials/instancing-100k.md',
  'tutorials/dual-picking.md',
  'tutorials/custom-wgsl.md',
  'tutorials/controls-and-errors.md',
  'reference/api.md',
  'reference/architecture.md',
  'reference/briefings.md',
];

/** Deep-dive WebGPU/WGSL engineering briefings required in BOTH EN and ZH (unnumbered slugs). */
const BRIEFING_PAGES = [
  'briefings/wgpu-and-reverse-z.md',
  'briefings/wgsl-pbr-and-ibl-compute.md',
  'briefings/gpu-driven-culling-indirect.md',
  'briefings/render-graph-shadows-bloom.md',
  'briefings/dual-picking-and-custom-wgsl.md',
  'briefings/wasm-perf-and-release.md',
];

function collectMarkdownFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.vitepress', 'dist', 'cache', 'public'].includes(entry.name)) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectMarkdownFiles(full, rel));
    } else if (entry.name.endsWith('.md')) {
      out.push(rel);
    }
  }
  return out.sort();
}

test('all English and Simplified Chinese developer docs pages exist with meaningful content', () => {
  for (const rel of REQUIRED_PAGES) {
    const enPath = path.join(docsRoot, rel);
    const zhPath = path.join(docsRoot, 'zh', rel);
    assert.ok(fs.existsSync(enPath), `Missing English doc page: ${rel}`);
    assert.ok(fs.existsSync(zhPath), `Missing Chinese doc page: zh/${rel}`);

    const enContent = fs.readFileSync(enPath, 'utf8');
    const zhContent = fs.readFileSync(zhPath, 'utf8');
    assert.ok(enContent.trim().length >= 300, `English page too short: ${rel}`);
    assert.ok(zhContent.trim().length >= 250, `Chinese page too short: zh/${rel}`);
  }
});

test('all 6 deep-dive technical briefings exist in both EN and ZH without sequence prefixes', () => {
  const vitepressConfig = fs.readFileSync(path.join(docsRoot, '.vitepress/config.mts'), 'utf8');
  assert.equal(
    vitepressConfig.includes('WebGPU 深度简报（'),
    false,
    'Chinese sidebar title for WebGPU 深度简报 must omit parenthetical range suffix',
  );
  assert.equal(
    vitepressConfig.includes('WebGPU Deep-Dive Briefings ('),
    false,
    'English sidebar title for WebGPU Deep-Dive Briefings must omit parenthetical range suffix',
  );
  assert.doesNotMatch(
    vitepressConfig,
    /text:\s*'0[1-6]\s*·[^']*',\s*link:\s*'\/(?:zh\/)?briefings\//,
    'Briefings sidebar child items must omit leading 01..06 sequence numbers',
  );

  // Ensure no legacy numbered markdown files remain in briefings/ or zh/briefings/
  for (const dirRel of ['briefings', 'zh/briefings']) {
    const dirAbs = path.join(docsRoot, dirRel);
    assert.ok(fs.existsSync(dirAbs), `Missing briefings directory: ${dirRel}`);
    for (const name of fs.readdirSync(dirAbs)) {
      assert.doesNotMatch(
        name,
        /^0[1-6]-/,
        `Briefing filename must not carry a leading numeric prefix: ${dirRel}/${name}`,
      );
    }
  }

  for (const rel of BRIEFING_PAGES) {
    const slug = rel.replace(/\.md$/, '');
    assert.ok(
      vitepressConfig.includes(`/${slug}`),
      `English VitePress config must link /${slug}`,
    );
    assert.ok(
      vitepressConfig.includes(`/zh/${slug}`),
      `Chinese VitePress config must link /zh/${slug}`,
    );

    for (const localeRel of [rel, `zh/${rel}`]) {
      const full = path.join(docsRoot, localeRel);
      assert.ok(fs.existsSync(full), `Missing integrated briefing: ${localeRel}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.ok(content.trim().length >= 1200, `Briefing too short: ${localeRel}`);
      assert.doesNotMatch(
        content,
        /^#.*(?:简报\s*0[1-6]|Briefing\s*0[1-6])/m,
        `Briefing H1 must omit numeric sequence prefix: ${localeRel}`,
      );
    }
  }
});

test('100% EN/ZH file-tree parity, zero cross-locale links, zero broken GitHub blob links, zero redundant dividers, zero raw LaTeX, and current v0.1.1 metrics', () => {
  const repoRoot = path.resolve(docsRoot, '..', '..');
  const enFiles = collectMarkdownFiles(docsRoot).filter((rel) => !rel.startsWith('zh/'));
  const zhFiles = collectMarkdownFiles(path.join(docsRoot, 'zh'));
  assert.deepEqual(
    enFiles,
    zhFiles,
    'English and Simplified Chinese docs file trees must have 100% 1:1 parity',
  );

  const allDocPaths = [
    ...enFiles.map((rel) => ({ rel, isZh: false, full: path.join(docsRoot, rel) })),
    ...zhFiles.map((rel) => ({ rel: `zh/${rel}`, isZh: true, full: path.join(docsRoot, 'zh', rel) })),
  ];

  const staleMetricsRe =
    /328\.[012456789]\s*KB|418\.[0-689]\s*KB|1,053\.[012345689]\s*KB|1,129\.0\s*KB|443\.9\s*KB|51\s*\/\s*51|gpujs-0\.1\.0\.tgz|\bwgpu\s+31\b/;

  for (const { rel, isZh, full } of allDocPaths) {
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);

    // 1. Zero redundant --- dividers outside YAML frontmatter & code fences
    let inFront = false;
    let inFence = false;
    lines.forEach((raw, idx) => {
      if (idx === 0 && raw.trim() === '---') {
        inFront = true;
        return;
      }
      if (inFront && raw.trim() === '---') {
        inFront = false;
        return;
      }
      if (inFront) return;
      if (/^\s*```/.test(raw)) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;

      assert.doesNotMatch(
        raw,
        /^---\s*$/,
        `Redundant "---" horizontal rule found (VitePress already styles h2 borders): ${rel}:${idx + 1}`,
      );

      // 2. Zero unrendered $...$ LaTeX math (VitePress math plugin is not enabled)
      const withoutInlineCode = raw.replace(/`[^`]+`/g, '');
      assert.doesNotMatch(
        withoutInlineCode,
        /\$[^$\s][^$]*\$/,
        `Unrendered LaTeX math syntax "$...$" found in ${rel}:${idx + 1}: ${raw.trim()}`,
      );

      // 3. Zero stale metrics or pinned wgpu major version
      assert.doesNotMatch(
        raw,
        staleMetricsRe,
        `Stale metric/version string found in ${rel}:${idx + 1}: ${raw.trim()}`,
      );
    });

    // 4. Zero cross-locale internal doc links
    for (const m of text.matchAll(/\]\((\/[^)\s]+)\)/g)) {
      const url = m[1];
      if (url.startsWith('/images/')) continue;
      if (isZh) {
        assert.ok(
          url.startsWith('/zh/'),
          `Chinese doc page ${rel} links to English route "${url}" instead of "/zh/..."`,
        );
      } else {
        assert.equal(
          url.startsWith('/zh/'),
          false,
          `English doc page ${rel} links to Chinese route "${url}" instead of English route`,
        );
      }
    }

    // 5. Chinese playground links carry lang=zh; English links do not
    for (const m of text.matchAll(/https:\/\/gpujs\.org\/playground\/[^\s)"']*/g)) {
      if (isZh) {
        assert.ok(
          m[0].includes('lang=zh'),
          `Chinese doc page ${rel} playground link should include lang=zh: ${m[0]}`,
        );
      } else {
        assert.equal(
          m[0].includes('lang=zh'),
          false,
          `English doc page ${rel} playground link must not force lang=zh: ${m[0]}`,
        );
      }
    }

    // 6. Zero stale gpujs-org/gpujs or crates/gpujs-core / crates/gpujs-native links;
    //    verify every mojing-org/gpujs blob link exists locally and every mojing-org/mojing
    //    blob link is valid (and exists in sibling ../mojing when checked out locally).
    assert.equal(
      text.includes('github.com/gpujs-org/gpujs'),
      false,
      `Stale GitHub org URL "github.com/gpujs-org/gpujs" in ${rel} (update to mojing-org/gpujs or mojing-org/mojing)`,
    );
    assert.equal(
      /crates\/gpujs-(?:core|native)/.test(text),
      false,
      `Stale local crate path "crates/gpujs-core|native" in ${rel} (update to crates/mojing-core|native)`,
    );

    for (const m of text.matchAll(/https:\/\/github\.com\/mojing-org\/gpujs\/blob\/main\/([^\s)"'<>]*)/g)) {
      const target = m[1].split('#')[0];
      assert.ok(
        target.length > 0 && fs.existsSync(path.join(repoRoot, target)),
        `Broken or truncated mojing-org/gpujs blob link in ${rel}: ${m[0]}`,
      );
    }

    const siblingMojingRoot = path.resolve(repoRoot, '..', 'mojing');
    const hasSiblingMojing = fs.existsSync(path.join(siblingMojingRoot, 'crates/mojing-core/Cargo.toml'));
    for (const m of text.matchAll(/https:\/\/github\.com\/mojing-org\/mojing\/blob\/main\/([^\s)"'<>]*)/g)) {
      const target = m[1].split('#')[0];
      assert.ok(
        target.length > 0,
        `Truncated mojing-org/mojing blob link in ${rel}: ${m[0]}`,
      );
      if (hasSiblingMojing) {
        assert.ok(
          fs.existsSync(path.join(siblingMojingRoot, target)),
          `Broken mojing-org/mojing blob link in ${rel}: ${m[0]} (not found in ../mojing/${target})`,
        );
      }
    }
  }

  // 7. Bilingual Mojing (《墨经》) core origin story is documented in EN & ZH key pages
  for (const enPage of ['guide/introduction.md', 'reference/architecture.md', 'fundamentals/how-gpujs-was-built.md']) {
    const content = fs.readFileSync(path.join(docsRoot, enPage), 'utf8');
    assert.ok(content.includes('Mojing'), `${enPage} must introduce the Mojing Rust core`);
  }
  for (const zhPage of ['zh/guide/introduction.md', 'zh/reference/architecture.md', 'zh/fundamentals/how-gpujs-was-built.md']) {
    const content = fs.readFileSync(path.join(docsRoot, zhPage), 'utf8');
    assert.ok(content.includes('墨经') && content.includes('Mojing'), `${zhPage} must introduce the Mojing (《墨经》) Rust core`);
  }
});

test('documentation uses @gpujs-org/core package name and mojing-org GitHub links consistently', () => {
  const checkFiles = [
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, p)),
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
  ];
  for (const f of checkFiles) {
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    assert.equal(text.includes("from 'gpujs'"), false, `Stale import "from 'gpujs'" in ${f}`);
    assert.equal(text.includes('RustCV/gpujs'), false, `Stale RustCV/gpujs link in ${f}`);
    assert.equal(text.includes('github.com/gpujs-org/gpujs'), false, `Stale gpujs-org/gpujs link in ${f}`);
  }
});

test('WebGL2 compatibility guides are wired in both sidebars and document core dual-backend APIs', () => {
  const vitepressConfig = fs.readFileSync(path.join(docsRoot, '.vitepress/config.mts'), 'utf8');
  assert.ok(
    vitepressConfig.includes('/concepts/webgl2-compatibility'),
    'English sidebar must link /concepts/webgl2-compatibility',
  );
  assert.ok(
    vitepressConfig.includes('/zh/concepts/webgl2-compatibility'),
    'Chinese sidebar must link /zh/concepts/webgl2-compatibility',
  );

  for (const rel of ['concepts/webgl2-compatibility.md', 'zh/concepts/webgl2-compatibility.md']) {
    const full = path.join(docsRoot, rel);
    assert.ok(fs.existsSync(full), `Missing WebGL2 compatibility guide: ${rel}`);
    const content = fs.readFileSync(full, 'utf8');
    assert.ok(content.length >= 2000, `WebGL2 compatibility guide should be deeply detailed: ${rel}`);
    for (const token of [
      'fallback',
      'backend',
      'renderer.backend',
      'vertexGlsl',
      'fragmentGlsl',
      '?backend=webgl2',
      '0 KB',
    ]) {
      assert.ok(content.includes(token), `${rel} must document "${token}"`);
    }
  }
});

test('all docs pages have zero empty ?demo= query links and complete v0.1.1 dual-backend coverage', () => {
  const allDocs = [
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, p)),
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
  ];
  for (const file of allDocs) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(
      text.includes('?demo=&'),
      false,
      `Broken empty "?demo=&" playground query link found in ${file}`,
    );
  }

  for (const rel of ['reference/api.md', 'zh/reference/api.md']) {
    const content = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    for (const sym of [
      'RendererBackendKind',
      'RendererBackendPreference',
      'RendererFallbackMode',
      'renderer.backend',
      'vertexGlsl',
      'fragmentGlsl',
    ]) {
      assert.ok(content.includes(sym), `${rel} must document v0.1.1 API symbol "${sym}"`);
    }
  }

  for (const rel of ['reference/architecture.md', 'zh/reference/architecture.md']) {
    const content = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    assert.ok(content.includes('Pre-WASM'), `${rel} must document Pre-WASM dual-backend probe`);
    assert.ok(content.includes('WebGL2'), `${rel} must document isolated WebGL2 architecture`);
  }

  for (const rel of ['tutorials/custom-wgsl.md', 'zh/tutorials/custom-wgsl.md']) {
    const content = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    assert.ok(content.includes('vertexGlsl'), `${rel} must document optional vertexGlsl override`);
    assert.ok(content.includes('fragmentGlsl'), `${rel} must document optional fragmentGlsl override`);
  }

  for (const rel of ['tutorials/controls-and-errors.md', 'zh/tutorials/controls-and-errors.md']) {
    const content = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    assert.ok(content.includes("fallback: 'none'"), `${rel} must document strict fallback: 'none' mode`);
    assert.ok(content.includes('touch-action'), `${rel} must document mobile touch-action guidance`);
  }

  for (const rel of ['guide/quick-start.md', 'zh/guide/quick-start.md']) {
    const content = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    assert.ok(content.includes('renderer.backend'), `${rel} must show inspecting renderer.backend`);
  }
});

/**
 * Verifies the 6-lesson bilingual "3D Fundamentals" / "零基础 3D 必修" curriculum (Spec 008):
 * - All 6 English and 6 Simplified Chinese lessons exist with deep explanatory content (>= 2500 chars)
 * - Every lesson includes at least one ASCII architecture/flow diagram (```text)
 * - VitePress top navigation and sidebars wire every lesson in both locales
 * - Beginner entry callouts link into Lesson 01 from docs index and introduction pages
 */
test('6-lesson bilingual 3D Fundamentals curriculum is deeply authored and wired into nav & sidebars', () => {
  const vitepressConfig = fs.readFileSync(path.join(docsRoot, '.vitepress/config.mts'), 'utf8');

  for (const rel of FUNDAMENTALS_PAGES) {
    const slug = rel.replace(/\.md$/, '');
    assert.ok(
      vitepressConfig.includes(`/${slug}`),
      `English VitePress config must link /${slug}`,
    );
    assert.ok(
      vitepressConfig.includes(`/zh/${slug}`),
      `Chinese VitePress config must link /zh/${slug}`,
    );

    for (const localeRel of [rel, `zh/${rel}`]) {
      const full = path.join(docsRoot, localeRel);
      assert.ok(fs.existsSync(full), `Missing fundamentals lesson: ${localeRel}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.ok(
        content.trim().length >= 2500,
        `Fundamentals lesson too brief (${content.length} chars < 2500): ${localeRel}`,
      );
      assert.ok(
        content.includes('```text'),
        `Fundamentals lesson must include an ASCII visual diagram (\`\`\`text): ${localeRel}`,
      );
      assert.doesNotMatch(
        content,
        /^#\s+0[1-6]\s*·/m,
        `Fundamentals page H1 must omit leading sequence number (01 · .. 06 ·): ${localeRel}`,
      );
      assert.doesNotMatch(
        content,
        /\[0[1-6]\s*·/,
        `Fundamentals internal links must omit leading sequence numbers (01 · .. 06 ·): ${localeRel}`,
      );
      assert.doesNotMatch(
        content,
        /^---\s*$/m,
        `Fundamentals pages must not use redundant "---" dividers (VitePress already styles h2 borders): ${localeRel}`,
      );
    }
  }

  // Ensure no legacy numbered markdown files remain in fundamentals/ or zh/fundamentals/
  for (const dirRel of ['fundamentals', 'zh/fundamentals']) {
    for (const name of fs.readdirSync(path.join(docsRoot, dirRel))) {
      assert.doesNotMatch(
        name,
        /^0[1-6]-/,
        `Fundamentals filename must not carry a leading numeric prefix: ${dirRel}/${name}`,
      );
    }
  }

  // Ensure beginner entry points link straight to the first fundamentals page
  for (const entry of ['index.md', 'guide/introduction.md']) {
    const text = fs.readFileSync(path.join(docsRoot, entry), 'utf8');
    assert.ok(
      text.includes('/fundamentals/3d-math-and-transforms'),
      `${entry} must link beginners to /fundamentals/3d-math-and-transforms`,
    );
  }
  for (const entry of ['zh/index.md', 'zh/guide/introduction.md']) {
    const text = fs.readFileSync(path.join(docsRoot, entry), 'utf8');
    assert.ok(
      text.includes('/zh/fundamentals/3d-math-and-transforms'),
      `${entry} must link beginners to /zh/fundamentals/3d-math-and-transforms`,
    );
  }

  // Sidebar group & child labels stay concise (no parenthetical suffix or 01..06 numeric prefixes)
  assert.equal(
    vitepressConfig.includes('零基础 3D 必修（'),
    false,
    'Chinese sidebar title for 零基础 3D 必修 must omit parenthetical suffix',
  );
  assert.equal(
    vitepressConfig.includes('3D Fundamentals ('),
    false,
    'English sidebar title for 3D Fundamentals must omit parenthetical suffix',
  );
  assert.doesNotMatch(
    vitepressConfig,
    /text:\s*'0[1-6]\s*·[^']*',\s*link:\s*'\/(?:zh\/)?fundamentals\//,
    'Fundamentals sidebar child items must omit leading 01..06 sequence numbers',
  );

  // Right-Handed Y-up coordinate diagram asset must be mirrored in VitePress public/ and embedded
  const coordImgPublic = path.join(docsRoot, 'public/images/coordinate-system.jpg');
  assert.ok(
    fs.existsSync(coordImgPublic),
    'Missing VitePress public coordinate diagram: apps/docs/public/images/coordinate-system.jpg',
  );
  for (const rel of [
    'fundamentals/3d-math-and-transforms.md',
    'zh/fundamentals/3d-math-and-transforms.md',
    'concepts/coordinates-reverse-z.md',
    'zh/concepts/coordinates-reverse-z.md',
  ]) {
    const text = fs.readFileSync(path.join(docsRoot, rel), 'utf8');
    assert.ok(
      text.includes('/images/coordinate-system.jpg'),
      `${rel} must embed the Right-Handed Y-up coordinate diagram (/images/coordinate-system.jpg)`,
    );
  }
});

/**
 * CommonMark §6.2 Bold Flanking Delimiter Guard:
 * Prevents Chinese/ASCII punctuation adjacent to `**` without outer whitespace (e.g.
 * `矩阵（16 个浮点数）**可以` or `提供了**"..."**双层`) from rendering as literal `**`
 * or inverting emphasis across neighboring bold spans in VitePress (markdown-it).
 */
test('all docs pages and READMEs satisfy CommonMark §6.2 bold flanking rules (no literal ** in CJK)', () => {
  const PUNCT = /^[\p{P}\p{S}]$/u;
  const SPACE = /^\s$/;
  const isLeftFlanking = (before, after) =>
    Boolean(after) && !SPACE.test(after) && (!PUNCT.test(after) || !before || SPACE.test(before) || PUNCT.test(before));
  const isRightFlanking = (before, after) =>
    Boolean(before) && !SPACE.test(before) && (!PUNCT.test(before) || !after || SPACE.test(after) || PUNCT.test(after));

  const repoRoot = path.resolve(docsRoot, '..', '..');
  const filesToAudit = [
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, p)),
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
    path.join(repoRoot, 'README.md'),
    path.join(repoRoot, 'README.zh-CN.md'),
  ];

  const violations = [];
  for (const file of filesToAudit) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    let inFence = false;
    lines.forEach((raw, idx) => {
      if (/^\s*```/.test(raw)) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;

      // Mask inline code spans (`...`) with neutral word chars so punctuation inside code
      // (like `` **`4×4` 矩阵（16 个浮点数）** ``) does not distort delimiter detection.
      const masked = raw.replace(/`[^`]+`/g, (m) => 'C'.repeat(m.length));
      const runs = [...masked.matchAll(/\*\*/g)];
      for (let i = 0; i + 1 < runs.length; i += 2) {
        const open = runs[i].index;
        const close = runs[i + 1].index;
        const oBefore = open > 0 ? masked[open - 1] : '';
        const oAfter = masked[open + 2] || '';
        const cBefore = close > 0 ? masked[close - 1] : '';
        const cAfter = masked[close + 2] || '';
        if (!isLeftFlanking(oBefore, oAfter) || !isRightFlanking(cBefore, cAfter)) {
          violations.push(
            `${path.relative(repoRoot, file)}:${idx + 1}: ${raw.slice(Math.max(0, open - 10), close + 14)}`,
          );
        }
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found CommonMark bold flanking violations (add spaces outside ** when starting/ending with punctuation):\n${violations.join('\n')}`,
  );
});

/**
 * Public Documentation Hygiene Guard:
 * Ensures external user-facing documentation pages in `apps/docs/` never leak internal
 * development-governance jargon (such as "宪法" / "Constitution", internal "Spec 00x",
 * "ADR-0xx", "Week N", "SDD", "FR-00x", or "Definition of Done").
 */
test('public documentation pages avoid internal governance jargon (Constitution, Spec IDs, ADR codes, Week N)', () => {
  const internalJargonPattern =
    /宪法|\bConstitution\b|\bSpec\s*00\d\b|specs\/|\bADR-0\d\d\b|\bSDD\b|\bWeek\s*[1-9]\b|\bFR-0\d\d\b|\bNFR-0\d\d\b|\bT00\d\b|Definition of Done|\b00[1-8]-[a-z]/i;

  const publicDocs = [
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, p)),
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, p)),
    ...BRIEFING_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
  ];

  const leaks = [];
  for (const file of publicDocs) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const m = internalJargonPattern.exec(line);
      if (m) {
        leaks.push(`${path.relative(docsRoot, file)}:${idx + 1} (${m[0]}): ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(
    leaks,
    [],
    `Public docs should use natural user-facing engineering language instead of internal process jargon:\n${leaks.join('\n')}`,
  );
});
