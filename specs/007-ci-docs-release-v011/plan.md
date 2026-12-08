# Technical Plan: 007 Stage 0 — Automated CI Gate, Bilingual Docs Sync & `@gpujs-org/core@0.1.1` Release

- **Spec**: [spec.md](./spec.md)
- **Status**: Approved

## 1. Constitution Compliance Check

| Constitutional Rule (`specs/constitution.md` v1.2) | Compliance Verification |
| :--- | :--- |
| **Spec Before Code** | `spec.md` (zero open clarifications), `plan.md`, and `tasks.md` are drafted for explicit user approval before any implementation file is written or edited. |
| **GPU-Driven First & Rust Core Purity** | Zero changes to `crates/gpujs-core` rendering logic; zero WebGL2 code added to Rust crates. |
| **Dual-Target Parity & Isolated WebGL2** | `scripts/verify-budgets.mjs` enforces the `< 500 KB` gzip WASM ceiling, `< 60 KB` gzip lazy WebGL2 chunk ceiling, and dynamic-import isolation (`0 KB` WebGPU overhead) automatically in CI. |
| **Zero-Dependency TypeScript SDK** | Verified mechanically in both `scripts/verify-budgets.mjs` and `scripts/verify-npm-package.mjs`. |
| **Strict Test-Driven Development (TDD)** | Every atomic task (`T001`–`T007`) writes all failing unit/integrity tests first (Red), confirms failure, implements cleanly with rich comments (Green), and refactors while keeping 100% of tests passing. |
| **Forbidden Anti-Patterns** | No weakening or skipping tests; no hardcoded brittle chunk hashes; no silent spec deviations. |

## 2. Module & File Changes

### A. Budget Verification, Consumer Smoke & Tooling Tests
- **`scripts/verify-budgets.mjs`** *(New)*:
  - Exports pure, testable verification functions (`inspectWasmBudget`, `inspectWebGl2LazyChunk`, `inspectPackageManifest`, `inspectWorkspaceVersionParity`, `verifyAllBudgets`) plus a CLI entrypoint (`isDirectExecution` guard).
  - Dynamically parses `packages/gpujs/dist/index.js` for `import("./...")` chunk specifiers to locate the lazy WebGL2 bundle without hardcoding build hashes, verifies gzip-9 `< 60 KB`, verifies `dist/index.js` does not contain WebGL2 GLSL shader markers (`#version 300 es`, `WebGl2RenderBackend`), verifies `wasm/gpujs_wasm_bg.wasm` gzip-9 `< 500 KB`, and checks workspace version lockstep across `package.json`, `packages/gpujs/package.json`, `Cargo.toml`, and `crates/gpujs-wasm/Cargo.toml`.
- **`scripts/tests/verify-budgets.test.mjs`** *(New — TDD Red-first)*:
  - Unit tests using synthetic temp fixtures covering: passing budget fixture, oversized WASM rejection (`>= 500 KB` gzip), oversized WebGL2 lazy chunk rejection (`>= 60 KB` gzip), eager WebGL2 bundle leakage detection, missing dynamic import detection, missing artifact diagnostics, non-empty `dependencies` rejection, and workspace version mismatch detection, plus a live check against the real workspace artifacts.
- **`scripts/sync-pkg-readme.mjs`** *(Modify)*:
  - Extend link rewriting to also convert `./CONTRIBUTING.md`, `./SECURITY.md`, and `./packages/gpujs/CHANGELOG.md` to canonical `https://github.com/gpujs-org/gpujs/blob/main/...` URLs; enrich file & inline comments.
- **`scripts/verify-npm-package.mjs`** *(Modify)*:
  - Expand npm README relative-link assertions (no `./CONTRIBUTING.md`, `./SECURITY.md`, `./README.zh-CN.md`), verify `WebGPURendererOptions` (`backend`, `fallback`, `renderer.backend`) and `CustomShaderMaterial` (`vertexGlsl`, `fragmentGlsl`) in the isolated TypeScript + Vite 6 consumer smoke test, verify Vite bundles both `.wasm` and the lazy WebGL2 JS chunk cleanly, and add thorough comments.
- **`package.json`** *(Modify)*:
  - Add `"test:all"`, `"test:scripts"`, and `"check:budgets"` scripts; bump `"version"` to `"0.1.1"`.

