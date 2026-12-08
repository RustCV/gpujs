/**
 * Pre-WASM Backend Capability Probe & Lazy Selection State Machine (`ADR-011`).
 *
 * Key performance invariant:
 * - On non-WebGPU browsers (e.g. Android/HarmonyOS devices where `requestAdapter()` returns
 *   `null`, embedded WebViews, or older Safari/Firefox), this module detects the lack of a
 *   usable WebGPU adapter **before** fetching `gpujs_wasm_bg.wasm` (~1 MB raw), skipping the
 *   WASM download completely and dynamically loading only the lightweight WebGL2 chunk.
 * - On WebGPU-capable browsers, the `createWebGl2` dynamic-import callback is never invoked,
 *   guaranteeing strictly `0 KB` of WebGL2 compatibility overhead.
 */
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
    // Prefer discrete / high-performance adapters first (important on dual-GPU laptops),
    // then retry with unconstrained `{}` because many mobile & integrated GPU drivers
    // reject `powerPreference: 'high-performance'` while succeeding with default options.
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

/** Dependency-injected inputs for {@link selectAndCreateBackend} (enables pure unit testing). */
export interface SelectBackendParams {
  /** Requested backend strategy (`'auto'`, `'webgpu'`, or `'webgl2'`). */
  readonly preference: RendererBackendPreference;
  /** Fallback policy when `preference === 'auto'` and WebGPU cannot initialize. */
  readonly fallback: RendererFallbackMode;
  /** Optional navigator stub for deterministic unit tests (defaults to global `navigator`). */
  readonly navigatorObj?: NavigatorGpuLike;
  /** Lazy factory that fetches WASM and initializes `WasmWebGpuBackend`. */
  readonly createWebGpu: () => Promise<RenderBackend>;
  /** Lazy factory that dynamically imports `./webgl2/index.js` and initializes `WebGl2Backend`. */
  readonly createWebGl2: () => Promise<RenderBackend>;
}

/**
 * Orchestrates backend selection with strict zero-waste lazy loading:
 * - `preference === 'webgl2'`: skips WebGPU probing and `.wasm` download entirely.
 * - `preference === 'webgpu'`: strictly requires WebGPU and never silently downgrades.
 * - `preference === 'auto'`: probes WebGPU first; if available, initializes WebGPU (`0 KB`
 *   WebGL2 loaded). If unavailable (or if WebGPU init throws) and `fallback === 'webgl2'`,
 *   seamlessly initializes the isolated pure-TS WebGL2 backend without downloading `.wasm`.
 *   If both backends fail, preserves the primary WebGPU error code while appending the
 *   secondary WebGL2 diagnostic message.
 */
export async function selectAndCreateBackend(params: SelectBackendParams): Promise<RenderBackend> {
  const { preference, fallback, navigatorObj, createWebGpu, createWebGl2 } = params;

  // Explicit WebGL2 override: bypass WebGPU probe & WASM fetch completely.
  if (preference === 'webgl2') {
    return createWebGl2();
  }

  // Only `'auto'` + `'webgl2'` permits fallback; explicit `'webgpu'` must fail loudly.
  const allowWebGl2Fallback = preference === 'auto' && fallback === 'webgl2';
  const probe = await probeWebGpuAvailability(navigatorObj);

  if (probe.available) {
    try {
      return await createWebGpu();
    } catch (webgpuErr) {
      if (!allowWebGl2Fallback) {
        throw GpuJsError.fromUnknown(webgpuErr, 'WEBGPU_UNAVAILABLE');
      }
      // Handle rare runtime failures after probe succeeded (e.g. surface configure / device error).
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

  // Pre-WASM probe failed: either fail fast (`fallback: 'none'` / `backend: 'webgpu'`) or
  // jump straight into the isolated WebGL2 chunk without fetching `gpujs_wasm_bg.wasm`.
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
