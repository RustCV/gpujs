import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const playgroundDistDir = path.resolve(__dirname, '../playground/dist');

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
};

/**
 * Serves the built Playground (`apps/playground/dist`) at `/playground/` during `vite dev`
 * so clicking any Playground deep-link on `http://localhost:5174` works identically to the
 * unified production bundle (`apps/website/dist/playground/`).
 */
function servePlaygroundInDev(): Plugin {
  return {
    name: 'serve-embedded-playground',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '/';
        const [pathname, query = ''] = rawUrl.split('?');
        if (pathname === '/playground') {
          res.statusCode = 302;
          res.setHeader('Location', `/playground/${query ? `?${query}` : ''}`);
          res.end();
          return;
        }
        if (!pathname.startsWith('/playground/')) {
          next();
          return;
        }

        const rel = pathname.slice('/playground/'.length) || 'index.html';
        const filePath = path.resolve(playgroundDistDir, rel);
        if (!filePath.startsWith(playgroundDistDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          next();
          return;
        }

        const ext = path.extname(filePath).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [servePlaygroundInDev()],
  server: {
    fs: {
      allow: ['../..'],
    },
  },
  optimizeDeps: {
    exclude: ['@gpujs-org/core'],
  },
});
