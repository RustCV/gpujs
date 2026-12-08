# Feature Spec: 007 Stage 0 — Automated CI Gate, Bilingual Docs Sync & `@gpujs-org/core@0.1.1` Release

- **Status**: Implemented (Awaiting Final Release Push/Publish Confirmation)
- **Milestone**: v0.1.1 (Stage 0 Foundation)
- **Related ADRs**: ADR-011 (`docs/architecture-adr.md`), Constitution v1.2 (`specs/constitution.md`)

## 1. Overview & Goals

Following the delivery of the isolated lazy-loaded WebGL2 compatibility backend (Spec 006) and the responsive mobile Playground HUD, `@gpujs-org/core@0.1.0` on npm and the public documentation site (`https://gpujs.org/docs/`) do not yet reflect the new dual-backend architecture, mobile compatibility guarantees, or CI quality guardrails.

This feature establishes the Stage 0 engineering & documentation baseline before moving into v0.2 rendering features:
1. **Automated CI Quality Gate**: Every push to `main` and every pull request automatically verifies Rust tests, all JavaScript/TypeScript workspace tests, strict TypeScript typechecking, WASM/SDK/site builds, bundle size budgets (WASM `< 500 KB` gzip, lazy WebGL2 chunk `< 60 KB` gzip, `0 KB` WebGPU overhead), and real npm tarball consumer verification (`publish:check`).
2. **Open-Source Community & Release Hygiene**: Provide contributor guidelines (`CONTRIBUTING.md`), security disclosure policy (`SECURITY.md`), standardized GitHub Issue/PR templates, and a tag-triggered release workflow (`.github/workflows/release.yml`) ready for future automated npm releases.
3. **Comprehensive Bilingual Documentation Sync (English & Simplified Chinese)**: Thoroughly update the VitePress documentation site (`apps/docs/`), root READMEs (`README.md`, `README.zh-CN.md`), npm package README (`packages/gpujs/README.md`), and `packages/gpujs/CHANGELOG.md` so developers have complete, accurate, runnable guidance on WebGPU + isolated WebGL2 compatibility, mobile deployment, custom GLSL/WGSL overrides, backend diagnostics, and the `v0.1.1` release.
4. **Lockstep `v0.1.1` Release**: Bump all workspace manifests in lockstep to `0.1.1`, run full end-to-end verification, and prepare/publish `@gpujs-org/core@0.1.1` + GitHub Release `v0.1.1` upon explicit final confirmation.

## 2. User Scenarios & Observable Flows

- **Scenario 1 — Contributor Opens a Pull Request**:
  A contributor submits a PR modifying Rust core, TypeScript SDK, Playground, Website, or Docs. GitHub Actions automatically runs `.github/workflows/ci.yml` covering Rust unit tests, WASM build, SDK build, all JS workspace test suites, strict typecheck, unified site build, bundle budget checks, and isolated consumer `npm pack` + Vite 6 smoke verification. Any regression in tests, types, dead links, or bundle budgets blocks merge with a clear failure report.
- **Scenario 2 — Developer Evaluates Mobile & Non-WebGPU Compatibility in Docs**:
  A developer visits `https://gpujs.org/docs/` (English) or `https://gpujs.org/docs/zh/` (Simplified Chinese) and opens the new **WebGL2 Compatibility & Mobile Guide** (`concepts/webgl2-compatibility`), **Quick Start**, **API Reference**, **Custom Shaders**, or **Architecture** page. They find exact copy-pasteable TypeScript examples for `fallback: 'webgl2' | 'none'`, `backend: 'auto' | 'webgpu' | 'webgl2'`, `renderer.backend`, `CustomShaderMaterial` optional `vertexGlsl` / `fragmentGlsl`, pre-WASM probe behavior, a full WebGPU vs WebGL2 feature parity/downgrade matrix, mobile browser compatibility notes, and `?backend=webgl2` debugging instructions.
