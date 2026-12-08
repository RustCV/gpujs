# Feature Spec: 008 Website Version & `wgpu` Copy Sync + Zero-to-One Bilingual 3D Fundamentals Curriculum

- **Status**: Implemented
- **Milestone**: v0.1.1+ Documentation & Website Polish
- **Related ADRs**: ADR-001 through ADR-011 (`docs/architecture-adr.md`), Constitution v1.2 (`specs/constitution.md`)

## 1. Overview & Goals

Two high-impact developer-experience improvements are needed right after the `v0.1.1` release:

1. **Website Homepage & Repo Copy Alignment (Zero Stale `wgpu 31` or Old Version Strings)**:
   - The website homepage (`apps/website/index.html` and `apps/website/src/site-state.ts`) still displays `v0.1 · Rust + wgpu 31 · 328.6 KB WASM Brotli`, `Rust Core (wgpu 31)`, and `v0.1 · Released`.
   - `wgpu` should be referenced cleanly as **`wgpu`** (without pinning a specific minor/major number like `31` in marketing headlines/cards/README badges), and all displayed versions and footprint numbers must match the current `@gpujs-org/core` release (`v0.1.1`, `328.3 KB` WASM Brotli / `418.7 KB` gzip) — guarded by automated TDD regression tests so future version bumps never drift out of sync.
2. **New Bilingual Documentation Chapter: Zero-to-One 3D Graphics & Engine Fundamentals (`3D Fundamentals` / `零基础 3D 必修`)**:
   - Many web/frontend (TypeScript/React/Vue) and backend (Rust) developers want to use or contribute to `gpujs` without prior 3D graphics training.
   - Add a dedicated, progressive 6-lesson bilingual curriculum (`apps/docs/fundamentals/01..06` in English and `apps/docs/zh/fundamentals/01..06` in Simplified Chinese) engineered specifically so a complete beginner can:
     1. Read and understand **every single existing `gpujs` documentation page** (Coordinates & Reverse-Z, PBR/IBL, 5-Pass Render Graph, 100k GPU-Driven Instancing, Dual-Track Picking, Custom WGSL, WebGL2 Compatibility, and Engineering Briefings).
     2. Understand **how the entire `gpujs` engine was built from scratch** and **why each major architectural decision was made** (Rust + `wgpu` + WASM, batched binary Command Buffer, zero-copy `WebAssembly.Memory`, Reverse-Z, SAH BVH + GPU ID-Buffer, Native Golden Image testing, and isolated lazy WebGL2 fallback).

## 2. User Scenarios & Observable Flows

- **Scenario 1 — Visitor Lands on `https://gpujs.org/`**:
  The hero pill reads `v0.1.1 · Rust + wgpu · 328.3 KB WASM Brotli` (in both English and Simplified Chinese), the architecture layer reads `Rust Core (wgpu)` / `Rust 核心引擎（wgpu）`, the roadmap badge reads `v0.1.1 · Released` / `v0.1.1 · 已发布`, and the WASM stat shows `328.3 KB` (`418.7 KB gzip`). No `wgpu 31` appears anywhere on the landing page or root READMEs.
- **Scenario 2 — Zero-Background Developer Opens Documentation**:
  On `https://gpujs.org/docs/` or `https://gpujs.org/docs/zh/`, the developer immediately sees a top-level **`3D Fundamentals`** / **`零基础 3D 必修`** navigation tab, a dedicated sidebar section with 6 ordered lessons (`01`–`06`), and a welcoming entry callout on the Docs homepage and Introduction page.
- **Scenario 3 — Beginner Studies Lessons 01 through 06**:
  Each lesson uses intuitive analogies, clear ASCII visual diagrams, explicit *"Why does `gpujs` do it this way?"* engineering rationale callouts, concrete `@gpujs-org/core` code snippets or repository source pointers, a bilingual terminology glossary, and direct links to the deeper concept/tutorial/briefing pages unlocked by that lesson.
- **Scenario 4 — Future Maintainer Bumps Package Version**:
  If a maintainer later bumps `packages/gpujs/package.json` (e.g., to `0.2.0`) without updating `apps/website/src/site-state.ts` or `apps/website/index.html`, `npm --workspace apps/website test` immediately fails with a clear message identifying the version drift.

## 3. Functional Requirements

