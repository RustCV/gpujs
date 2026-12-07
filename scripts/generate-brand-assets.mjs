/**
 * Generates the official Option A (Isometric Cube-G) SVG logos, PNG app icons
 * (16/32/48/180/512px), and a multi-resolution `favicon.ico` across `docs/assets`,
 * `apps/website/public`, and `apps/playground/public`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const LOGO_A_MARK = `
  <defs>
    <linearGradient id="a-top" x1="54" y1="42" x2="202" y2="108" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#8DF59B"/>
      <stop offset="55%" stop-color="#3FB950"/>
      <stop offset="100%" stop-color="#26A67D"/>
    </linearGradient>
    <linearGradient id="a-left" x1="54" y1="86" x2="128" y2="214" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="55%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1D4ED8"/>
    </linearGradient>
    <linearGradient id="a-right" x1="128" y1="120" x2="204" y2="214" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#58A6FF"/>
      <stop offset="100%" stop-color="#38BDF8"/>
    </linearGradient>
    <linearGradient id="a-beam" x1="122" y1="128" x2="204" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#A7F3D0"/>
      <stop offset="50%" stop-color="#4ADE80"/>
      <stop offset="100%" stop-color="#38BDF8"/>
    </linearGradient>
  </defs>
  <path d="M128 38 L204 82 L171 101 L128 76 L85 101 L52 82 Z" fill="url(#a-top)" stroke="url(#a-top)" stroke-width="4" stroke-linejoin="round"/>
  <path d="M52 88 L85 107 L85 153 L128 178 L128 216 L52 172 Z" fill="url(#a-left)" stroke="url(#a-left)" stroke-width="4" stroke-linejoin="round"/>
  <path d="M134 216 L204 175 L204 126 L171 145 L171 156 L134 178 Z" fill="url(#a-right)" stroke="url(#a-right)" stroke-width="4" stroke-linejoin="round"/>
  <path d="M128 119 L170 95 L204 115 L162 139 Z" fill="url(#a-beam)" stroke="url(#a-beam)" stroke-width="3" stroke-linejoin="round"/>
  <path d="M128 125 L158 142 L158 158 L128 141 Z" fill="#1E3A8A" opacity="0.85"/>`;

const BADGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#131B2A"/>
      <stop offset="100%" stop-color="#070A10"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7EE787" stop-opacity="0.48"/>
      <stop offset="50%" stop-color="#58A6FF" stop-opacity="0.30"/>
      <stop offset="100%" stop-color="#A371F7" stop-opacity="0.38"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="244" height="244" rx="56" fill="url(#bg)" stroke="url(#rim)" stroke-width="5"/>${LOGO_A_MARK}
</svg>
`;

const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">${LOGO_A_MARK}
</svg>
`;

const WORDMARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 120">
  <defs>
    <linearGradient id="w-bg" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#131B2A"/>
      <stop offset="100%" stop-color="#070A10"/>
    </linearGradient>
    <linearGradient id="w-rim" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7EE787" stop-opacity="0.48"/>
      <stop offset="50%" stop-color="#58A6FF" stop-opacity="0.30"/>
      <stop offset="100%" stop-color="#A371F7" stop-opacity="0.38"/>
    </linearGradient>
    <linearGradient id="w-js" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#7EE787"/>
      <stop offset="100%" stop-color="#58A6FF"/>
    </linearGradient>
  </defs>
  <g transform="translate(12, 12) scale(0.375)">
    <rect x="6" y="6" width="244" height="244" rx="56" fill="url(#w-bg)" stroke="url(#w-rim)" stroke-width="5"/>${LOGO_A_MARK}
  </g>
  <text x="128" y="82" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif" font-size="72" letter-spacing="-2.5">
    <tspan fill="#F0F6FC" font-weight="800">gpu</tspan><tspan fill="url(#w-js)" font-weight="600">js</tspan>
  </text>
</svg>
`;

/** Packs multiple PNG buffers into a standard multi-size Windows/Web `.ico` file. */
function packIco(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  for (let i = 0; i < count; i++) {
    const { size, png } = entries[i];
    const base = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, base);
    header.writeUInt8(size >= 256 ? 0 : size, base + 1);
    header.writeUInt8(0, base + 2); // palette
    header.writeUInt8(0, base + 3); // reserved
    header.writeUInt16LE(1, base + 4); // planes
    header.writeUInt16LE(32, base + 6); // bpp
    header.writeUInt32LE(png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries.map((e) => e.png)]);
}

async function renderSvgToPng(svgPath, size, outPng) {
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden"><img src="file://${svgPath}" width="${size}" height="${size}" style="display:block"/></body></html>`;
  const tmpHtml = path.join(path.dirname(outPng), `render_${size}.html`);
  fs.writeFileSync(tmpHtml, html);
  const chromeBin =
    process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--default-background-color=00000000',
      `--window-size=${size},${size}`,
      '--force-device-scale-factor=1',
      `--screenshot=${outPng}`,
      `file://${tmpHtml}`,
    ],
    { stdio: 'ignore' },
  );
  await new Promise((resolve) => proc.on('close', resolve));
}

// 1. Write canonical SVGs
const docsAssets = path.resolve(rootDir, 'docs/assets');
const webPublic = path.resolve(rootDir, 'apps/website/public');
const pgPublic = path.resolve(rootDir, 'apps/playground/public');
for (const d of [docsAssets, webPublic, pgPublic]) fs.mkdirSync(d, { recursive: true });

const badgeSvgPath = path.join(docsAssets, 'logo.svg');
fs.writeFileSync(badgeSvgPath, BADGE_SVG);
fs.writeFileSync(path.join(docsAssets, 'logo-mark.svg'), MARK_SVG);
fs.writeFileSync(path.join(docsAssets, 'logo-wordmark.svg'), WORDMARK_SVG);
fs.writeFileSync(path.join(webPublic, 'favicon.svg'), BADGE_SVG);
fs.writeFileSync(path.join(pgPublic, 'favicon.svg'), BADGE_SVG);

// 2. Render crisp PNGs at 16, 32, 48, 180, 512px via Chrome's SVG engine
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpujs-icons-'));
try {
  const pngBySize = new Map();
  for (const size of [16, 32, 48, 180, 512]) {
    const outPng = path.join(tmpDir, `icon-${size}.png`);
    await renderSvgToPng(badgeSvgPath, size, outPng);
    pngBySize.set(size, fs.readFileSync(outPng));
    console.log(`[brand] Rendered ${size}x${size} PNG (${pngBySize.get(size).length} B)`);
  }

  // Pack multi-resolution favicon.ico (16 + 32 + 48)
  const icoBuf = packIco([
    { size: 16, png: pngBySize.get(16) },
    { size: 32, png: pngBySize.get(32) },
    { size: 48, png: pngBySize.get(48) },
  ]);

  fs.writeFileSync(path.join(webPublic, 'favicon.ico'), icoBuf);
  fs.writeFileSync(path.join(pgPublic, 'favicon.ico'), icoBuf);
  fs.writeFileSync(path.join(webPublic, 'apple-touch-icon.png'), pngBySize.get(180));
  fs.writeFileSync(path.join(pgPublic, 'apple-touch-icon.png'), pngBySize.get(180));
  fs.writeFileSync(path.join(docsAssets, 'icon-512.png'), pngBySize.get(512));

  console.log(`[brand] Packed multi-size favicon.ico (${icoBuf.length} B) into website & playground.`);
  console.log(`[brand] Generated docs/assets/icon-512.png (ready for GitHub gpujs-org avatar).`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
