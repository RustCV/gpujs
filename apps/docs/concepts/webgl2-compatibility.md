# WebGL2 Compatibility & Mobile Guide

Starting in **v0.1.1**, `@gpujs-org/core` ships an **isolated, lazy-loaded pure-TypeScript WebGL2 compatibility backend** (specified in **ADR-011** and **Constitution v1.2**).

Its design goal is uncompromising:

- **Zero compromise on WebGPU**: Rust crates (`gpujs-core`, `gpujs-wasm`, `gpujs-native`) remain 100% WebGPU/Native-only. WebGPU browsers download **`0 KB`** of WebGL2 code.
- **Instant startup on mobile & legacy devices**: Before fetching the `~1 MB` (`418.7 KB` gzip / `328.7 KB` Brotli) `.wasm` binary, `WebGPURenderer.create()` performs a lightweight **pre-WASM WebGPU probe**. When WebGPU is missing or cannot provide an adapter, `gpujs` skips downloading `.wasm` entirely and lazy-loads only the **`28.2 KB` gzip (`23.8 KB` Brotli)** pure-TypeScript WebGL2 chunk.
- **Single Scene & SDK API**: Your application code (`Scene`, `Mesh`, `PbrMaterial`, `InstancedPool`, `OrbitControls`, `scene.loadGltf()`, `scene.setEnvironmentHdr()`, `renderer.pick()`) runs unchanged across both backends.

---

## Architecture: Physical Dual-Backend Isolation (ADR-011)

Rather than compiling `wgpu`'s `gles` backend into WASM (which would bloat the `.wasm` binary and leak OpenGL constraints into `gpujs-core`), `gpujs` separates the two renderers behind a single internal `RenderBackend` command contract:

```text
                      Your Application (TypeScript SDK)
         Scene · Mesh · PbrMaterial · InstancedPool · OrbitControls
                                     │
                      4-byte aligned binary Command Buffer
                                     ▼
                    WebGPURenderer.create(canvas, options)
                                     │
                    ┌────────────────┴────────────────┐
                    │   Pre-WASM Capability Probe     │
                    │  navigator.gpu + requestAdapter │
                    └────────────────┬────────────────┘
                                     │
          ┌──────────────────────────┴──────────────────────────┐
          │ WebGPU available                                    │ WebGPU unavailable /
          │ (or backend: 'webgpu')                              │ backend: 'webgl2'
          ▼                                                     ▼
  WasmWebGpuBackend                                  Dynamic import('./webgl2-*.js')
  ├─ Fetches gpujs_wasm_bg.wasm                      ├─ Skips .wasm download completely!
  │  (418.7 KB gzip / 328.7 KB Brotli)               ├─ Downloads only 28.2 KB gzip chunk
  ├─ 0 KB WebGL2 code downloaded                     ├─ Pure-TS WebGL2 + GLSL ES 3.00
  ├─ Reverse-Z [1, 0] Depth32Float                   ├─ Standard WebGL2 depth + GLSL shaders
  ├─ Compute Frustum Culling + Indirect Draw         ├─ CPU Frustum Culling + Instanced Draw
  └─ Native Rust glTF / HDR / SAH BVH                └─ Pure-TS glTF / HDR / SAH BVH
```

---

## Controlling Backend Selection

`WebGPURenderer.create()` exposes two optional fields — `backend` and `fallback` — plus a read-only `renderer.backend` property so you can adapt UI badges, quality presets, or telemetry at runtime.

### 1. Default Behavior (Recommended for Production & Mobile)

By default, `backend` is `'auto'` and `fallback` is `'webgl2'`. Desktop Chrome/Edge/Safari Technology Preview run on full Rust/WASM WebGPU, while mobile WebViews, Android devices without a WebGPU adapter, older Safari, and Firefox fall back seamlessly to WebGL2:

```ts
import { WebGPURenderer } from '@gpujs-org/core';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

// Default: backend: 'auto', fallback: 'webgl2'
const renderer = await WebGPURenderer.create(canvas, {
  autoResize: true,
  msaa: 4,
  toneMapping: 'aces',
});

console.log('Active backend:', renderer.backend); // 'webgpu' | 'webgl2'

if (renderer.backend === 'webgl2') {
  // Optional: show a subtle compatibility badge or scale instance counts on low-end phones
  console.info('Running on isolated WebGL2 compatibility backend.');
}
```

### 2. Strict WebGPU-Only Mode (`fallback: 'none'`)

If your application strictly requires WebGPU Compute Shaders, WGSL custom pipelines, or 100k+ GPU-culled instances and prefers to display a custom upgrade screen instead of falling back:

```ts
import { GpuJsError, WebGPURenderer } from '@gpujs-org/core';

try {
  const renderer = await WebGPURenderer.create(canvas, {
    fallback: 'none', // Never load WebGL2; throw structured GpuJsError instead
  });
} catch (err) {
  if (err instanceof GpuJsError) {
    if (err.code === 'WEBGPU_UNAVAILABLE') {
      showBanner('Your browser does not expose navigator.gpu. Please enable WebGPU.');
    } else if (err.code === 'ADAPTER_NOT_FOUND') {
      showBanner('WebGPU is enabled, but no compatible GPU adapter was found.');
    }
  }
}
```

