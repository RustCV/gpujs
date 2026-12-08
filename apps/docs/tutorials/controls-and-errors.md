# OrbitControls & Error Handling

This guide covers interactive camera navigation with `OrbitControls` and production-grade error recovery using `GpuJsError` and `renderer.onDeviceLost()`.

## Damped `OrbitControls`

`OrbitControls` is a zero-dependency camera controller supporting mouse and touch input out of the box:

- **Left-drag**: Spherical orbit around `target`
- **Right-drag / Middle-drag / `Shift` + Left-drag**: Screen-plane pan
- **Mouse wheel**: Exponential zoom toward `target`
- **Touch**: Single-finger orbit; two-finger pinch-zoom and pan simultaneously

::: tip Mobile Touch Ergonomics
Set `touch-action: none;` on your `<canvas>` element in CSS so mobile browsers hand single-finger drags and two-finger pinches directly to `OrbitControls` instead of scrolling or zooming the page.
:::

```ts
import { OrbitControls } from '@gpujs-org/core';

const controls = new OrbitControls(camera, canvas, {
  target: [0, 0.5, 0],           // Initial world-space pivot (default: [0, 0, 0])
  enableDamping: true,           // Exponential inertia smoothing (default: true)
  dampingFactor: 8.0,            // Higher = snappier settle (default: 8.0)
  rotateSpeed: 1.0,              // Orbit multiplier (default: 1.0)
  panSpeed: 1.0,                 // Pan multiplier (default: 1.0)
  zoomSpeed: 1.0,                // Wheel & pinch multiplier (default: 1.0)
  minDistance: 0.5,              // Closest zoom radius (default: 0.5)
  maxDistance: 500.0,            // Farthest zoom radius (default: 500.0)
  minPolarAngle: 0.05,           // Zenith clamp in radians (default: 0.05)
  maxPolarAngle: Math.PI - 0.05, // Nadir clamp in radians (default: Math.PI - 0.05)
  enabled: true,                 // Toggle input without removing listeners (default: true)
});
```

### Runtime Control & Cleanup

1. Call **`controls.update(dt)`** inside `renderer.setAnimationLoop((dt) => ...)` every frame so damping advances smoothly.
2. Call **`controls.setTarget(x, y, z)`** to smoothly focus on a newly picked object or loaded model.
3. If you teleport `camera.position` manually in code, call **`controls.syncFromCamera()`** afterward so internal spherical coordinates match the new pose.
4. Always call **`controls.dispose()`** when unmounting the viewport to detach all `pointerdown` / `pointermove` / `pointerup` / `wheel` / `contextmenu` DOM listeners cleanly.

```ts
// Smoothly focus on a picked point
const hit = await renderer.pick(x, y);
if (hit) {
  controls.setTarget(hit.worldPosition[0], hit.worldPosition[1], hit.worldPosition[2]);
}

// Or snap to a preset camera angle
camera.position.set(10, 8, 10);
controls.target[0] = 0;
controls.target[1] = 0;
controls.target[2] = 0;
controls.syncFromCamera();
```

## Structured `GpuJsError` Codes

Every synchronous and asynchronous failure across both the TypeScript SDK and Rust/WASM core throws a `GpuJsError` carrying a stable, machine-readable `.code` (`GpuJsErrorCode`)—so your application never needs fragile regex matching on error messages:

| `GpuJsError.code` | Cause | Recommended Action |
| --- | --- | --- |
| `'WEBGPU_UNAVAILABLE'` | `navigator.gpu` is missing or blocked (older browser or non-HTTPS origin). | Show a friendly browser-upgrade / fallback banner. |
| `'ADAPTER_NOT_FOUND'` | WebGPU exists, but no suitable GPU adapter could be acquired (e.g. blocklisted driver). | Prompt user to enable hardware acceleration or switch GPU. |
| `'DEVICE_LOST'` | GPU reset, driver crash, sleep/wake loss, or unrecoverable device error. | Display a recovery notice and offer to re-initialize `WebGPURenderer.create()`. |
| `'INVALID_HANDLE'` | Accessed a disposed resource/renderer, or called `loadGLB`/`setEnvironmentHDR` before `WebGPURenderer.create()`. | Guard against calls after teardown / ensure renderer initialization completes first. |
| `'CYCLE_DETECTED'` | Attempted to parent an `ObjectNode` to itself or one of its descendants. | Fix scene hierarchy parenting logic. |
| `'BUFFER_LAYOUT_ERROR'` | Invalid vertex attribute length, non-multiple-of-3 indices, or mismatched RGBA texture byte size. | Validate procedural geometry / typed-array dimensions. |
| `'OUT_OF_BOUNDS'` | Index exceeds `vertexCount`, or `InstancedPool` capacity / count / dirty range is out of bounds. | Clamp indices or call `pool.reserve()` before growing `setCount()`. |
| `'ASSET_DECODE_ERROR'` | HTTP error or corrupt PNG/JPEG/WebP, `.hdr`, or `.glb` payload. | Notify the user and keep the previous scene state intact. |
| `'SHADER_COMPILATION_ERROR'` | WGSL syntax, type, or pipeline validation error inside `compileCustomMaterial()`. | Show WGSL diagnostics to the author; existing materials remain unaffected. |
| `'COMMAND_DECODE_ERROR'` | Malformed binary command stream rejected by the Rust decoder. | Report as an SDK/WASM version mismatch bug. |

## Graceful Fallback & Strict WebGPU Mode

By default (`fallback: 'webgl2'`), `WebGPURenderer.create()` automatically lazy-loads the isolated **`28.2 KB` gzip WebGL2 compatibility backend** when WebGPU is unavailable or no WebGPU adapter exists (see [WebGL2 Compatibility & Mobile](/concepts/webgl2-compatibility)).

If your application requires WebGPU exclusively (for example, Compute Shaders or custom WGSL) and should display a custom upgrade prompt instead of falling back, pass `fallback: 'none'`:

```ts
import { GpuJsError, WebGPURenderer } from '@gpujs-org/core';

async function initViewport(canvas: HTMLCanvasElement, fallbackEl: HTMLElement) {
  try {
    const renderer = await WebGPURenderer.create(canvas, {
      // Remove fallback: 'none' to allow automatic WebGL2 fallback on mobile & legacy browsers
      fallback: 'none',
    });
    console.log('Active backend:', renderer.backend);
    return renderer;
  } catch (err) {
    if (err instanceof GpuJsError) {
      if (err.code === 'WEBGPU_UNAVAILABLE' || err.code === 'ADAPTER_NOT_FOUND') {
        canvas.hidden = true;
        fallbackEl.hidden = false;
        fallbackEl.textContent =
          'This experience requires WebGPU (Chrome 113+, Edge 113+, Safari 18+, or Firefox 141+).';
        return null;
      }
    }
    throw err;
  }
}
```

## Subscribing to `onDeviceLost()`

GPU drivers can reset unexpectedly after OS sleep/wake, GPU timeout (TDR), or external display unplugging. Register an `onDeviceLost()` handler to pause the loop and recover cleanly:

```ts
const unsubscribeDeviceLost = renderer.onDeviceLost((err) => {
  console.error(`[${err.code}] GPU device lost:`, err.message);
  renderer.setAnimationLoop(null);
  showToast('Graphics context was lost. Click Reload to restore the 3D view.');
});

// Remove listener during teardown:
unsubscribeDeviceLost();
```
