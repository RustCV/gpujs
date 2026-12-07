# Feature Spec: 005 Dual-Track Picking, Custom WGSL Materials & OrbitControls

- **Status**: Ready for Approval
- **Milestone**: v0.1 / Week 5
- **Related ADRs**: ADR-005, ADR-006

---

## 1. Overview & Goals
Complete v0.1 developer interactivity and extensibility by delivering: (1) a dual-track picking system combining exact CPU BVH raycasting with O(1) GPU ID-Buffer pixel & marquee picking for 100,000+ instances, (2) a dual-mode `CustomShaderMaterial` supporting both Raw WGSL and PBR Hook extensions, and (3) a smooth, zero-dependency `OrbitControls` camera controller—powering Playground Demos 4 and 5.

---

## 2. User Scenarios & Observable Flows
1. **Exact Mesh Raycasting**: A developer projects a pointer ray via `camera.screenPointToRay(x, y)` and calls `scene.raycast(ray, { layers, maxDistance })`, synchronously receiving distance-sorted intersections with world hit point, surface normal, UV, triangle index, and `nodeId`.
2. **O(1) Massive Instance Picking & Marquee Select**: On a 100,000-cube scene, the user clicks a single cube (`await renderer.pick(x, y)`) or drags a selection box (`await renderer.pickRect(x, y, w, h)`), receiving exact `(nodeId, instanceId)` hits (and world position for single-point pick) in milliseconds regardless of object count.
3. **Custom WGSL Authoring (Two Modes)**:
   - *Raw WGSL Mode*: A shader artist writes a complete custom Vertex + Fragment WGSL holographic/energy-field shader with custom uniforms while automatically receiving engine camera/time uniforms (`Group 0`).
   - *PBR Hook Mode*: A developer writes 10 lines of WGSL to displace vertices with a sine wave and tint `baseColor`/`emissive`, automatically inheriting full PBR lighting, HDR IBL, PCF shadows, and Bloom.
4. **Interactive Camera Navigation**: Every Playground demo attaches `new OrbitControls(camera, canvas)` for damped orbit, pan, zoom, and touch gestures out of the box.

---

## 3. Functional Requirements
- **FR-001 (CPU BVH Raycaster)**:
  - Build a Bounding Volume Hierarchy (BVH) lazily per geometry on first raycast (cached for subsequent queries).
  - Provide `scene.raycast(ray, options?: { layers?: number, maxDistance?: number, includeHidden?: boolean })` performing broad-phase AABB/BVH traversal in world space followed by Möller–Trumbore ray-triangle intersection in local space.
  - Return hits sorted ascending by `distance`: `{ nodeId, distance, point, normal, uv, triangleIndex }[]`.
- **FR-002 (GPU ID-Buffer Pixel & Box Picking)**:
  - On demand (not every frame unless requested), render visible pickable standard meshes and culled `InstancedPool` instances into an offscreen `Rg32Uint` (storing `[object_id, instance_id]`) + `Depth32Float` Reverse-Z picking target.
  - Provide `await renderer.pick(x, y)` returning `null` (background) or `{ nodeId, instanceId, worldPosition }` (reconstructing `worldPosition` from the picking depth value and camera inverse View-Projection matrix).
  - Provide `await renderer.pickRect(x, y, width, height)` reading back the selected pixel rectangle, deduplicating hit pairs in Rust, and returning unique `{ nodeId, instanceId }[]` hits.
- **FR-003 (Dual-Mode Custom WGSL Material)**:
  - **Mode 1 (`Raw WGSL`)**: `new CustomShaderMaterial({ mode: 'raw', vertexWgsl, fragmentWgsl, uniforms?, textures?, cullMode?, alphaMode? })`. Engine injects standard `Group 0` (Camera VP, cameraPos, time, resolution) and binds user uniforms/textures cleanly.
  - **Mode 2 (`PBR Hook`)**: `new CustomShaderMaterial({ mode: 'pbr-hook', vertexHookWgsl?, fragmentHookWgsl?, uniforms?, textures?, ...basePbrOptions })`. Preprocessor splices user hook functions (`hook_vertex`, `hook_fragment`) into the standard PBR WGSL template so modified vertices/albedo/roughness/emissive automatically participate in IBL, multi-lights, shadows, and Bloom.
  - Support dynamic `material.setUniform(name, value)` updates batched through the Command Buffer.
