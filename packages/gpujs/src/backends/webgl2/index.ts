import type { GpuJsError } from '../../errors.js';
import type { RenderBackend } from '../types.js';
import { WebGl2Backend } from './webgl2-backend.js';

/**
 * Lazy-loaded dynamic chunk entry point for the isolated pure-TypeScript WebGL2 compatibility
 * backend (`ADR-011`, Constitution v1.2).
 *
 * Isolation guarantee:
 * - Referenced exclusively via dynamic `import('../backends/webgl2/index.js')` inside
 *   `WebGPURenderer.create()`, so `tsup` / Vite / Rollup emit it as a separate chunk that is
 *   never downloaded on WebGPU-capable browsers (`0 KB` WebGPU overhead).
 * - Verified automatically in CI by `scripts/verify-budgets.mjs` (`< 60 KB` gzip ceiling).
 *
 * @param canvas - Target `<canvas>` element on which the `webgl2` context will be created.
 * @param width - Initial physical drawing buffer width in device pixels.
 * @param height - Initial physical drawing buffer height in device pixels.
 * @param onDeviceLost - Callback invoked on `webglcontextlost` events.
 * @returns Initialized {@link RenderBackend} instance (`backend.kind === 'webgl2'`).
 */
export async function createWebGl2Backend(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  onDeviceLost: (err: GpuJsError) => void,
): Promise<RenderBackend> {
  return new WebGl2Backend(canvas, width, height, onDeviceLost);
}
