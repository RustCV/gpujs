import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const playgroundDistDir = path.resolve(__dirname, '../playground/dist');
const docsDistDir = path.resolve(__dirname, '../docs/.vitepress/dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function resolveStaticFile(baseDir: string, rel: string): string | null {
  const cleanRel = rel.replace(/^\/+/, '');
  const candidates = cleanRel
    ? [
        path.resolve(baseDir, cleanRel),
        path.resolve(baseDir, cleanRel, 'index.html'),
        path.resolve(baseDir, `${cleanRel}.html`),
      ]
    : [path.resolve(baseDir, 'index.html')];

  for (const candidate of candidates) {
    if (
      candidate.startsWith(baseDir) &&
      fs.existsSync(candidate) &&
      !fs.statSync(candidate).isDirectory()
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Serves the built Playground (`apps/playground/dist`) at `/playground/` and VitePress Docs
 * (`apps/docs/.vitepress/dist`) at `/docs/` during `vite dev` so every deep-link on
 * `http://localhost:5174` works identically to the unified production bundle.
 */
function serveEmbeddedAppsInDev(): Plugin {
  const mounts: Array<{ prefix: string; dir: string }> = [
    { prefix: '/playground', dir: playgroundDistDir },
    { prefix: '/docs', dir: docsDistDir },
  ];

  return {
    name: 'serve-embedded-apps',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '/';
        const [pathname, query = ''] = rawUrl.split('?');

        for (const { prefix, dir } of mounts) {
          if (pathname === prefix) {
            res.statusCode = 302;
            res.setHeader('Location', `${prefix}/${query ? `?${query}` : ''}`);
            res.end();
            return;
          }
          if (!pathname.startsWith(`${prefix}/`)) continue;

          const rel = decodeURIComponent(pathname.slice(prefix.length + 1));
          const filePath = resolveStaticFile(dir, rel);
          if (!filePath) {
            next();
            return;
          }

          const ext = path.extname(filePath).toLowerCase();
          res.statusCode = 200;
          res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
          fs.createReadStream(filePath).pipe(res);
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serveEmbeddedAppsInDev()],
  server: {
    fs: {
      allow: ['../..'],
    },
  },
  optimizeDeps: {
    exclude: ['@gpujs-org/core'],
  },
});
