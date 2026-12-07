# Feature Spec: 001 Core Scene Graph, Renderer & Dual-Target Runtime

- **Status**: Ready for Approval
- **Milestone**: v0.1 / Week 1
- **Related ADRs**: ADR-001, ADR-002, ADR-003, ADR-007, ADR-008, ADR-009, ADR-010

---

## 1. Overview & Goals
Establish the foundational dual-target (`WebGPU/WASM` + `Native`) runtime, scene graph, camera system, built-in primitive geometries, Reverse-Z rendering foundation, batched JS-to-WASM command synchronization, and headless visual regression testing infrastructure. This feature provides the clean, zero-baggage core upon which all higher-level PBR, GPU-Driven Instancing, Render Graph, and Picking capabilities are built.

---

## 2. User Scenarios & Observable Flows
1. **Browser Initialization**: A frontend developer creates a `WebGPURenderer` bound to an HTML `<canvas>` via an async factory, constructs a `Scene`, adds a `PerspectiveCamera` and `Mesh` built from a built-in `BoxGeometry`, and runs `renderer.setAnimationLoop(dt => renderer.render(scene, camera))` at 60 FPS.
2. **Hierarchical Transforms**: A developer parents child nodes under a parent node, modifies parent position/rotation/scale or `visible`, and observes all descendants inherit world transforms and visibility deterministically on the next frame.
3. **Resource Lifecycle**: A developer explicitly calls `dispose()` on geometries, materials, or meshes to reclaim GPU/engine memory immediately; if forgotten, garbage-collected JS wrapper handles trigger automatic fallback cleanup without leaking GPU buffers.
4. **Responsive Viewport & Error Recovery**: When the canvas resizes or device pixel ratio changes (with `autoResize: true`), the renderer smoothly updates swapchain and depth buffers without distortion. On browsers lacking WebGPU, `WebGPURenderer.create()` rejects with a structured `GpuJsError`.
5. **Native & Headless Verification**: An engineer runs the same core scene in a native desktop window (macOS Metal) or headless offscreen mode to output a deterministic PNG image and compare it against a golden baseline.

---

## 3. Functional Requirements
- **FR-001 (Async Renderer Lifecycle)**: Provide `WebGPURenderer.create(canvas, options?)` returning a Promise. Support `autoResize` (via `ResizeObserver` respecting `devicePixelRatio`, configurable max DPR cap) as well as manual `setSize(width, height, dpr?)`, `dispose()`, and `onDeviceLost(callback)` registration.
- **FR-002 (Structured Error Contract)**: Reject initialization or invalid operations with a typed `GpuJsError` containing a machine-readable `code` (e.g., `WEBGPU_UNAVAILABLE`, `ADAPTER_NOT_FOUND`, `DEVICE_LOST`, `INVALID_HANDLE`, `BUFFER_LAYOUT_ERROR`) and actionable human-readable message.
- **FR-003 (Hierarchical Scene Graph)**: Support `Scene` and `ObjectNode` / `Mesh` hierarchy with:
  - Local `position` (`vec3`), `rotation` (both `Quaternion` and `Euler` XYZ synchronized), `scale` (`vec3`), `lookAt(target, up?)`.
  - Parent-child attachment (`add`, `remove`, reparenting without cycles).
  - Recursive `visible` inheritance (hiding a parent hides all descendants).
  - 32-bit `layers` bitmask filtering (`node.layers` matched against `camera.layers`).
- **FR-004 (Dual Camera System)**: Provide `PerspectiveCamera(fovDeg, aspect, near, far)` and `OrthographicCamera(left, right, top, bottom, near, far)`, both conforming to Right-Handed Y-up world coordinates and Reverse-Z depth projection (`near -> 1.0`, `far -> 0.0`).
- **FR-005 (Built-in Primitives & Custom Geometry)**:
  - Provide 6 built-in geometry factories with valid normals, UVs, and tangents: `BoxGeometry`, `SphereGeometry`, `PlaneGeometry`, `CylinderGeometry`, `TorusGeometry`, and `FullScreenQuadGeometry`.
  - Provide `Geometry.fromAttributes({ position, normal?, uv?, tangent?, index? })` accepting `Float32Array` / `Uint16Array` / `Uint32Array` to construct arbitrary custom meshes; compute bounding sphere and AABB automatically on creation.
