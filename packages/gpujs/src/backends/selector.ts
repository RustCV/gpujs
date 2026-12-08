import { GpuJsError, type GpuJsErrorCode } from '../errors.js';
import type {
  RenderBackend,
  RendererBackendPreference,
  RendererFallbackMode,
} from './types.js';

/** Minimal browser `navigator.gpu` surface probed before downloading WebGPU WASM. */
export interface NavigatorGpuLike {
  gpu?: {
    requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<unknown>;
  };
}

/** Result of probing whether the current browser can provide a usable WebGPU adapter. */
export type WebGpuProbeResult =
  | { readonly available: true }
  | { readonly available: false; readonly errorCode: GpuJsErrorCode; readonly reason: string };

/**
 * Probes `navigator.gpu` and attempts `requestAdapter()` (trying `'high-performance'` first,
 * then unconstrained `{}` for mobile/low-power adapters) BEFORE fetching the WebGPU `.wasm` binary.
 */
export async function probeWebGpuAvailability(
  nav: NavigatorGpuLike | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as NavigatorGpuLike)
    : undefined,
): Promise<WebGpuProbeResult> {
  const gpu = nav?.gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return {
      available: false,
      errorCode: 'WEBGPU_UNAVAILABLE',
      reason: 'WebGPU (navigator.gpu) is not available in this browser environment.',
    };
  }

  try {
    let adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      adapter = await gpu.requestAdapter({});
    }
    if (!adapter) {
      return {
        available: false,
        errorCode: 'ADAPTER_NOT_FOUND',
        reason: 'Failed to acquire a compatible WebGPU adapter (navigator.gpu.requestAdapter returned null).',
      };
    }
    return { available: true };
  } catch (err) {
    return {
      available: false,
      errorCode: 'ADAPTER_NOT_FOUND',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface SelectBackendParams {
  readonly preference: RendererBackendPreference;
  readonly fallback: RendererFallbackMode;
  readonly navigatorObj?: NavigatorGpuLike;
  readonly createWebGpu: () => Promise<RenderBackend>;
  readonly createWebGl2: () => Promise<RenderBackend>;
}

/**
 * Orchestrates backend selection with strict zero-waste lazy loading:
 * - On WebGPU-capable browsers: never loads the WebGL2 module.
 * - On WebGPU-unavailable browsers with `fallback: 'webgl2'`: skips downloading the WebGPU WASM
 *   binary and dynamically initializes the isolated pure-TS WebGL2 compatibility backend.
 */
export async function selectAndCreateBackend(params: SelectBackendParams): Promise<RenderBackend> {
  const { preference, fallback, navigatorObj, createWebGpu, createWebGl2 } = params;

  if (preference === 'webgl2') {
    return createWebGl2();
  }

  const allowWebGl2Fallback = preference === 'auto' && fallback === 'webgl2';
  const probe = await probeWebGpuAvailability(navigatorObj);

  if (probe.available) {
    try {
      return await createWebGpu();
    } catch (webgpuErr) {
      if (!allowWebGl2Fallback) {
        throw GpuJsError.fromUnknown(webgpuErr, 'WEBGPU_UNAVAILABLE');
      }
      try {
        return await createWebGl2();
      } catch (webglErr) {
        const primary = GpuJsError.fromUnknown(webgpuErr, 'WEBGPU_UNAVAILABLE');
        const secondary = GpuJsError.fromUnknown(webglErr, 'WEBGPU_UNAVAILABLE');
        throw new GpuJsError(
          primary.code,
          `${primary.message} WebGL2 fallback also failed: ${secondary.message}`,
        );
      }
    }
  }

  if (!allowWebGl2Fallback) {
    throw new GpuJsError(probe.errorCode, probe.reason);
  }

  try {
    return await createWebGl2();
  } catch (webglErr) {
    const secondary = GpuJsError.fromUnknown(webglErr, 'WEBGPU_UNAVAILABLE');
    throw new GpuJsError(
      probe.errorCode,
      `${probe.reason} WebGL2 fallback also failed: ${secondary.message}`,
    );
  }
}
