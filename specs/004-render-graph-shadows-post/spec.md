# Feature Spec: 004 Render Graph, PCF Soft Shadows & HDR Post-Processing

- **Status**: Ready for Approval
- **Milestone**: v0.1 / Week 4
- **Related ADRs**: ADR-003, ADR-004

---

## 1. Overview & Goals
Formalize the frame execution pipeline into a modular internal Render Graph orchestrating Compute Culling, Reverse-Z Directional PCF Soft Shadows, HDR MSAA 4x PBR Main Pass, physical Mipmap Bloom, and selectable HDR Tone Mapping (`ACES` / `AgX` / `None`) with exposure control—delivering flagship visual fidelity while establishing clean extension seams for v0.2 custom passes.

---

## 2. User Scenarios & Observable Flows
1. **Soft Shadows**: A developer sets `sun.castShadow = true`, `mesh.castShadow = true`, and `ground.receiveShadow = true`; crisp, artifact-free soft shadows appear across both standard meshes and `InstancedPool` objects.
2. **HDR Bloom & Tone Mapping**: Bright emissive visors (`emissiveFactor > 1.0`) and metallic specular highlights naturally bloom in HDR space before being mapped cleanly into display sRGB via ACES or AgX tone mapping without blown-out hue shifts.
3. **Runtime Quality Controls**: A developer toggles `msaa: 4 | 1`, `bloom.enabled`, `bloom.threshold / knee / intensity`, `toneMapping`, and `exposure` dynamically at runtime without reloading the scene or leaking intermediate textures.

---

## 3. Functional Requirements
- **FR-001 (Declarative Internal Render Graph)**: Structure per-frame execution as an explicit graph of passes with declared resource inputs/outputs and automatic transient texture lifecycle management (recreated cleanly on canvas resize or MSAA toggle):
  1. `ComputeCullingPass`
  2. `ShadowMapPass` (conditional on shadow-casting directional light)
  3. `MainHdrPass` (`Rgba16Float` + `Depth32Float`, MSAA 4x resolve or 1x direct)
  4. `BloomPass` (conditional on `bloom.enabled`: bright-pass / Karis-averaged downsample chain + tent-filter upsample chain)
  5. `ToneMapCompositePass` (HDR + Bloom -> Exposure -> Tone Mapping -> sRGB Swapchain)
  6. *(On-demand)* `GpuPickingPass` (integrated cleanly in `005`)
- **FR-002 (Directional PCF Soft Shadows with Reverse-Z)**:
  - Support shadow-casting on primary `DirectionalLight` with configurable:
    - `shadowMapSize`: `512 | 1024 | 2048 | 4096` (default `2048`)
    - Orthographic shadow frustum bounds (`left, right, top, bottom, near, far`)
    - `depthBias` and `normalBias` (tuned for Reverse-Z to eliminate shadow acne and Peter-Panning)
  - Sample shadows with rotated Poisson / 3x3 or 5x5 hardware comparison PCF (`textureSampleCompare`) for smooth penumbra edges.
  - Honor per-mesh and per-`InstancedPool` `castShadow` and `receiveShadow` flags.
- **FR-003 (HDR Rendering & MSAA Toggle)**:
  - Render main lighting into an `Rgba16Float` HDR color target supporting values `> 1.0`.
  - Support `msaa: 4` (default) and `msaa: 1` (off), dynamically recreating MSAA attachments when toggled.
- **FR-004 (Physical Mipmap Bloom)**:
  - Implement multi-level mipmap downsample (with soft threshold + Karis average on first downsample to prevent firefly flickering) and progressive upsample additive bloom.
  - Expose runtime parameters: `enabled: boolean`, `threshold: number`, `knee: number`, `intensity: number`, `radius: number`.
- **FR-005 (Tone Mapping & Exposure)**:
  - Support selectable `toneMapping`: `'aces'` (default, ACES Filmic), `'agx'` (modern highlight desaturation), `'none'` (linear clamp).
  - Support `exposure: number` (default `1.0`, applied in linear HDR space prior to tone mapping).
  - Output accurate linear-to-sRGB encoding matching the swapchain texture format (never double-gamma encode).

---

## 4. Non-Functional Requirements
- **NFR-001 (Post-Process Budget)**: Bloom (5-6 mip levels) + ACES Tone Mapping at `1920x1080` MUST add `< 1.5 ms` GPU time on Apple Silicon hardware.
- **NFR-002 (Resize Stability)**: Rapidly dragging the browser window resize handle with MSAA 4x + Bloom enabled MUST NOT leak transient GPU textures or produce WebGPU validation errors.
- **NFR-003 (Zero Firefly Flickering)**: High-intensity specular highlights under slow camera movement MUST NOT flicker harshly when Bloom is enabled (mitigated via Karis average).

---

## 5. Edge Cases & Error Semantics
- **No Shadow-Casting Lights**: When no directional light has `castShadow = true`, `ShadowMapPass` MUST be skipped and PBR shaders MUST sample a neutral dummy shadow map (no shadow darkening).
- **Small Canvas (< 64px)**: Mipmap Bloom chain MUST clamp mip count dynamically so no downsample pass attempts to create a `0x0` texture.
- **Transparent Canvas Background + Bloom**: When `scene.background = 'transparent'`, Bloom and ToneMap composite MUST preserve canvas alpha cleanly without black opaque halos.

---

## 6. Out of Scope (Explicit Exclusions)
- Cascaded Shadow Maps (CSM) for kilometer-scale outdoor scenes (deferred to v0.2/v0.3).
- PointLight cubemap shadows and SpotLight shadows (deferred to v0.2).
- User-defined frontend TypeScript custom post-processing passes (deferred to v0.2; internal Render Graph API prepares the seam).
- SSAO, SSR, Motion Blur, Depth of Field, and TAA.

---

## 7. Acceptance Criteria
- **AC-001**: Given a scene with a `DirectionalLight` (`castShadow: true`), a ground plane (`receiveShadow: true`), and a floating glTF model + 1,000 instanced cubes (`castShadow: true`), When rendered, Then soft PCF shadows appear cleanly without shadow acne or detached shadows.
- **AC-002**: Given `DamagedHelmet.glb` with its emissive visor and HDR specular highlights, When toggling `bloom.enabled` and switching `toneMapping` between `'aces'`, `'agx'`, and `'none'`, Then visual changes apply immediately on the next frame with zero console/validation warnings.
- **AC-003**: Given a canvas resized continuously between `320x240` and `2560x1440` while toggling `msaa: 4 <-> 1`, When observed in GPU memory profiler / WebGPU validation, Then zero validation errors occur and memory remains bounded.
- **AC-004**: Given the Native Headless Golden Image test suite, When rendering the Shadow + Bloom + ACES test scene, Then the output PNG matches the golden baseline within threshold.

---

## 8. Open Clarifications
*(None — all requirements clarified and locked.)*
