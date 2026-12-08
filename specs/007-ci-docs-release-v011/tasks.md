# Task Breakdown: 007 Stage 0 — Automated CI Gate, Bilingual Docs Sync & `@gpujs-org/core@0.1.1` Release

- **Plan**: [plan.md](./plan.md)
- **Workflow Mandate**: Every task MUST follow strict **TDD (Red -> Green -> Refactor)** and include detailed, clear code comments and thorough documentation.

## Phase 1: Automated Budget Verification & CI Infrastructure

- [x] **T001** [FR-001, FR-002, FR-007, NFR-001, NFR-002] Author TDD tests (`scripts/tests/verify-budgets.test.mjs`) first (Red), then implement thoroughly commented `scripts/verify-budgets.mjs` (WASM `< 500 KB` gzip, lazy WebGL2 chunk `< 60 KB` gzip, `0 KB` WebGPU eager-import isolation, zero runtime dependencies, workspace version lockstep) and wire `test:scripts`, `test:all`, and `check:budgets` in root `package.json` — *Verify*: `node --test scripts/tests/verify-budgets.test.mjs && npm run check:budgets`

- [x] **T002** [FR-003, FR-004, FR-007, NFR-004] Author TDD integrity tests (`scripts/tests/repo-hygiene.test.mjs`) first (Red), then implement thoroughly commented `.github/workflows/ci.yml` (pinned `wasm-pack v0.15.1`), `.github/workflows/release.yml`, `CONTRIBUTING.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/{bug_report.md,feature_request.md,config.yml}`, and `.github/pull_request_template.md` — *Verify*: `node --test scripts/tests/repo-hygiene.test.mjs`

## Phase 2: Comprehensive Bilingual Documentation & README Sync

- [x] **T003** [FR-005, NFR-003, NFR-005] Expand `apps/docs/tests/docs-integrity.test.mjs` first (Red) to enforce the new WebGL2 compatibility pages, sidebar links, `v0.1.1` API coverage, and zero broken `?demo=&lang=zh` links; then author detailed `apps/docs/concepts/webgl2-compatibility.md` (EN) and `apps/docs/zh/concepts/webgl2-compatibility.md` (ZH) and wire them into `apps/docs/.vitepress/config.mts` — *Verify*: `npm --workspace apps/docs test`

- [x] **T004** [FR-005, FR-006, NFR-003, NFR-005] Thoroughly update existing EN & ZH developer docs (`index`, `guide/{introduction,installation,quick-start}`, `tutorials/{custom-wgsl,controls-and-errors}`, `reference/{api,architecture}`), root `README.md`, `README.zh-CN.md`, website copy (if needed), and enhance `scripts/sync-pkg-readme.mjs` + `scripts/verify-npm-package.mjs` with rich comments and WebGL2 consumer smoke checks — *Verify*: `npm --workspace apps/docs test && npm run build:site`

## Phase 3: Code Comment Enrichment & Lockstep `v0.1.1` Release Preparation

- [x] **T005** [FR-007] Audit and enrich TSDoc and inline architectural comments across `packages/gpujs/src/backends/` (`types.ts`, `selector.ts`, `webgpu-backend.ts`, `webgl2/{index,command-decoder,webgl2-backend}.ts`) without altering behavior — *Verify*: `npm --workspace packages/gpujs run typecheck && npm --workspace packages/gpujs test`

- [x] **T006** [FR-008, AC-001..AC-006] Bump all workspace manifests to `0.1.1` in lockstep (`package.json`, `packages/gpujs/package.json`, `Cargo.toml`, `crates/gpujs-wasm/Cargo.toml`), write full `0.1.1` release notes in `packages/gpujs/CHANGELOG.md`, sync `packages/gpujs/README.md`, and run the entire convergence matrix (`cargo test --workspace --lib`, `npm run build:wasm`, `npm run build:sdk`, `npm run typecheck`, `npm run test:all`, `npm run build:site`, `npm run check:budgets`, `npm run publish:check`, plus headless Chrome verification of the new EN & ZH docs pages) — *Verify*: Full convergence matrix 100% green

- [ ] **T007** [FR-008, AC-007] Commit via Conventional Commits v1.0.0 and, upon explicit user confirmation, push `main`, tag & push `v0.1.1`, publish `@gpujs-org/core@0.1.1` to npm, and create GitHub Release `v0.1.1` — *Verify*: `npm view @gpujs-org/core version` returns `0.1.1` and GitHub Release `v0.1.1` is live