- **FR-001 — Remove `wgpu 31` Pinning & Sync Latest Version (`v0.1.1`) Across Website & READMEs**:
  - Update `apps/website/index.html` and `apps/website/src/site-state.ts` (both `en` and `zh`):
    - Hero badge: `v0.1.1 · Rust + wgpu · 328.3 KB WASM Brotli`
    - Architecture stage 2 title: `Rust Core (wgpu)` / `Rust 核心引擎（wgpu）`
    - Feature 6 description (`f6Desc`): replace `wgpu 31` with `wgpu` and mention automatic mobile WebGL2 compatibility
    - Roadmap v0.1 badge: `v0.1.1 · Released` / `v0.1.1 · 已发布`
    - Stats strip & `og:description` & `archStage4Sub`: sync to `328.3 KB` Brotli (`418.7 KB gzip`)
  - Update `README.md`, `README.zh-CN.md`, and regenerate `packages/gpujs/README.md` via `scripts/sync-pkg-readme.mjs`:
    - Replace `wgpu 31` badge and architecture text with `wgpu`, and sync Brotli metric to `328.3 KB`.
  - Keep historical engineering briefing `docs/briefings/01-wgpu-and-reverse-z.md` / `apps/docs/zh/briefings/01-wgpu-and-reverse-z.md` intact as a historical milestone note (no rewriting historical archive).
- **FR-002 — Automated Website Version & `wgpu` Anti-Drift Tests**:
  - Expand `apps/website/tests/site-state.test.mjs` to assert:
    1. `SITE_MESSAGES.en.heroBadge`, `SITE_MESSAGES.zh.heroBadge`, `SITE_MESSAGES.en.roadV1Badge`, `SITE_MESSAGES.zh.roadV1Badge`, and `apps/website/index.html` all contain the exact `v${pkg.version}` read dynamically from `packages/gpujs/package.json`.
    2. Neither `apps/website/index.html` nor any string in `SITE_MESSAGES.en` / `SITE_MESSAGES.zh` contains `wgpu \d+` (e.g. `wgpu 31`).
- **FR-003 — Author 6-Lesson Bilingual `3D Fundamentals` / `零基础 3D 必修` Curriculum**:
  - Create 6 deeply detailed, beginner-friendly English pages under `apps/docs/fundamentals/` AND 6 semantically complete Simplified Chinese pages under `apps/docs/zh/fundamentals/`:
    1. `01-3d-math-and-transforms.md` — 3D Space & Transforms (Right-Handed Y-up, Vectors, Matrices, Quaternions vs Euler, Local/World/View/Projection MVP pipeline, flat scene topology)
    2. `02-gpu-pipeline-and-depth.md` — How a Pixel Is Born (Meshes, 48B Interleaved Vertices, Normals/UVs/Tangents, Rasterization, Z-Buffer, Z-Fighting, and Why `gpujs` Uses Reverse-Z `[1, 0]` `Depth32Float`)
    3. `03-lighting-pbr-and-hdr.md` — Lighting, Physical Materials & HDR Pipeline (sRGB vs Linear & Double-Gamma trap, Cook-Torrance GGX Metallic-Roughness PBR, `.hdr` & Split-Sum Compute IBL, Shadow Map + PCF + Texel Snapping, `Rgba16Float` HDR, 6-Level Karis Bloom, and ACES/AgX Tone Mapping)
    4. `04-webgpu-wgsl-and-gpu-driven.md` — Modern GPU & The GPU-Driven Revolution (Why WebGL stalls at 100k objects, WebGPU Device/Queue/Buffer/BindGroup/Pipeline model, Vertex/Fragment/Compute Shaders & WGSL alignment, 48B TRS + Compute Frustum Culling + `draw_indexed_indirect`)
    5. `05-raycasting-bvh-and-picking.md` — 3D Interaction & Dual-Track Picking (2D Screen-to-3D Ray unprojection, Ray-Triangle math, AABB & 8-Bin SAH BVH `< 0.5 ms` acceleration, and Why 100k Dynamic Instances Need O(1) GPU `Rgba32Uint` ID-Buffer Picking)
    6. `06-how-gpujs-was-built.md` — Inside the Creation of `gpujs` (Why Rust + `wgpu` + WASM, 4-Byte Binary Command Buffer 1 FFI/frame, Zero-Copy `WebAssembly.Memory` views, Native Headless Golden Image verification, Physical Isolation of the Lazy 28 KB WebGL2 Backend `ADR-011`, Complete 7-Milestone Development Evolution & Source Code Map)