- **FR-004 (Shader Validation & Diagnostics)**: When user-supplied WGSL contains syntax or type errors, `gpujs` MUST surface structured compilation diagnostics (error message + line number) via `GpuJsError(SHADER_COMPILATION_ERROR)` without crashing the renderer or corrupting existing valid pipelines.
- **FR-005 (Built-in OrbitControls)**: Provide `OrbitControls(camera, domElement, options?)` supporting:
  - Left-drag orbit, right-drag / shift-drag pan, wheel zoom, pinch-to-zoom & two-finger pan on touchscreens.
  - Smooth exponential damping (`enableDamping`, `dampingFactor`), polar angle clamps, min/max distance clamps, target focus (`setTarget(x, y, z)`), and clean `dispose()` removing all DOM listeners.
- **FR-006 (Playground Demos 4 & 5)**:
  - **Demo 4**: 100,000 dynamic cubes with hover/click GPU `pick()` highlight + shift-drag `pickRect()` marquee selection highlighting all selected instances + toggleable CPU BVH raycast normal indicator on a hero glTF mesh.
  - **Demo 5**: Split showcase featuring a Raw WGSL holographic shader next to a PBR-Hook animated vertex-wave metallic surface receiving real HDR IBL and soft shadows.

---

## 4. Non-Functional Requirements
- **NFR-001 (GPU Picking Latency)**: Single-pixel `renderer.pick(x, y)` on a 100,000-instance scene MUST resolve within `<= 2` frames (`< 33 ms`) without noticeable stutter in the main animation loop.
- **NFR-002 (CPU BVH Query Speed)**: Raycasting against a 50,000-triangle mesh MUST execute in `< 0.5 ms` after BVH construction.
- **NFR-003 (Non-Destructive Shader Errors)**: Submitting broken user WGSL MUST NOT invalidate previously working materials in the scene.

---

## 5. Edge Cases & Error Semantics
- **Out-of-Bounds Pick Coordinates**: Calling `pick(x, y)` outside `[0, width) x [0, height)` MUST return `null` cleanly; `pickRect` MUST clamp to viewport bounds (returning `[]` if clamped area is empty).
- **Oversized `pickRect` Alignment**: Staging buffer copies MUST honor WebGPU's 256-byte `bytes_per_row` alignment requirement internally, transparently slicing padding bytes before deduplicating IDs.
- **Concurrent Pick Requests**: Calling `pick()` again while a prior async GPU readback is still in flight MUST either queue cleanly or resolve deterministically without `Buffer is already mapped` panics.
- **PBR Hook Shadow Consistency**: In PBR Hook mode, if `vertexHookWgsl` displaces vertices, shadow-casting passes MUST apply the same vertex hook (or document explicit opt-in) so shadows match displaced silhouettes.

---

## 6. Out of Scope (Explicit Exclusions)
- Visual node-graph shader editor / TSL-style TS AST shader compiler (deferred to v0.2).
- Transform gizmos (translate/rotate/scale 3D handles) — belongs in higher-level editor plugins.
- Automatic physics collision detection.

---

## 7. Acceptance Criteria
- **AC-001**: Given Playground Demo 4 with 100,000 dynamic cubes, When the user clicks any cube, Then `renderer.pick()` returns its exact `(nodeId, instanceId)` and highlights that specific cube; dragging a selection marquee highlights all enclosed cubes via `pickRect()`.
- **AC-002**: Given a 15,000+ triangle glTF mesh (`DamagedHelmet.glb`), When `scene.raycast()` fires from pointer coordinates, Then it synchronously returns the exact hit point and surface normal verified visually by placing a normal marker at the hit location.
- **AC-003**: Given Playground Demo 5, When rendering both a Raw WGSL shader and a PBR-Hook vertex-wave shader with animated `time` and custom uniforms, Then the PBR-Hook mesh visibly reflects HDR environment light and casts/receives soft shadows.
- **AC-004**: Given intentionally broken WGSL syntax passed to `CustomShaderMaterial`, When created, Then it surfaces a readable `GpuJsError(SHADER_COMPILATION_ERROR)` while all other objects in the scene continue rendering at 60 FPS.
- **AC-005**: Given unit tests for CPU BVH ray-triangle intersection and Native Headless Golden Image tests for Custom WGSL (Raw + PBR Hook), Then all tests pass with exit code 0.

---

## 8. Open Clarifications
*(None — all requirements clarified and locked.)*