### 3. Force WebGL2 for Testing (`backend: 'webgl2'`)

Force the isolated WebGL2 backend on any WebGPU-capable desktop machine to verify visual parity, custom GLSL fallbacks, and mobile performance:

```ts
const renderer = await WebGPURenderer.create(canvas, {
  backend: 'webgl2',
});
// renderer.backend === 'webgl2'
```

You can also test this live in the official Playground by appending `?backend=webgl2` to the URL:
- `https://gpujs.org/playground/?demo=pbr&backend=webgl2`
- `https://gpujs.org/playground/?demo=instancing&backend=webgl2`

---

## Backend Selection Matrix

| `backend` | `fallback` | WebGPU Available? | Result |
| :--- | :--- | :---: | :--- |
| `'auto'` *(default)* | `'webgl2'` *(default)* | Yes | Initializes **WebGPU (`gpujs-wasm`)**; `0 KB` WebGL2 loaded. |
| `'auto'` *(default)* | `'webgl2'` *(default)* | No | Skips `.wasm`; lazy-loads **WebGL2 (`28.2 KB` gzip)**. |
| `'auto'` | `'none'` | Yes | Initializes **WebGPU (`gpujs-wasm`)**. |
| `'auto'` | `'none'` | No | Throws `GpuJsError('WEBGPU_UNAVAILABLE' \| 'ADAPTER_NOT_FOUND')`. |
| `'webgpu'` | `'webgl2'` or `'none'` | Yes | Initializes **WebGPU (`gpujs-wasm`)**. |
| `'webgpu'` | `'webgl2'` or `'none'` | No | Throws `GpuJsError` (explicit `'webgpu'` never silently downgrades). |
| `'webgl2'` | Any | Any | Skips WebGPU probe & `.wasm`; lazy-loads **WebGL2**. |

::: tip Adapter Retry on Mobile & Integrated GPUs
During the pre-WASM probe, `gpujs` first calls `navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })`. Some mobile/Android drivers and laptops return `null` for `high-performance` while succeeding with default preferences — so `gpujs` automatically retries `navigator.gpu.requestAdapter()` without power preference constraints before deciding to fall back to WebGL2.
:::

---

## Feature Parity & Graceful Downgrade Table

Every SDK class works on both backends. Where WebGL2 lacks hardware Compute Shaders or WGSL support, the isolated compatibility backend provides a clean, predictable fallback:

| Capability | WebGPU Core (`gpujs-wasm`) | Isolated WebGL2 Backend | Notes |
| :--- | :--- | :--- | :--- |
| **Scene Graph, Cameras, `OrbitControls`** | Full Parity | Full Parity | Driven by the same binary Command Buffer |
| **Cook-Torrance PBR (`PbrMaterial`)** | Full GGX + Compute IBL | GGX PBR + Analytic/HDR IBL | BaseColor, Metallic-Roughness, Normal, AO, Emissive supported |
| **Binary glTF 2.0 (`.glb`) & `.hdr`** | Native Rust decoders | Pure-TS `.glb` & `.hdr` decoders | Same `scene.loadGltf()` & `scene.setEnvironmentHdr()` API |
| **`InstancedPool` (48 B TRS)** | Compute 6-plane culling + `draw_indexed_indirect` | CPU 6-plane frustum culling + `drawElementsInstanced` | Same `InstancedPool` buffers & `reserve()` API; tested at 10,000+ cubes on Android mobile |
| **Depth Buffer** | Reverse-Z `[1, 0]` (`Depth32Float`) | Standard WebGL2 depth (`[-1, 1]` NDC) | Isolated strictly inside `backends/webgl2/math.ts` |
| **Directional Soft Shadows** | Reverse-Z rotated Poisson PCF | Directional shadow map PCF | Automatically enabled for `castShadow: true` |
| **HDR Post-FX & Tone Mapping** | 5-Pass HDR Render Graph, 6-level Karis Bloom, ACES / AgX / Linear | ACES / AgX / Linear tone mapping + lightweight HDR exposure | Graceful visual degradation on WebGL2 |
| **MSAA** | Dynamic `4×` / `1×` HDR MSAA | WebGL2 multisample renderbuffer / canvas antialias | Respects `msaa: 1 \| 4` |
| **CPU Raycasting (`scene.raycast`)** | Rust 8-bin SAH BVH | Pure-TS SAH BVH (`bvh.ts`) | Exact hit point, triangle index, barycentric normal & UV |
| **GPU Picking (`pick` / `pickRect`)** | `Rgba32Uint` ID + Depth pass | Offscreen ID render target + readback | Same `GpuPickHit` / `GpuPickId` return contracts |
| **`CustomShaderMaterial`** | Raw WGSL & PBR-Hook WGSL (with displaced shadows) | Optional `vertexGlsl` / `fragmentGlsl` (GLSL ES 3.00), or graceful PBR fallback | See custom shader section below |