- **FR-004 — Navigation, Sidebar, Cross-Linking & Integrity Tests**:
  - Wire `3D Fundamentals` (EN) and `零基础 3D 必修` (ZH) into both top navigation (`nav`) and `sidebar` in `apps/docs/.vitepress/config.mts`.
  - Add prominent beginner callout links on `apps/docs/index.md`, `apps/docs/zh/index.md`, `apps/docs/guide/introduction.md`, and `apps/docs/zh/guide/introduction.md`.
  - Expand `apps/docs/tests/docs-integrity.test.mjs` to enforce all 6 EN + 6 ZH fundamentals pages exist, exceed a rich minimum length (`>= 2500` chars each), are wired in both sidebars/navs, and pass zero-stale-link checks.

## 4. Non-Functional Requirements

- **NFR-001 — Beginner Clarity & Depth**: Every fundamentals lesson must combine intuitive real-world analogies, ASCII visual diagrams, *"Why `gpujs` does this"* architectural callouts, runnable code or source pointers, a glossary table, and next-reading links.
- **NFR-002 — Bilingual Parity**: All 6 English and 6 Simplified Chinese fundamentals pages must have matching section structure, diagrams, code examples, and internal navigation links.
- **NFR-003 — Zero Dead Links & Zero Runtime Errors**: `npm run build:site` must succeed with zero VitePress dead-link errors, and headless Chrome inspection must report zero console/page errors on the updated website homepage and new EN/ZH fundamentals pages.
- **NFR-004 — Zero Regression on Constitutional Budgets**: `npm run check:budgets` and `npm run test:all` must remain 100% green.

## 5. Edge Cases & Error Semantics

- **Cross-Locale Link Safety**: All internal links inside `apps/docs/fundamentals/*.md` must point to English paths (`/concepts/...`, `/tutorials/...`, `/fundamentals/...`), while all internal links inside `apps/docs/zh/fundamentals/*.md` must point to Chinese paths (`/zh/concepts/...`, `/zh/tutorials/...`, `/zh/fundamentals/...`, `/zh/briefings/...`) so VitePress never breaks locale context or emits dead-link errors.
- **Version Drift Guard**: `apps/website/tests/site-state.test.mjs` reads `packages/gpujs/package.json` dynamically so any future version bump automatically enforces homepage synchronization.
- **npm README Synchronization**: After editing root `README.md`, `scripts/sync-pkg-readme.mjs` must be re-run so `packages/gpujs/README.md` stays synchronized without broken relative links.

## 6. Out of Scope (Explicit Exclusions)

- No runtime code changes to `crates/` (Rust) or `packages/gpujs/src/` (TypeScript SDK).
- No new npm package version bump (`@gpujs-org/core` remains at `0.1.1`; this is a website & documentation update deployed directly to `https://gpujs.org/` via GitHub Pages).
- No modification to historical milestone archive files in `docs/briefings/`.

## 7. Acceptance Criteria

- **AC-001**: Given `apps/website/`, When `npm --workspace apps/website test` runs, Then version-parity and zero-`wgpu <num>` assertions pass for both EN & ZH `SITE_MESSAGES` and `index.html`.
- **AC-002**: Given `apps/docs/`, When `npm --workspace apps/docs test` runs, Then all 24 EN + 24 ZH developer docs pages (including all 6 EN + 6 ZH `fundamentals/01..06` lessons) + 6 briefings pass length, sidebar, nav, and link-integrity assertions.
- **AC-003**: Given `npm run build:site`, `npm run typecheck`, `npm run test:all`, and `npm run check:budgets`, When executed end-to-end, Then 100% of checks pass with zero dead links and zero warnings.
- **AC-004**: Given the built site in `apps/website/dist`, When inspected in headless Chrome on `/`, `/docs/fundamentals/01-3d-math-and-transforms.html`, `/docs/zh/fundamentals/01-3d-math-and-transforms.html`, and `/docs/zh/fundamentals/06-how-gpujs-was-built.html`, Then the hero pill shows `v0.1.1 · Rust + wgpu · 328.3 KB WASM Brotli` (zero `wgpu 31`) and all fundamentals pages render cleanly with zero console/page errors.

## 8. Open Clarifications

*(Empty — user confirmed the 6-lesson bilingual curriculum structure and website/README `wgpu` + `v0.1.1` synchronization plan.)*
