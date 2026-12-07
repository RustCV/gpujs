/**
 * Launches headless Chrome WebGPU against the clean Playground (`?clean=1`) and encodes
 * lightweight looping H.264 MP4 + VP9 WebM fallback videos for all 4 Hero scenes using ffmpeg.
 */
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'apps/website/public/media');
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCENES = [
  { name: 'hero-wave', demo: 'instancing', frames: 75, intervalMs: 50 },
  { name: 'hero-wgsl', demo: 'custom-wgsl', frames: 75, intervalMs: 50 },
  { name: 'hero-pbr', demo: 'pbr', frames: 75, intervalMs: 50 },
  { name: 'hero-picking', demo: 'picking', frames: 75, intervalMs: 50 },
];

// Ensure Playground dist is fresh before recording
execSync('npm --workspace apps/playground run build', { cwd: rootDir, stdio: 'inherit' });

const preview = spawn(
  'npx',
  ['--workspace', 'apps/playground', 'vite', 'preview', '--port', '4185', '--host', '127.0.0.1'],
  { cwd: rootDir, stdio: 'ignore' },
);
const baseUrl = 'http://127.0.0.1:4185/';
for (let i = 0; i < 30; i++) {
  try {
    const r = await fetch(baseUrl);
    if (r.ok) break;
  } catch {}
  await sleep(200);
}

const chromeBin =
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chrome = spawn(
  chromeBin,
  [
    '--headless=new',
    '--remote-debugging-port=9231',
    '--no-first-run',
    '--disable-gpu-sandbox',
    '--enable-unsafe-webgpu',
    '--window-size=960,540',
    `--user-data-dir=${path.join(os.tmpdir(), 'gpujs-chrome-record')}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const tmpFramesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gpujs-hero-frames-'));

try {
  let target = null;
  for (let i = 0; i < 30; i++) {
    try {
      const pages = await (await fetch('http://127.0.0.1:9231/json/list')).json();
      target = pages.find((p) => p.type === 'page');
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error('Could not connect to Chrome CDP');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 1;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 960,
    height: 540,
    deviceScaleFactor: 1,
    mobile: false,
  });

  for (const sc of SCENES) {
    console.log(`\n[record] Capturing ${sc.name} (demo=${sc.demo}, ${sc.frames} frames)...`);
    const frameDir = path.join(tmpFramesRoot, sc.name);
    fs.mkdirSync(frameDir, { recursive: true });

    await send('Page.navigate', { url: `${baseUrl}?clean=1&demo=${sc.demo}` });
    await sleep(2000);

    for (let f = 0; f < sc.frames; f++) {
      const t0 = Date.now();
      const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
      const file = path.join(frameDir, `frame_${String(f).padStart(4, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      const elapsed = Date.now() - t0;
      if (elapsed < sc.intervalMs) await sleep(sc.intervalMs - elapsed);
    }

    const mp4 = path.join(outDir, `${sc.name}.mp4`);
    const webm = path.join(outDir, `${sc.name}.webm`);
    execSync(
      `ffmpeg -y -framerate 20 -i "${frameDir}/frame_%04d.jpg" -c:v libx264 -pix_fmt yuv420p -crf 25 -preset medium -movflags +faststart "${mp4}"`,
      { stdio: 'ignore' },
    );
    execSync(
      `ffmpeg -y -framerate 20 -i "${frameDir}/frame_%04d.jpg" -c:v libvpx-vp9 -b:v 0 -crf 35 -deadline good -cpu-used 4 -an "${webm}"`,
      { stdio: 'ignore' },
    );
    const mp4Kb = (fs.statSync(mp4).size / 1024).toFixed(0);
    const webmKb = (fs.statSync(webm).size / 1024).toFixed(0);
    console.log(`[record] Encoded ${sc.name}: mp4=${mp4Kb} KB | webm=${webmKb} KB`);
  }

  ws.close();
} finally {
  chrome.kill('SIGKILL');
  preview.kill('SIGKILL');
  fs.rmSync(tmpFramesRoot, { recursive: true, force: true });
}
