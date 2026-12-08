# Feature Spec: 009 `mojing-org` Dual-Repository Architecture (`Mojing` / 《墨经》 `v0.1.0` + `crates.io` Release)

- **Status**: Implemented
- **Milestone**: `mojing` `v0.1.0` Launch & `gpujs` `mojing-org` Migration
- **Related ADRs**: ADR-012 (`docs/architecture-adr.md`), Constitution v1.3 (`specs/constitution.md`)

## 1. Overview & Goals

The GitHub organization has been renamed to **`mojing-org`**, hosting two cleanly separated repositories:
1. **`https://github.com/mojing-org/mojing`** (`git@github.com:mojing-org/mojing.git`) — A brand-new, clean standalone Rust 3D rendering engine repository named **`Mojing`（《墨经》）** starting at SemVer **`0.1.0`**, honoring the 4th-century BCE Chinese classic *Mozi / Mojing* (《墨经·经下》, the world's earliest systematic treatise on geometric optics: rectilinear light propagation, pinhole projection, umbra/penumbra shadows, and planar/curved mirror reflection).
2. **`https://github.com/mojing-org/gpujs`** (`git@github.com:mojing-org/gpujs.git`) — The Web / TypeScript 3D SDK (`@gpujs-org/core`), interactive Playground, official website (`https://gpujs.org/`), and bilingual VitePress documentation powered by `Mojing`.

### Execution Principle (Two Sequential Stages, Zero Local-Path Hacks, Pure Naming Alignment)
1. **Stage A (`mojing-org/mojing` `v0.1.0` + `crates.io`)**:
   - Build, test, verify (`cargo test --workspace`, `wasm32` compile check, 7 Golden Image tests, `cargo doc -D warnings`, `cargo publish --dry-run`), commit (clean initial repo), push `main` + tag `v0.1.0` to `mojing-org/mojing`.
   - After verifying local `cargo login` authentication with the user, publish sequentially to **`crates.io`**: `mojing-core@0.1.0` → `mojing-native@0.1.0` → `mojing@0.1.0`.
2. **Stage B (`mojing-org/gpujs` Consuming `mojing = "0.1.0"` from `crates.io`)**:
   - Keep the Web/JS FFI bridge crate cleanly named **`crates/gpujs-wasm`** inside `mojing-org/gpujs` (matching its exact JS/TS protocol responsibility and existing `gpujs_wasm_bg.wasm` output contract).
   - Remove duplicated `crates/gpujs-core` and `crates/gpujs-native` from `gpujs`, switch `crates/gpujs-wasm` to pure registry dependency **`mojing = "0.1.0"`** from `crates.io` (zero sibling `../mojing` paths, zero git URLs), preserve `@gpujs-org/core` npm package and public TypeScript APIs with 100% backwards compatibility, weave the *Mojing* (《墨经》) story across both repos, and synchronize all `mojing-org` links, CI, budgets, and docs.

## 2. User Scenarios & Observable Flows

- **Scenario 1 — Rust Developer Installs `mojing` from `crates.io`**:
  Running `cargo add mojing` pulls lightweight `mojing@0.1.0` (`default = []`, zero `winit` overhead, compiles on both native and `wasm32`). Adding `features = ["native"]` enables `mojing::native::HeadlessRenderer` without forcing OS window dependencies (`winit` is strictly a `dev-dependency` used by `examples/desktop_demo.rs`). Docs on `docs.rs/mojing` and `github.com/mojing-org/mojing` present a pure Rust 3D engine with `MojingError`/`MojingResult` and the *Mojing* (《墨经》) optics story.
- **Scenario 2 — Contributor Clones `mojing-org/gpujs` Alone**:
  Cloning ONLY `https://github.com/mojing-org/gpujs` and running `npm run build:wasm && npm run build:sdk && npm run test:all` succeeds out of the box on any machine or GitHub Actions runner because `crates/gpujs-wasm` resolves `mojing = "0.1.0"` directly from `crates.io`.
- **Scenario 3 — Existing `@gpujs-org/core` TypeScript User Upgrades**:
  Existing web apps importing `@gpujs-org/core`, catching `GpuJsError`, or self-hosting `@gpujs-org/core/wasm/gpujs_wasm_bg.wasm?url` work with **zero breaking changes**, identical `< 500 KB` gzip / `~328.3 KB` Brotli WASM size, and `0` runtime npm dependencies.
- **Scenario 4 — Visitor Browses `https://gpujs.org/` and Bilingual Docs**:
  English and Simplified Chinese pages explain how `gpujs` is powered by **`Mojing`（《墨经》）**, link Rust/WGSL core internals to `https://github.com/mojing-org/mojing/blob/main/...`, link WASM/TS SDK/Docs files to `https://github.com/mojing-org/gpujs/blob/main/...`, and render with zero dead links or console errors.

## 3. Functional Requirements

- **FR-001 — Clean Standalone `mojing-org/mojing` Repository (`v0.1.0`, 3 Pure-Library Crates)**:
  - Initialize a brand-new clean Git repository at `/Volumes/EchoMacData/Dev/Projects/RustCV/mojing` (`origin` -> `git@github.com:mojing-org/mojing.git`, branch `main`).
  - Workspace metadata: `version = "0.1.0"`, `edition = "2024"`, `license = "MIT OR Apache-2.0"`, `repository = "https://github.com/mojing-org/mojing"`, `homepage = "https://github.com/mojing-org/mojing"`.
  - Workspace crates:
    - `crates/mojing-core` (`name = "mojing-core"`, includes `build.rs` compile-time WGSL minifier, `README.md`, full `crates.io` metadata).
    - `crates/mojing-native` (`name = "mojing-native"`, library-only crate exposing `HeadlessRenderer` & `GoldenTestConfig`, 7 Golden Image integration tests + baselines, `mojing-core = { version = "0.1.0", path = "../mojing-core" }`; interactive `winit` demo relocated from `src/main.rs` to `examples/desktop_demo.rs` with `winit` moved to `[dev-dependencies]`).
    - `crates/mojing` (`name = "mojing"`, unified top-level Facade Crate with `default = []`, optional `native = ["dep:mojing-native"]`, re-exporting `pub use mojing_core::*;`, `pub use mojing_core as core;`, and `#[cfg(feature = "native")] pub use mojing_native as native;`, unit tests, `README.md`, `crates.io` metadata).
  - Rename Rust error types `GpuJsError` -> `MojingError` and `GpuJsResult` -> `MojingResult` (preserving every `.code()` machine string identically); update internal `wgpu` debug labels (`gpujs.*` -> `mojing.*`) and WGSL/Rustdoc comments without changing rendering math or Golden Image pixels.
  - Ship complete OSS hygiene in `mojing-org/mojing`: bilingual `README.md` & `README.zh-CN.md` (with the *Mojing* / 《墨经》 story), `LICENSE-MIT`, `LICENSE-APACHE`, `CONTRIBUTING.md`, `SECURITY.md`, `.gitignore`, `.github/workflows/ci.yml` (including `wasm32-unknown-unknown` compile check, `cargo doc -D warnings`, and `cargo package --list`), and `.github/workflows/release.yml`.
- **FR-002 — Verify, Push & Publish `mojing` `v0.1.0` to GitHub & `crates.io`**:
  - Verify `cargo test --workspace` (all 52+ core unit tests + facade tests + 7 Native Headless Golden Image tests on Metal with 0 pixel diff), `cargo check -p mojing --target wasm32-unknown-unknown`, `cargo check -p mojing --features native`, `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`, `cargo package --list`, and `cargo publish --dry-run -p mojing-core`.
  - Push `main` and tag `v0.1.0` to `git@github.com:mojing-org/mojing.git`.
  - Confirm local `cargo login` / `CARGO_REGISTRY_TOKEN` readiness with user, then publish sequentially to `crates.io`:
    1. `cargo publish -p mojing-core`
    2. `cargo publish -p mojing-native`
    3. `cargo publish -p mojing`
- **FR-003 — Refactor `mojing-org/gpujs` to Pure `crates.io` Dependency (`crates/gpujs-wasm`)**:
  - Update `gpujs` Git remote to `git@github.com:mojing-org/gpujs.git`.
  - Remove `crates/gpujs-core` and `crates/gpujs-native` from `gpujs`.
  - Retain `crates/gpujs-wasm` (`name = "gpujs-wasm"`, `version = "0.1.1"`, `publish = false`, emitting `gpujs_wasm.js` / `gpujs_wasm_bg.wasm`), replacing `gpujs-core = { path = "../gpujs-core" }` with pure `crates.io` dependency **`mojing = "0.1.0"`** (zero local paths, zero git URLs).
  - Update `crates/gpujs-wasm/src/lib.rs` imports (`mojing::...`, `MojingError`), keep all `#[wasm_bindgen]` JS exports identical, and add native-runnable unit tests so `cargo test --workspace --lib` in `gpujs` CI validates the WASM bridge crate cleanly.
- **FR-004 — Preserve `@gpujs-org/core` npm Package & Update `mojing-org` Metadata**:
  - Keep npm package name `@gpujs-org/core` (`0.1.1`), public TypeScript APIs (`WebGPURenderer`, `GpuJsError`, etc.), `gpujs_wasm_bg.wasm` filename, and `0` runtime npm dependencies untouched.
  - Update `packages/gpujs/package.json` (`repository.url` -> `git+https://github.com/mojing-org/gpujs.git`, `bugs.url` -> `https://github.com/mojing-org/gpujs/issues`, `author` -> `mojing-org Contributors`).
  - Update `scripts/sync-pkg-readme.mjs`, `SECURITY.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/workflows/{ci,release}.yml`, and `scripts/tests/repo-hygiene.test.mjs` to reference `mojing-org/gpujs`.
- **FR-005 — Bilingual *Mojing* (《墨经》) Story & Split-Repo Link Synchronization**:
  - Weave the concise bilingual *Mojing* (《墨经》) optics heritage story into both repos:
    - `mojing` repo: `README.md`, `README.zh-CN.md`, `crates/mojing/README.md`, `crates/mojing-core/README.md`, and Rustdoc root.
    - `gpujs` repo: `README.md`, `README.zh-CN.md`, `packages/gpujs/README.md` (synced), `apps/website/{index.html,src/site-state.ts}`, and EN/ZH VitePress docs (`guide/introduction.md`, `reference/architecture.md`, `fundamentals/how-gpujs-was-built.md`).
  - Split all live GitHub links in `apps/docs/` (60 pages), `apps/website/`, and `README*`:
    - Rust core/native/WGSL links -> `https://github.com/mojing-org/mojing/blob/main/crates/mojing-...`
    - WASM bridge/TS SDK/Scripts/Docs/Repo links -> `https://github.com/mojing-org/gpujs/...`
  - Update VitePress `apps/docs/.vitepress/config.mts` (`socialLinks`, `editLink`, `footer.copyright` -> `mojing-org`).
- **FR-006 — Automated TDD Regression & CI-Safe Cross-Repo Integrity Guards**:
  - Update `apps/docs/tests/docs-integrity.test.mjs` to:
    - Forbid stale `gpujs-org/gpujs` or `crates/gpujs-core` / `crates/gpujs-native` links across all 60 docs pages.
    - Verify every `mojing-org/gpujs/blob/main/<path>` exists on disk in `gpujs`.
    - Verify every `mojing-org/mojing/blob/main/<path>` is non-empty and valid, AND verify disk existence when sibling `../mojing` exists locally (staying 100% green in `gpujs` cloud CI where `../mojing` is absent).
    - Verify the *Mojing* / 《墨经》 story appears in EN & ZH Introduction, Architecture, and Fundamentals docs.
  - Update `apps/website/tests/site-state.test.mjs` to verify `Mojing` core identity in EN & ZH website copy and `mojing-org/gpujs` links.

## 4. Non-Functional Requirements

- **NFR-001 — Visual & Behavioral Parity**: All 52+ Rust unit tests and all 7 Native Headless Golden Image tests pass in `mojing-org/mojing` with zero pixel drift from committed baselines.
- **NFR-002 — Bundle & Performance Budgets**: Recompiling `crates/gpujs-wasm` against `mojing = "0.1.0"` from `crates.io` keeps `gpujs_wasm_bg.wasm` strictly `< 500 KB` gzip-9 (`~418.7 KB` gzip / `~328.3 KB` Brotli), lazy WebGL2 chunk `< 60 KB` gzip, and `0` runtime npm deps.
- **NFR-003 — Zero Warnings, Zero Dead Links, Zero Standalone Build Coupling**: `cargo doc --workspace --no-deps` passes with `-D warnings` in both repos; `gpujs` builds cleanly with zero local `../mojing` path references; `npm run build:site` passes with 0 VitePress dead links; headless Chrome reports 0 errors.

## 5. Edge Cases & Error Semantics

- **Zero `winit` Bloat for Library Consumers**: Moving `src/main.rs` -> `examples/desktop_demo.rs` and `winit` -> `[dev-dependencies]` guarantees `mojing-native` publishes strictly as a library crate (no stray binary target on `crates.io`, no X11/Wayland/AppKit window deps for headless/server consumers).
- **WASM Target Verification**: `mojing` defaults to `default = []`, so `mojing = "0.1.0"` compiles directly on `wasm32-unknown-unknown` without requiring `default-features = false`, verified permanently by `mojing` CI.
- **`crates.io` Index Propagation Delay**: Pause/poll cleanly between publishing `mojing-core@0.1.0` → `mojing-native@0.1.0` → `mojing@0.1.0` so crates.io's sparse index reflects each crate before publishing its dependent.
- **`gpujs` Cloud CI Independence**: `apps/docs/tests/docs-integrity.test.mjs` conditionally checks `../mojing` disk existence only when present locally, while always checking structural path validity and `mojing-org/gpujs` disk existence.

## 6. Out of Scope (Explicit Exclusions)

- Changing npm package name `@gpujs-org/core` or publishing a new npm release (repo metadata updates take effect on the next npm release).
- Designing new high-level Rust desktop windowing / `OrbitControls` APIs beyond preserving the existing `examples/desktop_demo.rs` (deferred to `mojing` `v0.2.0`).
- Rewriting historical archived specs (`specs/001`–`008`) or historical archive files (`docs/briefings/01..06`).

## 7. Acceptance Criteria

- **AC-001**: `https://github.com/mojing-org/mojing` contains a clean standalone 3-crate Rust workspace (`mojing`, `mojing-core`, `mojing-native`) tagged `v0.1.0`, passing `cargo test --workspace` (including all 7 Golden Image tests), `cargo check -p mojing --target wasm32-unknown-unknown`, `cargo check -p mojing --features native`, `cargo check -p mojing-native --example desktop_demo`, and `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`.
- **AC-002**: `mojing-core@0.1.0`, `mojing-native@0.1.0`, and `mojing@0.1.0` are live on `crates.io` (`https://crates.io/api/v1/crates/mojing` returns `200` with `0.1.0`).
- **AC-003**: `mojing-org/gpujs` retains `crates/gpujs-wasm` depending purely on `mojing = "0.1.0"` from `crates.io` (zero `../mojing` paths), and passes `cargo test --workspace --lib`, `npm run build:wasm`, `npm run build:sdk`, `npm run typecheck`, `npm run test:all`, `npm run check:budgets`, `npm run publish:check`, and `npm run build:site`.
- **AC-004**: Built website & 61 docs HTML pages pass static audit (`0` unrendered `**`, `0` `<hr>`, `0` raw `$...$`, `0` dead links, `0` stale `gpujs-org/gpujs` or `crates/gpujs-core` / `crates/gpujs-native` links) and live headless Chrome verification with `0` console errors.

## 8. Open Clarifications

- None. All decisions (including `0.1.0` initial `mojing` version, `examples/desktop_demo.rs` + `winit` as `dev-dependency`, `default = []` with `native` feature on `mojing`, `homepage = "https://github.com/mojing-org/mojing"`, retaining `crates/gpujs-wasm` in `gpujs` consuming `mojing = "0.1.0"` from `crates.io`, and guided `cargo login` before live `crates.io` publish) are explicitly confirmed.
