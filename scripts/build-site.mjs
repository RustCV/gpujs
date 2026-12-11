import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { dedupeSiteWasmAndInjectPreload } from './site-wasm-opt.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const websiteDir = resolve(rootDir, 'apps/website');
const playgroundDist = resolve(rootDir, 'apps/playground/dist');
const docsDist = resolve(rootDir, 'apps/docs/.vitepress/dist');
const websiteDist = resolve(websiteDir, 'dist');
const docsAssets = resolve(rootDir, 'docs/assets');
const websitePublicAssets = resolve(websiteDir, 'public/assets');

function run(cmd) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: rootDir, stdio: 'inherit' });
}

// 1. Sync curated showcase screenshots into apps/website/public/assets
if (existsSync(docsAssets)) {
  mkdirSync(websitePublicAssets, { recursive: true });
  cpSync(docsAssets, websitePublicAssets, { recursive: true, force: true });
}

// 2. Build Playground (relative base './'), VitePress Docs (base '/docs/'), and Website
run('npm --workspace apps/playground run build');
run('npm --workspace apps/docs run build');
run('npm --workspace apps/website run build');

// 3. Embed Playground dist under apps/website/dist/playground/ and Docs under apps/website/dist/docs/
const embeddedPlayground = resolve(websiteDist, 'playground');
rmSync(embeddedPlayground, { recursive: true, force: true });
cpSync(playgroundDist, embeddedPlayground, { recursive: true });

const embeddedDocs = resolve(websiteDist, 'docs');
rmSync(embeddedDocs, { recursive: true, force: true });
cpSync(docsDist, embeddedDocs, { recursive: true });

// 4. Add .nojekyll and CNAME (`gpujs.org`) for GitHub Pages custom domain deployment
writeFileSync(resolve(websiteDist, '.nojekyll'), '');
writeFileSync(resolve(websiteDist, 'CNAME'), 'gpujs.org\n');

// 5. Generate SEO sitemap.xml and GEO llms-full.txt
const SITE_ORIGIN = 'https://gpujs.org';
const docsSrcDir = resolve(rootDir, 'apps/docs');

function walkFiles(dir, ext) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '.vitepress' || entry.name === 'node_modules') continue;
      out.push(...walkFiles(full, ext));
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out.sort();
}

const today = new Date().toISOString().slice(0, 10);
const docsHtmlFiles = walkFiles(embeddedDocs, '.html').filter((f) => basename(f) !== '404.html');
const sitemapUrls = [
  { loc: `${SITE_ORIGIN}/`, priority: '1.0' },
  { loc: `${SITE_ORIGIN}/?lang=zh`, priority: '0.9' },
  { loc: `${SITE_ORIGIN}/playground/`, priority: '0.9' },
];
for (const file of docsHtmlFiles) {
  const rel = relative(websiteDist, file).split(sep).join('/');
  const cleanRel = rel.replace(/(^|\/)index\.html$/, '$1');
  const priority = cleanRel === 'docs/' || cleanRel === 'docs/zh/' ? '0.9' : '0.8';
  sitemapUrls.push({ loc: `${SITE_ORIGIN}/${cleanRel}`, priority });
}
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls
  .map(
    (u) => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${today}</lastmod>
    <priority>${u.priority}</priority>
  </url>`,
  )
  .join('\n')}
</urlset>
`;
writeFileSync(resolve(websiteDist, 'sitemap.xml'), sitemapXml, 'utf8');
console.log(`[gpujs site] Generated sitemap.xml (${sitemapUrls.length} URLs)`);

const llmsSummary = readFileSync(resolve(websiteDir, 'public/llms.txt'), 'utf8').trim();
const enDocsMd = walkFiles(docsSrcDir, '.md').filter(
  (f) => !relative(docsSrcDir, f).split(sep).join('/').startsWith('zh/') && basename(f) !== 'index.md',
);
const llmsSections = [llmsSummary];
for (const file of enDocsMd) {
  const rel = relative(docsSrcDir, file).split(sep).join('/');
  const body = readFileSync(file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
  llmsSections.push(`\n---\nSource: ${SITE_ORIGIN}/docs/${rel.replace(/\.md$/, '.html')}\n\n${body}`);
}
writeFileSync(resolve(websiteDist, 'llms-full.txt'), `${llmsSections.join('\n')}\n`, 'utf8');
console.log(`[gpujs site] Generated llms-full.txt (${enDocsMd.length} EN docs concatenated)`);

// 6. Inject parallel `<link rel="preload">` for `.wasm` and deduplicate Playground's copy
// so Homepage -> Playground shares 100% browser WASM cache (0 KB repeat download!).
const opt = dedupeSiteWasmAndInjectPreload(websiteDist);
if (opt.wasmFile) {
  const savedKb = (opt.removedDuplicateBytes / 1024).toFixed(1);
  console.log(
    `[gpujs site] WASM preload injected + Playground deduped (${opt.wasmFile}, saved ${savedKb} KB duplicate)`,
  );
}

console.log(`\n[gpujs site] Unified static bundle ready for GitHub Pages at:\n  ${websiteDist}`);
console.log(`  - Landing page : ${websiteDist}/index.html`);
console.log(`  - Docs (EN/ZH) : ${embeddedDocs}/index.html`);
console.log(`  - Playground   : ${embeddedPlayground}/index.html`);
