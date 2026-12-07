import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsRoot = path.resolve(__dirname, '..');

const REQUIRED_PAGES = [
  'index.md',
  'guide/introduction.md',
  'guide/installation.md',
  'guide/quick-start.md',
  'concepts/coordinates-reverse-z.md',
  'concepts/scene-and-lifecycle.md',
  'concepts/geometry-materials-textures.md',
  'concepts/lighting-ibl-transparency.md',
  'concepts/render-graph-shadows-post.md',
  'tutorials/gltf-and-hdr.md',
  'tutorials/instancing-100k.md',
  'tutorials/dual-picking.md',
  'tutorials/custom-wgsl.md',
  'tutorials/controls-and-errors.md',
  'reference/api.md',
  'reference/architecture.md',
  'reference/briefings.md',
];

const BRIEFING_PAGES = [
  'zh/briefings/01-wgpu-and-reverse-z.md',
  'zh/briefings/02-wgsl-pbr-and-ibl-compute.md',
  'zh/briefings/03-gpu-driven-culling-indirect.md',
  'zh/briefings/04-render-graph-shadows-bloom.md',
  'zh/briefings/05-dual-picking-and-custom-wgsl.md',
  'zh/briefings/06-wasm-perf-and-release.md',
];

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

test('all 6 deep-dive technical briefings are integrated into docs', () => {
  for (const rel of BRIEFING_PAGES) {
    const full = path.join(docsRoot, rel);
    assert.ok(fs.existsSync(full), `Missing integrated briefing: ${rel}`);
    assert.ok(fs.readFileSync(full, 'utf8').trim().length >= 500, `Briefing too short: ${rel}`);
  }
});

test('documentation uses @gpujs-org/core package name and gpujs-org GitHub links consistently', () => {
  const checkFiles = [
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, p)),
    ...REQUIRED_PAGES.map((p) => path.join(docsRoot, 'zh', p)),
  ];
  for (const f of checkFiles) {
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    assert.equal(text.includes("from 'gpujs'"), false, `Stale import "from 'gpujs'" in ${f}`);
    assert.equal(text.includes('RustCV/gpujs'), false, `Stale RustCV/gpujs link in ${f}`);
  }
});