### B. CI / Release Workflows & Open-Source Community Files
- **`.github/workflows/ci.yml`** *(New)*:
  - Thoroughly commented workflow triggered on `push` (`main`), `pull_request` (`main`), and `workflow_dispatch`, with concurrency cancellation on stale PR runs.
  - Steps: Checkout -> Setup Node 22 (with npm cache) -> Setup Rust stable (`wasm32-unknown-unknown`) + Cargo cache (`Swatinem/rust-cache@v2` or `actions/cache@v4`) -> Install `wasm-pack` pinned to `version: 'v0.15.1'` -> `npm ci` -> `cargo test --workspace --lib` -> `npm run build:wasm` -> `npm run build:sdk` -> `npm run typecheck` -> `npm run test:all` -> `npm run build:site` -> `npm run check:budgets` -> `npm run publish:check`.
- **`.github/workflows/release.yml`** *(New)*:
  - Thoroughly commented tag-triggered (`v*.*.*`) and `workflow_dispatch` release workflow.
  - Verifies tag version equals `packages/gpujs/package.json` version, runs the full build/test/budget/`publish:check` gate, extracts the matching section from `packages/gpujs/CHANGELOG.md`, publishes to npm only if `secrets.NPM_TOKEN` is configured (with provenance/public access), and creates/updates the GitHub Release via `gh release create`.
- **`CONTRIBUTING.md`** *(New)*:
  - Complete bilingual-friendly developer contribution guide covering environment setup (Rust 2024 + `wasm32-unknown-unknown` + `wasm-pack v0.15.1` + Node 22), SDD workflow (`specs/`), mandatory TDD, Conventional Commits v1.0.0, code comment expectations, size budgets, and local pre-PR commands.
- **`SECURITY.md`** *(New)*:
  - Supported versions table (`0.1.x`), private vulnerability reporting flow via GitHub Security Advisories, and disclosure timeline.
- **`.github/ISSUE_TEMPLATE/{bug_report.md,feature_request.md,config.yml}` & `.github/pull_request_template.md`** *(New)*:
  - Structured templates requesting backend (`webgpu` / `webgl2`), browser/OS/GPU details, reproduction snippet, and SDD/TDD PR checklist.
- **`scripts/tests/repo-hygiene.test.mjs`** *(New — TDD Red-first)*:
  - Automated integrity tests verifying `.github/workflows/ci.yml` and `.github/workflows/release.yml` exist, pin `wasm-pack` `v0.15.1`, include every mandatory CI command (`cargo test`, `build:wasm`, `build:sdk`, `typecheck`, `test:all`, `build:site`, `check:budgets`, `publish:check`), and verify `CONTRIBUTING.md`, `SECURITY.md`, Issue templates, and PR template exist with required sections.

### C. Comprehensive Bilingual Documentation (`apps/docs/`, `README*`, `apps/website/`)
- **`apps/docs/tests/docs-integrity.test.mjs`** *(Modify — TDD Red-first)*:
  - Add `concepts/webgl2-compatibility.md` to `REQUIRED_PAGES` (enforcing both EN and ZH).
  - Add content-level integrity assertions:
    - No broken `?demo=&lang=zh` empty-demo query strings in any doc page.
    - `concepts/webgl2-compatibility.md` & `zh/concepts/webgl2-compatibility.md` document `fallback`, `backend`, `renderer.backend`, `vertexGlsl`, `fragmentGlsl`, and `?backend=webgl2`.
    - `reference/api.md` & `zh/reference/api.md` document `RendererBackendKind`, `RendererBackendPreference`, `RendererFallbackMode`, `backend`, `fallback`, `vertexGlsl`, and `fragmentGlsl`.
    - `apps/docs/.vitepress/config.mts` links `webgl2-compatibility` in both English and Chinese sidebars.
- **`apps/docs/concepts/webgl2-compatibility.md`** *(New — English)* & **`apps/docs/zh/concepts/webgl2-compatibility.md`** *(New — Simplified Chinese)*:
  - Deep, richly structured guides with Mermaid flow diagrams, code examples, complete feature parity & graceful downgrade table, mobile browser matrix, custom GLSL ES 3.00 shader examples, `?backend=webgl2` testing guide, and troubleshooting FAQ.