- **Scenario 3 — Maintainer Verifies Size Budgets Locally**:
  A maintainer runs `npm run check:budgets` (or `npm run test:all`) locally after modifying Rust or TypeScript code. The budget verifier prints raw, gzip-9, and Brotli-11 sizes for `gpujs_wasm_bg.wasm`, the main SDK ESM entry, and the lazy-loaded WebGL2 chunk, verifying all constitutional ceilings and zero-overhead isolation (`index.js` does not eagerly import WebGL2 internals).
- **Scenario 4 — Developer Installs `@gpujs-org/core@0.1.1` from npm**:
  A developer runs `npm install @gpujs-org/core` and receives `v0.1.1` containing the isolated WebGL2 compatibility backend, complete TypeScript definitions (`RendererBackendKind`, `RendererBackendPreference`, `RendererFallbackMode`, `vertexGlsl`, `fragmentGlsl`), updated npm README, and `CHANGELOG.md`.

## 3. Functional Requirements

- **FR-001 — Automated Bundle & Isolation Budget Verifier (`scripts/verify-budgets.mjs`)**:
  - Must provide a standalone, exportable verification module and CLI script wired to root `package.json` as `npm run check:budgets`.
  - Must verify and report:
    1. `packages/gpujs/wasm/gpujs_wasm_bg.wasm` exists, is non-empty, and its `gzip -9` size is strictly `< 500 KB` (also reports raw and `brotli -11` sizes).
    2. Exactly one lazy WebGL2 chunk (`packages/gpujs/dist/index-*.js` or matching dynamic chunk referenced by `dist/index.js`) exists, is non-empty, and its `gzip -9` size is strictly `< 60 KB`.
    3. `packages/gpujs/dist/index.js` loads the WebGL2 backend via dynamic `import(...)` rather than eagerly bundling WebGL2 shader/GLSL runtime internals into the initial WebGPU entry bundle (`0 KB` WebGL2 runtime cost on WebGPU browsers).
    4. `packages/gpujs/package.json` has zero runtime `dependencies`, `sideEffects: false`, and valid ESM `exports`.
  - Must exit with non-zero status and actionable diagnostic messages when any invariant fails.
- **FR-002 — Unified Root Test Runner (`npm run test:all`)**:
  - Root `package.json` must expose `npm run test:all` running every JavaScript/TypeScript test suite sequentially: `packages/gpujs`, `apps/playground`, `apps/website`, `apps/docs`, plus the repository tooling/CI/budget tests (`scripts/tests/*.test.mjs`).
- **FR-003 — Automated CI Workflow (`.github/workflows/ci.yml`) & Release Workflow (`.github/workflows/release.yml`)**:
  - `.github/workflows/ci.yml` must trigger on `push` to `main`, `pull_request` targeting `main`, and `workflow_dispatch`.
  - Must pin `jetli/wasm-pack-action@v0.4.0` to `version: 'v0.15.1'` (preventing GitHub API rate-limit fallback issues) and run on Node 22 + stable Rust with `wasm32-unknown-unknown` target + Cargo/npm caching.
  - Must execute: `cargo test --workspace --lib`, `npm run build:wasm`, `npm run build:sdk`, `npm run typecheck`, `npm run test:all`, `npm run build:site`, `npm run check:budgets`, and `npm run publish:check`.
  - `.github/workflows/release.yml` must trigger on version tags matching `v*.*.*` and `workflow_dispatch`, run the full verification suite (`cargo test`, build, `test:all`, `check:budgets`, `publish:check`), validate tag-to-`package.json` version consistency, and conditionally publish to npm when `secrets.NPM_TOKEN` is configured plus create a GitHub Release with release notes extracted from `packages/gpujs/CHANGELOG.md`.
