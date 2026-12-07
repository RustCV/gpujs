import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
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

// 5. Inject parallel `<link rel="preload">` for `.wasm` and deduplicate Playground's copy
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