- **`apps/docs/.vitepress/config.mts`** *(Modify)*:
  - Add `WebGL2 Compatibility & Mobile` (`/concepts/webgl2-compatibility`) and `WebGL2 兼容与移动端适配` (`/zh/concepts/webgl2-compatibility`) to the Core Concepts sidebar in both locales.
- **Updated EN & ZH Developer Docs**:
  - `apps/docs/{index.md,zh/index.md}`
  - `apps/docs/{guide/introduction.md,zh/guide/introduction.md}`
  - `apps/docs/{guide/installation.md,zh/guide/installation.md}`
  - `apps/docs/{guide/quick-start.md,zh/guide/quick-start.md}`
  - `apps/docs/{tutorials/custom-wgsl.md,zh/tutorials/custom-wgsl.md}`
  - `apps/docs/{tutorials/controls-and-errors.md,zh/tutorials/controls-and-errors.md}`
  - `apps/docs/{reference/api.md,zh/reference/api.md}`
  - `apps/docs/{reference/architecture.md,zh/reference/architecture.md}`
- **Root READMEs & Website Copy**:
  - `README.md` and `README.zh-CN.md`: add CI badge, isolated WebGL2 compatibility & mobile section, updated footprint table (`24.17 KB` gzip lazy WebGL2 chunk, `0 KB` WebGPU overhead), and links to `CONTRIBUTING.md`, `SECURITY.md`, and docs.
  - `packages/gpujs/README.md`: regenerated via `node scripts/sync-pkg-readme.mjs`.
  - `apps/website/src/i18n.ts` (audit & update if any WebGPU-only messaging contradicts mobile WebGL2 support).

### D. Code Comment Enrichment Audit (`packages/gpujs/src/backends/`)
- Audit and enrich TSDoc & inline rationale comments in:
  - `packages/gpujs/src/backends/types.ts`
  - `packages/gpujs/src/backends/selector.ts`
  - `packages/gpujs/src/backends/webgpu-backend.ts`
  - `packages/gpujs/src/backends/webgl2/index.ts`
  - `packages/gpujs/src/backends/webgl2/command-decoder.ts`
  - `packages/gpujs/src/backends/webgl2/webgl2-backend.ts`
- Zero functional changes; all existing `packages/gpujs` tests must remain 100% green.

### E. Lockstep `0.1.1` Release Manifests & Changelog
- `package.json` (`0.1.0` -> `0.1.1`)
- `packages/gpujs/package.json` (`0.1.0` -> `0.1.1`)
- `Cargo.toml` (`[workspace.package].version`: `0.1.0` -> `0.1.1`)
- `crates/gpujs-wasm/Cargo.toml` (`version`: `0.1.0` -> `0.1.1`)
- `Cargo.lock` (updated cleanly)
- `packages/gpujs/CHANGELOG.md` (add comprehensive `## [0.1.1]` section)

## 3. Data Structures, Contracts & Budget Thresholds

### Budget Contract (`scripts/verify-budgets.mjs`)
```ts
export interface BudgetThresholds {
  /** Constitutional maximum gzip-9 size for `gpujs_wasm_bg.wasm` in KiB (500 KiB). */
  maxWasmGzipKb: number;
  /** Constitutional maximum gzip-9 size for the lazy WebGL2 chunk in KiB (60 KiB). */
  maxWebGl2ChunkGzipKb: number;
}

export interface BudgetReport {
  wasm: { path: string; rawKb: number; gzipKb: number; brotliKb: number };
  sdkEntry: { path: string; rawKb: number; gzipKb: number };
  webgl2Chunk: { path: string; rawKb: number; gzipKb: number; brotliKb: number };
  versions: {
    rootPackage: string;
    sdkPackage: string;
    cargoWorkspace: string;
    cargoWasmCrate: string;
  };
}
```

### Isolation Invariant Check
1. Read `packages/gpujs/dist/index.js`.
2. Match dynamic `import("./...")` (or `import('./...')`) pointing to a local `./*.js` chunk inside `packages/gpujs/dist/`.
3. Verify at least one referenced lazy chunk contains the WebGL2 backend factory (`createWebGl2Backend` or `WebGl2RenderBackend` or `#version 300 es`) AND its `gzip -9` size is `< 60 KB`.
4. Verify `dist/index.js` itself does **not** contain `#version 300 es` or `WebGl2RenderBackend`, proving WebGL2 rendering code is never eagerly bundled into the WebGPU path.