- **FR-004 — Open-Source Community Standards**:
  - Add comprehensive `CONTRIBUTING.md` (covering SDD workflow, strict TDD Red-Green-Refactor, Conventional Commits v1.0.0, local Rust + Node + wasm-pack setup, and PR checklist).
  - Add `SECURITY.md` (vulnerability reporting instructions, supported versions, response SLA).
  - Add `.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/feature_request.md`, `.github/ISSUE_TEMPLATE/config.yml`, and `.github/pull_request_template.md`.
- **FR-005 — Comprehensive Bilingual Developer Documentation (`apps/docs/` EN + ZH)**:
  - Author a new dedicated, deeply detailed conceptual & practical guide in both locales:
    - `apps/docs/concepts/webgl2-compatibility.md` (English)
    - `apps/docs/zh/concepts/webgl2-compatibility.md` (Simplified Chinese)
    covering: architectural isolation (`0 KB` WebGPU overhead, pre-WASM probe skipping `.wasm` download on non-WebGPU devices), backend selection state machine (`backend`, `fallback`, `renderer.backend`), full WebGPU vs WebGL2 feature parity & graceful downgrade table, mobile browser & responsive HUD guidance, custom GLSL ES 3.00 shader overrides (`vertexGlsl` / `fragmentGlsl`), runtime debugging (`?backend=webgl2`), and troubleshooting.
  - Wire the new page into both English and Chinese sidebars in `apps/docs/.vitepress/config.mts`.
  - Thoroughly update existing EN & ZH pages so every API, metric, link, and capability matches `v0.1.1`:
    - `index.md` & `zh/index.md` (fix broken `?demo=&lang=zh` query links; highlight WebGPU + isolated WebGL2 mobile support & `v0.1.1` metrics)
    - `guide/introduction.md` & `zh/guide/introduction.md` (dual-backend capability, browser & mobile compatibility table)
    - `guide/installation.md` & `zh/guide/installation.md` (browser compatibility, self-hosting `.wasm` + lazy WebGL2 chunk, bundler code-splitting notes)
    - `guide/quick-start.md` & `zh/guide/quick-start.md` (inspecting `renderer.backend`, automatic fallback vs strict WebGPU mode)
    - `tutorials/custom-wgsl.md` & `zh/tutorials/custom-wgsl.md` (optional `vertexGlsl` / `fragmentGlsl` WebGL2 overrides & fallback behavior)
    - `tutorials/controls-and-errors.md` & `zh/tutorials/controls-and-errors.md` (`fallback: 'none'` vs `'webgl2'`, error semantics when both WebGPU and WebGL2 are unavailable, mobile touch controls)
    - `reference/api.md` & `zh/reference/api.md` (complete `WebGPURendererOptions` including `backend`, `fallback`, `renderer.backend`, `RendererBackendKind`, `RendererBackendPreference`, `RendererFallbackMode`, `CustomShaderMaterialOptions` `vertexGlsl`/`fragmentGlsl`)
    - `reference/architecture.md` & `zh/reference/architecture.md` (ADR-011 dual-backend architecture diagram, pre-WASM probe, zero-overhead lazy WebGL2 chunk, Rust core purity)
- **FR-006 — Root README, Chinese README, Website & npm Package Sync**:
  - Update `README.md` and `README.zh-CN.md` with CI status badge, WebGL2 mobile compatibility section, updated measured footprint table (including `24.17 KB` gzip lazy WebGL2 chunk), links to `CONTRIBUTING.md`, `SECURITY.md`, and the new bilingual docs pages.
  - Update `scripts/sync-pkg-readme.mjs` so relative links to `./CONTRIBUTING.md`, `./SECURITY.md`, and `./packages/gpujs/CHANGELOG.md` rewrite cleanly to GitHub URLs when generating `packages/gpujs/README.md`.
  - Audit `apps/website/` copy to ensure browser compatibility messaging is accurate and consistent with `v0.1.1`.
