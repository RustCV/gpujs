# Feature Spec: 003 GPU-Driven Instancing, Compute Culling & Benchmark Suite

- **Status**: Ready for Approval
- **Milestone**: v0.1 / Week 3
- **Related ADRs**: ADR-002, ADR-004, ADR-007

---

## 1. Overview & Goals
Deliver the primary architectural differentiator of `gpujs`: a zero-copy `InstancedPool` backed by WASM linear memory, GPU Compute Shader transform assembly and frustum culling, `draw_indexed_indirect` batch submission, real-time GPU culling telemetry with Freeze-Frustum visual debugging, and a strictly fair, open-source side-by-side Three.js Benchmark Showcase (100,000 dynamic PBR instances at 60 FPS).

---

## 2. User Scenarios & Observable Flows
1. **100k Dynamic Instances**: A developer creates an `InstancedPool` with `capacity: 100_000`, writes per-instance TRS transforms and colors directly into the zero-copy WASM `Float32Array` view, marks the dirty range, and renders all visible instances in a single indirect draw call at 60 FPS.
2. **Partial Dirty Updates**: In a 100,000-object digital twin where only 200 objects move on a given frame, the developer updates only indices `[5000..5200]` and calls `pool.markDirtyRange(5000, 200)`, uploading only the modified slice to GPU memory.
3. **Interactive Culling Verification**: A developer toggles `gpuCulling = true / false` and activates `freezeCullingCamera = true` in the Playground, then orbits the viewing camera outside the frozen frustum to visually verify that off-frustum instances are genuinely culled on the GPU while telemetry displays `totalInstances`, `visibleInstances`, `culledRatio`, `drawCalls`, and `frameTimeMs`.
4. **Fair Three.js Comparison**: A visitor opens Playground Demo 3, selects 10k / 50k / 100k dynamic cubes, and compares `gpujs` live against Three.js (`WebGLRenderer` and `WebGPURenderer` using Three.js's optimal `InstancedMesh` API) under identical geometry, lighting, motion, and viewport conditions.

---

## 3. Functional Requirements
- **FR-001 (Mega-Buffer Geometry Pool)**: Store vertex and index buffers for instanced and standard meshes in unified GPU Mega-Buffers with tracked `vertexOffset`, `indexOffset`, and `indexCount` compatible with `DrawIndexedIndirectArgs`.
- **FR-002 (InstancedPool Zero-Copy Interface)**: Provide `scene.createInstancedPool({ geometry, material, capacity, transformMode?: 'trs' | 'mat4', gpuCulling?: boolean })`:
  - Expose safe JS accessors (`writeTransforms`, `writeColors`, `writeUserData`, `setInstanceVisible`) backed directly by WASM linear memory `Float32Array` / `Uint32Array` views.
  - Automatically re-acquire typed array views if WASM linear memory grows (`buffer.byteLength === 0` detached protection).
- **FR-003 (Per-Instance Data Payload)**: Every instance supports:
  - Transform in either compact **TRS mode** (`position: vec3`, `rotation: quat`, `scale: vec3` — assembled into `mat4` on the GPU via Compute Shader to minimize JS/WASM/PCIe bandwidth) or direct **Mat4 mode** (`mat4x4<f32>`).
  - Per-instance RGBA color multiplier (`vec4<f32>`).
  - Per-instance custom `userData` (`vec4<f32>`, readable in PBR/custom WGSL shaders).
  - Independent visibility flag bit (`visible: bool`).
- **FR-004 (Capacity & Partial Dirty Uploads)**:
  - Support initial `capacity` and explicit `pool.reserve(newCapacity)` resizing while preserving existing instance data.
  - Support `pool.setCount(activeCount)` (`0 <= activeCount <= capacity`).
  - Support `pool.markDirtyRange(startIndex, count)` so only dirty byte ranges are uploaded via `queue.write_buffer` (coalescing overlapping ranges automatically).
- **FR-005 (GPU Compute Frustum Culling & Indirect Draw)**:
  - Extract 6 normalized frustum planes from the active camera's View-Projection matrix (or the frozen debug camera when Freeze-Frustum mode is active).
  - Dispatch a Compute Shader over `[0..activeCount)` that:
    1. Checks instance visibility bit.
    2. In TRS mode, builds world `mat4` and transforms the geometry's local bounding sphere into world space (using max axis scale).
    3. Tests the world bounding sphere against all 6 frustum planes.
    4. Atomically increments `DrawIndexedIndirectArgs.instance_count` and writes the surviving `instance_id` into a compact `VisibleInstanceIndices` storage buffer.
  - Render surviving instances with a single `draw_indexed_indirect` call (bypassing culling when `gpuCulling === false`).
- **FR-006 (Runtime Telemetry & Freeze-Frustum Debugging)**:
  - Expose `renderer.getFrameStats()` returning `totalInstances`, `visibleInstances` (read back asynchronously without stalling the render pipeline), `culledRatio`, `drawCalls`, `cpuFrameTimeMs`, and `fps`.
  - Provide `renderer.setFreezeCullingFrustum(enabled: boolean)` (optionally drawing a wireframe frustum overlay showing the frozen culling volume).
- **FR-007 (Fair Three.js Benchmark Demo)**:
  - Build Playground Demo 3 comparing `gpujs` vs Three.js (`InstancedMesh`, switchable between Three.js `WebGLRenderer` and `WebGPURenderer`) with identical cube count presets (`10k / 50k / 100k`), identical PBR material & lights, identical per-frame motion equation, and live FPS + 1% low + frame-time graph.

---

## 4. Non-Functional Requirements
- **NFR-001 (Headline Performance)**: 100,000 dynamic PBR instances in TRS mode with GPU Frustum Culling enabled MUST sustain `>= 60 FPS` on Apple Silicon hardware in Chrome WebGPU and Native Metal.
- **NFR-002 (Non-Blocking Stats Readback)**: Reading back GPU visible instance counts MUST use double-buffered staging buffers and `map_async` without stalling the frame submission loop.
- **NFR-003 (Zero Detached-Buffer Crashes)**: Triggering WASM memory growth between frames MUST NOT cause `TypeError: Cannot perform operation on a detached ArrayBuffer` in user callbacks.

---

## 5. Edge Cases & Error Semantics
- **Active Count = 0**: When `activeCount === 0`, skip Compute Culling dispatch and Indirect Draw cleanly without zero-workgroup WebGPU validation errors.
- **All Instances Culled**: When camera looks completely away (`visibleInstances === 0`), `draw_indexed_indirect` executes with `instance_count = 0` cleanly without artifacts.
- **Out-of-Bounds Dirty Range**: `markDirtyRange(start, count)` exceeding `capacity` MUST clamp or reject with `GpuJsError(OUT_OF_BOUNDS)` rather than causing out-of-bounds memory writes.
- **Non-Uniform Scale Bounding Sphere**: World bounding sphere radius MUST scale by `max(|scale.x|, |scale.y|, |scale.z|)` so stretched instances are never falsely culled at screen edges.
- **Negative Scale (Mirrored Instances)**: Instances with negative scale determinant MUST compute correct world normals without corrupting lighting.

---

## 6. Out of Scope (Explicit Exclusions)
- Hi-Z GPU Occlusion Culling (deferred to v0.2/v0.3).
- GPU Meshlet / Cluster LOD culling (deferred to v0.3).
- Multi-material heterogeneous batching inside a single `InstancedPool` (each pool binds one geometry + one material; multiple pools combine naturally in a scene).

---

## 7. Acceptance Criteria
- **AC-001**: Given Playground Demo 2 with 100,000 rotating PBR cubes, When viewed at default camera zoom with `gpuCulling = true`, Then frame rate sustains `>= 60 FPS` and `drawCalls` for all 100,000 cubes equals `1`.
- **AC-002**: Given `freezeCullingFrustum = true`, When the user pans/orbits the camera away from the frozen frustum, Then cubes outside the frozen frustum are visibly absent while cubes inside remain intact, and `visibleInstances` matches the culled subset.
- **AC-003**: Given `pool.reserve(200_000)` called after writing 50,000 instances, When rendered, Then all 50,000 existing instances remain visually unchanged and indices `50_000..199_999` become writable without detached-buffer errors.
- **AC-004**: Given Playground Demo 3, When switching between `gpujs`, `Three.js (WebGL InstancedMesh)`, and `Three.js (WebGPU InstancedMesh)` at 100,000 dynamic cubes, Then all three render the same scene and display live comparable FPS/ms metrics.
- **AC-005**: Given the Native Headless Golden Image test suite, When rendering a 10,000-instance culled field with `gpuCulling = true` vs `gpuCulling = false`, Then both produce pixel-identical images within the camera frustum.

---

## 8. Open Clarifications
*(None — all requirements clarified and locked.)*
