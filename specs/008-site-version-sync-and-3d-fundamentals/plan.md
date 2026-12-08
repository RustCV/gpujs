# Technical Plan: 008 Website Version & `wgpu` Copy Sync + Zero-to-One Bilingual 3D Fundamentals Curriculum

- **Spec**: [spec.md](./spec.md)
- **Status**: Approved

## 1. Constitution Compliance Check

| Constitutional Rule (`specs/constitution.md` v1.2) | Compliance Verification |
| :--- | :--- |
| **Spec Before Code** | `spec.md`, `plan.md`, and `tasks.md` are presented for explicit user approval before modifying any website, README, or documentation files. |
| **Strict Test-Driven Development (TDD)** | Every task writes failing tests first (Red) in `apps/website/tests/site-state.test.mjs` and `apps/docs/tests/docs-integrity.test.mjs`, verifies expected failure, then implements changes until 100% green. |
| **Zero Regression on Budgets & Core** | Zero changes to Rust crates or TypeScript SDK runtime code; `npm run check:budgets` and `npm run test:all` verified green. |

## 2. Module & File Changes

### A. Website Version & `wgpu` Copy Sync + Anti-Drift Tests
- **`apps/website/tests/site-state.test.mjs`** *(Modify — TDD Red-first)*:
  - Add a well-commented test reading `packages/gpujs/package.json` (`version`) and `apps/website/index.html`, asserting:
    1. `heroBadge` (EN & ZH), `roadV1Badge` (EN & ZH), and `index.html` all reflect `v${pkg.version}`.
    2. Neither `index.html` nor any string in `SITE_MESSAGES.en` / `SITE_MESSAGES.zh` contains `/\bwgpu\s+\d+\b/i`.
- **`apps/website/index.html`** *(Modify)*:
  - Update `og:description`, hero pill (`v0.1.1 · Rust + wgpu · 328.3 KB WASM Brotli`), stats card (`328.3 KB`, `WASM Binary (Brotli · 418.7 KB gzip)`), architecture stage 2 (`Rust Core (wgpu)`), and roadmap badge (`v0.1.1 · Released`).
- **`apps/website/src/site-state.ts`** *(Modify)*:
  - Update EN & ZH `heroBadge`, `statWasmLabel`, `f6Desc`, `archStage2`, `archStage4Sub`, and `roadV1Badge` with clear comments noting version alignment with `packages/gpujs/package.json`.
- **`README.md` & `README.zh-CN.md`** *(Modify)* + **`packages/gpujs/README.md`** *(Resync)*:
  - Replace `wgpu 31` badge and architecture references with `wgpu`, sync `328.3 KB` Brotli metric, add direct links to the new `3D Fundamentals` / `零基础 3D 必修` chapter, and run `node scripts/sync-pkg-readme.mjs`.

### B. Bilingual 6-Lesson `3D Fundamentals` / `零基础 3D 必修` Chapter
- **`apps/docs/tests/docs-integrity.test.mjs`** *(Modify — TDD Red-first)*:
  - Add all 6 `fundamentals/01..06` paths to `REQUIRED_PAGES`.
  - Add a dedicated test verifying:
    - Both English and Chinese VitePress `nav` and `sidebar` wire `/fundamentals/01-3d-math-and-transforms`..`06-how-gpujs-was-built` and `/zh/fundamentals/01-3d-math-and-transforms`..`06-how-gpujs-was-built`.
    - Each of the 12 fundamentals pages is richly detailed (`>= 2500` characters), contains visual diagrams (` ```text `), explains `gpujs` architectural rationale, and uses clean locale-appropriate links.
- **New English Lessons (`apps/docs/fundamentals/`)**:
  1. `01-3d-math-and-transforms.md`
  2. `02-gpu-pipeline-and-depth.md`
  3. `03-lighting-pbr-and-hdr.md`
  4. `04-webgpu-wgsl-and-gpu-driven.md`
  5. `05-raycasting-bvh-and-picking.md`
  6. `06-how-gpujs-was-built.md`
- **New Simplified Chinese Lessons (`apps/docs/zh/fundamentals/`)**:
  1. `01-3d-math-and-transforms.md`
  2. `02-gpu-pipeline-and-depth.md`
  3. `03-lighting-pbr-and-hdr.md`
  4. `04-webgpu-wgsl-and-gpu-driven.md`
  5. `05-raycasting-bvh-and-picking.md`
  6. `06-how-gpujs-was-built.md`
- **Navigation & Entry Callouts**:
  - `apps/docs/.vitepress/config.mts`: add `3D Fundamentals` / `零基础 3D 必修` top-nav item and 6-item sidebar group right after Getting Started / 快速开始.
  - `apps/docs/index.md`, `apps/docs/zh/index.md`, `apps/docs/guide/introduction.md`, `apps/docs/zh/guide/introduction.md`: add beginner callout linking straight into Lesson 01 (`01-3d-math-and-transforms`).

## 3. Pedagogical Lesson Contract (Every Fundamentals Page)

Each of the 12 pages follows a consistent, high-clarity structure:
1. **Intuition & Real-World Analogy**: Plain-language mental model (zero math prerequisites assumed).
2. **Core Concepts + Visual ASCII Diagram**: Concrete diagrams illustrating transforms, pipeline stages, depth precision curves, PBR energy flow, compute culling compaction, BVH trees, and dual-backend isolation.
3. **Why `gpujs` Does It This Way (Engineering Trade-offs)**: Direct comparison between legacy WebGL/OOP patterns and `gpujs`'s design decisions (`ADR-001`–`ADR-011`).
4. **Code & Repository Mapping**: Minimal `@gpujs-org/core` TypeScript example + exact source pointers (`crates/gpujs-core/...`, `packages/gpujs/src/...`) so readers can inspect the real implementation immediately.
5. **Key Terms Glossary & Unlocked Next Readings**: Bilingual term lookup table + clickable links to the next lesson and the deeper docs/tutorials/briefings it unlocks.

## 4. Verification & Test Strategy

| Check | Command | Purpose |
| :--- | :--- | :--- |
| Website anti-drift tests | `npm --workspace apps/website test` | Enforces exact `v0.1.1` lockstep with `packages/gpujs/package.json` and zero `wgpu <num>` strings. |
| Docs integrity tests | `npm --workspace apps/docs test` | Verifies all 24 EN + 24 ZH pages + 6 briefings, sidebar/nav wiring, minimum depth, and zero broken links. |
| Full workspace tests & typecheck | `npm run typecheck && npm run test:all` | Ensures 100% green across all workspaces. |
| Unified site build & budgets | `npm run build:site && npm run check:budgets` | VitePress dead-link check + Website + Playground build + budget verification. |
| Headless Chrome live check | Scratch CDP script against `apps/website/dist` | Verifies homepage hero pill (`v0.1.1 · Rust + wgpu · 328.3 KB WASM Brotli`) and new EN/ZH fundamentals pages render with 0 console/page errors. |