- **FR-007 — Thorough Code Comments & Documentation Quality**:
  - Every new or modified script (`scripts/verify-budgets.mjs`, `scripts/sync-pkg-readme.mjs`, `scripts/verify-npm-package.mjs`), CI workflow (`.github/workflows/ci.yml`, `.github/workflows/release.yml`), and test file must include detailed header comments, JSDoc/TSDoc parameter & return annotations, and inline rationale comments explaining invariants and edge cases.
  - Audit and enrich TSDoc / inline comments across the recently added `packages/gpujs/src/backends/` modules (`types.ts`, `selector.ts`, `webgpu-backend.ts`, `webgl2/index.ts`, `webgl2/command-decoder.ts`, `webgl2/webgl2-backend.ts`) so every public/internal contract and architectural invariant is clearly documented without changing runtime behavior.
- **FR-008 — Lockstep Version Bump (`0.1.1`), Changelog & Release Execution**:
  - Bump version to `0.1.1` in lockstep across:
    - `packages/gpujs/package.json`
    - root `package.json`
    - `Cargo.toml` (`[workspace.package]`)
    - `crates/gpujs-wasm/Cargo.toml`
    - `Cargo.lock` (refreshed via `cargo test` / `cargo check`)
  - Add a detailed `## [0.1.1]` section to `packages/gpujs/CHANGELOG.md` covering the isolated lazy WebGL2 compatibility backend, pre-WASM probing, mobile adapter fallback, `CustomShaderMaterial` GLSL overrides, responsive mobile Playground HUD, bilingual VitePress docs, and CI/budget tooling.
  - Run the complete local verification suite (`cargo test`, `build:wasm`, `build:sdk`, `typecheck`, `test:all`, `build:site`, `check:budgets`, `publish:check`, and live headless Chrome verification of the new docs pages).
  - After explicit user confirmation, commit cleanly (Conventional Commits v1.0.0), push `main`, tag `v0.1.1`, publish `@gpujs-org/core@0.1.1` to npm, and create GitHub Release `v0.1.1`.

## 4. Non-Functional Requirements

- **NFR-001 — Constitutional Size Budgets**:
  - `gpujs_wasm_bg.wasm` gzip-9 MUST remain `< 500 KB`.
  - Lazy WebGL2 chunk gzip-9 MUST remain `< 60 KB` and add `0 KB` to the initial WebGPU download.
- **NFR-002 — Zero Runtime Dependencies**:
  - `packages/gpujs/package.json` MUST keep zero runtime `dependencies`.
- **NFR-003 — Zero Broken Links & Zero Runtime Errors**:
  - `npm run build:site` (VitePress + Website + Playground) MUST complete with zero dead-link errors, zero TypeScript errors, and zero console/page errors when verified in headless Chrome.
- **NFR-004 — CI Reliability & Speed**:
  - CI workflow MUST pin `wasm-pack` to `v0.15.1` and cache both Cargo and npm artifacts to prevent transient failures or unnecessary cold rebuilds.
- **NFR-005 — Documentation Parity**:
  - Every English developer doc page MUST have a semantically complete Simplified Chinese counterpart with matching API signatures, code examples, and navigation structure.

## 5. Edge Cases & Error Semantics

- **Missing Build Artifacts**: If `npm run check:budgets` is invoked before `build:wasm` or `build:sdk`, it MUST fail fast with an explicit error telling the developer which build command to run.
- **Multiple or Renamed Lazy Chunks**: `scripts/verify-budgets.mjs` MUST discover the lazy WebGL2 chunk by inspecting `dist/index.js` dynamic `import("./...")` references (not by hardcoding a brittle content hash) so chunk hash changes never cause false failures.
- **Eager WebGL2 Coupling Regression**: If a future refactor accidentally imports `webgl2/` statically into `dist/index.js`, `check:budgets` MUST detect the violation (missing dynamic import or WebGL2 shader symbols leaked into `dist/index.js`) and fail CI.
- **Version Skew Across Workspace**: Tests MUST assert that root `package.json`, `packages/gpujs/package.json`, `Cargo.toml`, and `crates/gpujs-wasm/Cargo.toml` all share the exact same SemVer string (`0.1.1`), preventing partial bumps.
- **npm Tarball Relative Links**: `verify-npm-package.mjs` MUST fail if `packages/gpujs/README.md` contains relative links (`./docs/`, `./CONTRIBUTING.md`, `./SECURITY.md`, `./README.zh-CN.md`) that would break on `npmjs.com`.
- **Missing `NPM_TOKEN` in Tag Workflow**: `.github/workflows/release.yml` MUST clearly guard the `npm publish` step when `NPM_TOKEN` is absent (or allow manual/local publish without failing tag creation unexpectedly).