---

## Custom Shaders on WebGL2 (`vertexGlsl` & `fragmentGlsl`)

WebGL2 browsers cannot execute WGSL directly. To keep your app working cleanly everywhere without branching scene code, `CustomShaderMaterial` accepts optional **GLSL ES 3.00** overrides (`vertexGlsl` and `fragmentGlsl`):

```ts
import { CustomShaderMaterial } from '@gpujs-org/core';

const hologram = new CustomShaderMaterial({
  mode: 'raw',
  // Primary WebGPU WGSL shaders
  vertexWgsl: /* wgsl */ `
    @vertex fn vs_main(v: VertexInput) -> VertexOutput { /* ... */ }
  `,
  fragmentWgsl: /* wgsl */ `
    @fragment fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> { /* ... */ }
  `,
  // Optional WebGL2 GLSL ES 3.00 fallback shaders
  vertexGlsl: /* glsl */ `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 a_position;
    layout(location = 1) in vec3 a_normal;
    uniform mat4 u_viewProj;
    uniform mat4 u_model;
    out vec3 v_worldPos;
    out vec3 v_normal;
    void main() {
      vec4 wp = u_model * vec4(a_position, 1.0);
      v_worldPos = wp.xyz;
      v_normal = mat3(u_model) * a_normal;
      gl_Position = u_viewProj * wp;
    }
  `,
  fragmentGlsl: /* glsl */ `#version 300 es
    precision highp float;
    in vec3 v_worldPos;
    in vec3 v_normal;
    uniform vec3 u_cameraPos;
    uniform vec4 u_custom[16];
    out vec4 fragColor;
    void main() {
      vec3 N = normalize(v_normal);
      vec3 V = normalize(u_cameraPos - v_worldPos);
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      vec3 tint = u_custom[0].rgb;
      fragColor = vec4(tint * (0.25 + fresnel * 1.4), 1.0);
    }
  `,
  uniforms: {
    uColor: [0.15, 0.85, 1.0, 1.0],
  },
});

await renderer.compileCustomMaterial(hologram);
```

- When **both** `vertexGlsl` and `fragmentGlsl` are provided, the WebGL2 backend compiles them as a GLSL ES 3.00 program, binds `u_viewProj`, `u_model`, `u_cameraPos`, `u_time`, and `u_custom[16]`, and surfaces compilation errors as `GpuJsError('SHADER_COMPILATION_ERROR')`.
- When `vertexGlsl` / `fragmentGlsl` are **omitted** (for example in quick prototypes or `pbr-hook` materials), the WebGL2 backend **does not crash** — it renders the mesh using a safe built-in PBR approximation with `baseColor`, `metallic`, and `roughness`.

---

## Mobile Deployment Best Practices

1. **Cap `maxDevicePixelRatio` on high-DPI phones**:
   Many flagship phones report `devicePixelRatio === 3`. Keep `maxDevicePixelRatio: 2` (the default) or `1.5` on `renderer.backend === 'webgl2'` to cut fragment shading cost by over 2×.
2. **Prevent browser scroll gestures on the canvas**:
   Add `touch-action: none` in CSS on your `<canvas>` element so single-finger orbit and two-finger pinch-to-zoom in `OrbitControls` never fight native page scrolling.
3. **Adapt heavy instance counts dynamically**:
   When `renderer.backend === 'webgl2'`, CPU frustum culling replaces GPU compute culling. Scaling default instance counts (for example, `100_000` on WebGPU vs `10_000` on mobile WebGL2) keeps mobile frame rates smooth (`30–60 FPS`) with low thermal load.
4. **Preserve dynamic code-splitting in your bundler**:
   Vite, Rollup, esbuild, and Webpack 5 automatically preserve the dynamic `import()` boundary inside `@gpujs-org/core`, keeping the `28.2 KB` gzip WebGL2 chunk separate from your main entry bundle. Avoid forcing `inlineDynamicImports: true` unless you intentionally want a single-file bundle.

---

## Troubleshooting

### Why did my mobile browser use WebGL2 even though Chrome says WebGPU is supported?
Many Android and HarmonyOS devices expose `navigator.gpu`, yet `navigator.gpu.requestAdapter()` returns `null` due to driver blocklists or missing Vulkan 1.1+ features. `gpujs` probes `requestAdapter()` before loading WASM and falls back automatically so users never hit a blank screen.

### Both WebGPU and WebGL2 failed to initialize
If a headless environment, privacy browser, or software VM disables both WebGPU and WebGL2, `WebGPURenderer.create()` throws `GpuJsError('WEBGPU_UNAVAILABLE')` (or `'ADAPTER_NOT_FOUND'`) with a diagnostic message explaining why both backends failed. Catch `GpuJsError` to render a static fallback image or upgrade prompt.