### Workspace Version Lockstep Contract
Extract versions from:
- `package.json` (`version`)
- `packages/gpujs/package.json` (`version`)
- `Cargo.toml` (`[workspace.package]` -> `version = "..."`)
- `crates/gpujs-wasm/Cargo.toml` (`[package]` -> `version = "..."`)
Assert all four strings are non-empty SemVer strings and strictly equal.

## 4. Key Algorithms & Control Flow

### CI Pipeline Execution Flow (`.github/workflows/ci.yml`)
1. Trigger on `push` (`main`) or `pull_request` (`main`).
2. Setup reproducible toolchain: Node `22`, Rust `stable` + `wasm32-unknown-unknown`, `wasm-pack` `v0.15.1` (pinned).
3. Install JS dependencies cleanly (`npm ci`).
4. Run Rust core & native unit tests (`cargo test --workspace --lib`).
5. Build WASM (`npm run build:wasm`) and TypeScript SDK (`npm run build:sdk`).
6. Run strict TypeScript check across all packages (`npm run typecheck`).
7. Run every JS/TS & tooling test suite (`npm run test:all`).
8. Build the unified site (`npm run build:site`: Docs + Playground + Website).
9. Enforce constitutional size & isolation budgets (`npm run check:budgets`).
10. Pack real `.tgz` tarball and verify isolated Vite 6 + TypeScript consumer build (`npm run publish:check`).

### Release Execution Flow (`v0.1.1`)
1. Complete T001–T006 and verify 100% green across all local suites + headless Chrome inspection of the updated bilingual docs.
2. Commit changes following Conventional Commits v1.0.0.
3. Present final verification summary to the user and request explicit confirmation before executing external actions:
   - `git push origin main`
   - `git tag -a v0.1.1 -m "release: @gpujs-org/core v0.1.1"` & `git push origin v0.1.1`
   - `npm --workspace packages/gpujs publish --access public`
   - `gh release create v0.1.1 --title "v0.1.1" --notes-file ...`

## 5. Verification & Test Strategy

| Layer | Test / Verification Command | What It Validates |
| :--- | :--- | :--- |
| **Budget & Version Unit Tests** | `node --test scripts/tests/verify-budgets.test.mjs` | Synthetic passing/failing fixtures for WASM budget, WebGL2 chunk budget, eager-leakage detection, zero-deps, version lockstep, and real workspace check. |
| **CI & Community Hygiene Tests** | `node --test scripts/tests/repo-hygiene.test.mjs` | `.github/workflows/{ci,release}.yml` structure, pinned `wasm-pack v0.15.1`, required CI steps, `CONTRIBUTING.md`, `SECURITY.md`, Issue/PR templates. |
| **Docs Integrity Tests** | `npm --workspace apps/docs test` | All 18 EN + 18 ZH pages + 6 briefings exist, valid sidebar links, WebGL2 API coverage, zero stale links or broken query strings. |
| **Rust Core Tests** | `cargo test --workspace --lib` | All 52+ Rust unit tests pass after version bump. |
| **SDK / Playground / Website Tests** | `npm run test:all` | All 4 workspace test suites + scripts tests pass 100%. |
| **Typecheck & Unified Build** | `npm run typecheck && npm run build:wasm && npm run build:sdk && npm run build:site` | Zero TS errors, clean WASM/SDK/VitePress/Website/Playground builds, zero VitePress dead links. |
| **Constitutional Budgets** | `npm run check:budgets` | WASM `< 500 KB` gzip, lazy WebGL2 chunk `< 60 KB` gzip, `0 KB` WebGPU overhead, version lockstep. |
| **Consumer Packaging Gate** | `npm run publish:check` | Real `.tgz` install + strict TS check (including WebGL2 & `vertexGlsl` options) + Vite 6 bundle containing `.wasm` and lazy WebGL2 chunk. |
| **Live Browser Docs Check** | Headless Chrome against local `apps/website/dist` | Zero console/page errors on `/docs/concepts/webgl2-compatibility.html` and `/docs/zh/concepts/webgl2-compatibility.html`. |