## 6. Out of Scope (Explicit Exclusions)

- No new WebGPU or WebGL2 rendering features (e.g., SkinnedMesh/Skeletal Animation, Web Worker `OffscreenCanvas`, SSAO/TAA, or Node Shader Graph) — those belong to Stage 1+ (`v0.2.0`).
- No Rust rendering pipeline or WGSL shader behavior modifications.
- No changes to the binary Command Buffer opcodes or public SDK runtime behavior.
- No automated benchmark regressions in CI (headless GitHub runners lack discrete WebGPU GPUs; GPU benchmarks remain local/hardware-specific).

## 7. Acceptance Criteria

- **AC-001**: Given built WASM and SDK artifacts, When `npm run check:budgets` runs, Then it passes and prints verified raw/gzip/brotli metrics for WASM (`< 500 KB` gzip) and lazy WebGL2 chunk (`< 60 KB` gzip), while unit tests confirm it rejects oversized or eagerly bundled fixtures.
- **AC-002**: Given the repository checkout, When repository CI & community integrity tests run, Then `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `CONTRIBUTING.md`, `SECURITY.md`, and all GitHub Issue/PR templates exist, contain pinned `wasm-pack` `v0.15.1`, and cover every required quality gate step.
- **AC-003**: Given `apps/docs/`, When `npm --workspace apps/docs test` and `npm run build:site` run, Then all 18 EN + 18 ZH pages (including `concepts/webgl2-compatibility.md` and `zh/concepts/webgl2-compatibility.md`) + 6 briefings pass integrity checks with zero dead links, accurate `v0.1.1` API documentation, and zero `?demo=&lang=zh` broken query links.
- **AC-004**: Given the built site served locally, When inspected in headless Chrome on `/docs/concepts/webgl2-compatibility.html` and `/docs/zh/concepts/webgl2-compatibility.html`, Then both pages render cleanly with zero console/page errors and working sidebar navigation.
- **AC-005**: Given the lockstep version bump to `0.1.1`, When version-consistency tests and `npm run publish:check` run, Then all workspace manifests (`package.json`, `packages/gpujs/package.json`, `Cargo.toml`, `crates/gpujs-wasm/Cargo.toml`) match `0.1.1`, `packages/gpujs/CHANGELOG.md` documents `0.1.1`, `packages/gpujs/README.md` has zero broken relative links, and the isolated Vite 6 + TypeScript consumer smoke build succeeds (verifying both `.wasm` and lazy WebGL2 chunk bundling).
- **AC-006**: Given `cargo test --workspace --lib`, `npm run typecheck`, `npm run test:all`, `npm run check:budgets`, and `npm run publish:check`, When executed end-to-end, Then 100% of tests pass with zero warnings or skipped cases.
- **AC-007**: Given user confirmation after full verification, When release steps execute, Then `main` and tag `v0.1.1` are pushed, `@gpujs-org/core@0.1.1` is live on npm, and GitHub Release `v0.1.1` is published.

## 8. Open Clarifications

*(Empty — all clarifications resolved via user confirmation: lockstep `0.1.1` bump across all manifests, local `npm publish` + GitHub Release `v0.1.1` after verification plus tag-triggered `release.yml` ready for future `NPM_TOKEN` use.)*