- **FR-006 (Batched Command Synchronization)**: Routine property mutations on JS `ObjectNode`, `Mesh`, `Camera`, and `Scene` MUST NOT perform immediate per-property WASM FFI calls. Instead, dirty state is serialized into an aligned binary command buffer and flushed once per `renderer.render(scene, camera)` invocation.
- **FR-007 (Dual Memory Reclamation)**: Every GPU-backed JS handle (`Geometry`, `Material`, `Texture`, `Mesh`, `WebGPURenderer`) MUST expose an idempotent `dispose()` method AND register with `FinalizationRegistry` as a safety-net fallback.
- **FR-008 (Native Window & Headless Golden Test Harness)**: Provide a native interactive window runner and a headless offscreen render-to-PNG runner capable of comparing rendered output against stored golden PNG baselines with configurable pixel-difference tolerance.
- **FR-009 (Frontend Packaging & Build Compatibility)**: Expose a zero-runtime-dependency TypeScript ESM package with full `.d.ts` typings compatible with `npm`, `pnpm`, `bun`, and `Vite`.

---

## 4. Non-Functional Requirements
- **NFR-001 (Depth Precision)**: Reverse-Z (`Depth32Float`) MUST render overlapping geometry at `near = 0.05` and `far = 50,000` without visible Z-fighting.
- **NFR-002 (WASM Size Tracking)**: Core `.wasm` build pipeline MUST enable size optimization (`lto`, `opt-level = "z"`, `wasm-opt -Oz`) from Week 1 and report gzip size on every build (v0.1 ceiling: `< 500 KB` gzipped).
- **NFR-003 (Dual-Target Consistency)**: Native Metal and Browser WebGPU outputs for the Week 1 test cube scene MUST match visually (orientation, colors, depth ordering, aspect ratio).
- **NFR-004 (Zero Main-Thread Header Friction)**: Browser Playground MUST run on a standard static HTTP server without requiring `COOP/COEP` headers.

---

## 5. Edge Cases & Error Semantics
- **Missing WebGPU**: On unsupported browsers/environments, `WebGPURenderer.create()` MUST fail cleanly with `GpuJsError(WEBGPU_UNAVAILABLE)` rather than throwing an uncaught `TypeError` on `navigator.gpu`.
- **Zero-Size Canvas**: If canvas width or height becomes `0` (e.g., hidden tab or collapsed container), `render()` MUST skip frame submission gracefully without panicking or triggering WebGPU validation errors.
- **Use-After-Dispose**: Calling methods on a disposed handle or submitting commands referencing a destroyed handle MUST be safely ignored or raise `GpuJsError(INVALID_HANDLE)` without crashing WASM memory or panicking Rust.
- **Cycle Prevention**: Attempting to parent a node to itself or one of its own descendants MUST be rejected with an error.
- **Duplicate Dispose**: Calling `dispose()` more than once on the same resource MUST be a safe no-op.

---

## 6. Out of Scope (Explicit Exclusions)
- Full PBR lighting, glTF loading, and HDR IBL (covered in `002-pbr-gltf-and-ibl`).
- GPU-Driven instancing and compute culling (covered in `003-gpu-driven-instancing`).
- Shadow maps, Bloom, and full post-processing (covered in `004-render-graph-shadows-post`).
- CPU/GPU object picking and OrbitControls (covered in `005-dual-picking-custom-wgsl`).
- WebGL2 fallback and automatic full-scene recreation after `DEVICE_LOST`.

---

## 7. Acceptance Criteria
- **AC-001**: Given a supported WebGPU browser and the Vite Playground, When a user opens the Week 1 Cube Demo, Then a depth-tested rotating cube renders smoothly at 60 FPS with crisp HiDPI scaling when resizing the window.
- **AC-002**: Given a parent-child hierarchy of 3 nested nodes where the root rotates and toggles `visible = false`, When rendered, Then all descendants transform accurately in world space and disappear/reappear together.
- **AC-003**: Given a `PerspectiveCamera` with `layers = 1` and two meshes with `layers = 1` and `layers = 2`, When rendered, Then only the layer-1 mesh is drawn.
- **AC-004**: Given the Native Headless Golden Image test suite, When `cargo test` runs on the baseline rotating cube scene, Then the rendered PNG matches the golden baseline within threshold and passes with exit code 0.
- **AC-005**: Given a browser environment where `navigator.gpu` is undefined, When `WebGPURenderer.create(canvas)` is awaited, Then it rejects with `GpuJsError` whose `code === 'WEBGPU_UNAVAILABLE'`.
- **AC-006**: Given `npm`, `pnpm`, or `bun`, When installing workspace dependencies and building `packages/gpujs` + `apps/playground`, Then all commands succeed with zero TypeScript or bundler errors.

---

## 8. Open Clarifications
*(None — all requirements clarified and locked.)*
