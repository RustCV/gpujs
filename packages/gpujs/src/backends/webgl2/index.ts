import type { GpuJsError } from '../../errors.js';
import type { RenderBackend } from '../types.js';
import { WebGl2Backend } from './webgl2-backend.js';

/**
 * Lazy-loaded entry point for the isolated pure-TypeScript WebGL2 compatibility backend (`ADR-011`).
 * Never imported or fetched on WebGPU-capable browsers.
 */
export async function createWebGl2Backend(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  onDeviceLost: (err: GpuJsError) => void,
): Promise<RenderBackend> {
  return new WebGl2Backend(canvas, width, height, onDeviceLost);
}
