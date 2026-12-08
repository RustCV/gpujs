# Task Breakdown: 009 `mojing-org` Dual-Repository Architecture (`Mojing` / 《墨经》 `v0.1.0` + `crates.io` Release)

- **Plan**: [./plan.md](./plan.md)
- **Status**: Implemented

## Stage A: Build, Verify, Push & Publish `mojing-org/mojing` (`v0.1.0`) to GitHub + `crates.io`

- [x] **T001** [FR-001] Scaffold clean standalone `/Volumes/EchoMacData/Dev/Projects/RustCV/mojing` repository (`v0.1.0`) with 3 pure-library crates (`crates/mojing` facade with `default = []` + `native` feature, `crates/mojing-core` with `MojingError`/`MojingResult` + `build.rs`, `crates/mojing-native` with `examples/desktop_demo.rs` & `winit` as `dev-dependency`), `crates.io` metadata (`homepage = "https://github.com/mojing-org/mojing"`), bilingual 《墨经》 READMEs, and CI/Release workflows — *Verify*: `cargo test --workspace` & `cargo check -p mojing --target wasm32-unknown-unknown`
- [x] **T002** [FR-002, NFR-001, NFR-003] Verify all 52+ Rust core unit tests, facade unit tests, all 7 Native Headless Golden Image tests (0 pixel diff), `desktop_demo` example compilation, `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`, `cargo package --list`, and `cargo publish --dry-run -p mojing-core` — *Verify*: 100% pass with 0 warnings
- [x] **T003** [FR-002] Commit clean initial repository, push `main` and tag `v0.1.0` to `git@github.com:mojing-org/mojing.git` (after user confirmation), check/guide `cargo login`, and publish sequentially to `crates.io` (`mojing-core@0.1.0` -> `mojing-native@0.1.0` -> `mojing@0.1.0`) — *Verify*: `crates.io` API returns `200` with `0.1.0` for all 3 crates

## Stage B: Refactor & Verify `mojing-org/gpujs` Consuming `mojing = "0.1.0"` from `crates.io`

- [x] **T004** [FR-006] Update TDD guards in `scripts/tests/repo-hygiene.test.mjs`, `apps/docs/tests/docs-integrity.test.mjs`, and `apps/website/tests/site-state.test.mjs` for `mojing-org` dual-repo links, *Mojing* (《墨经》) bilingual story, and zero stale `gpujs-org/gpujs` / `crates/gpujs-core` / `crates/gpujs-native` references — *Verify*: `npm run test:all` fails on new assertions (TDD Red)
- [x] **T005** [FR-003, FR-004] Switch `gpujs` git remote to `git@github.com:mojing-org/gpujs.git`, remove `crates/gpujs-core` & `crates/gpujs-native`, update `crates/gpujs-wasm` to depend purely on `mojing = "0.1.0"` from `crates.io` (zero local paths) with unit tests, and update `packages/gpujs/package.json`, `scripts/sync-pkg-readme.mjs`, `SECURITY.md`, `CONTRIBUTING.md`, and `.github/` — *Verify*: `cargo test --workspace --lib && npm run build:wasm && npm run build:sdk && npm run typecheck && npm run check:budgets && npm run publish:check`
- [x] **T006** [FR-005] Update `README.md`, `README.zh-CN.md`, resync `packages/gpujs/README.md`, update `apps/website/{index.html,src/site-state.ts}`, VitePress `config.mts`, and all 60 EN/ZH docs pages with the *Mojing* (《墨经》) story and split `mojing-org/mojing` + `mojing-org/gpujs` links — *Verify*: `npm run test:all && npm run build:site`
- [x] **T007** [AC-003, AC-004] Run full end-to-end convergence audit: static HTML audit across all 61 built docs pages + live headless Chrome check on website EN/ZH toggle and docs pages, commit cleanly, and push to `git@github.com:mojing-org/gpujs.git` after explicit user confirmation — *Verify*: 100% green across all tests, budgets, HTML checks, and Chrome audit
