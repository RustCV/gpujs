# Technical Plan: 009 `mojing-org` Dual-Repository Architecture (`Mojing` / 《墨经》 `v0.1.0` + `crates.io` Release)

- **Spec**: [./spec.md](./spec.md)
- **Status**: Implemented

## 1. Constitution Compliance Check (`specs/constitution.md` v1.3)

- [x] **Spec Before Code**: Finalized `spec.md`, `plan.md`, and `tasks.md` approved before creating `../mojing` or editing `gpujs` implementation files.
- [x] **Dual-Repository Purity**: `mojing-org/mojing` contains zero JS/WASM/WebGL2 dependencies; `mojing-org/gpujs` keeps `crates/gpujs-wasm` consuming `mojing = "0.1.0"` purely from `crates.io` with zero local sibling paths.
- [x] **Backwards Compatibility**: `@gpujs-org/core` npm package name, TypeScript `GpuJsError`, public TS APIs, and `gpujs_wasm_bg.wasm` output filename remain 100% unchanged.
- [x] **Budgets & Visual Parity**: All 7 Golden Image tests pass with 0 pixel diff in `mojing`; `gpujs_wasm_bg.wasm` stays `< 500 KB` gzip-9 (`~418.7 KB` / `~328.3 KB` Brotli) and lazy WebGL2 chunk stays `< 60 KB` gzip (`~28.2 KB`).
- [x] **Strict TDD**: Tests authored/updated before implementation in both repos.

## 2. Stage A — Standalone Repository `mojing-org/mojing` (`/Volumes/EchoMacData/Dev/Projects/RustCV/mojing`)

### Directory & Workspace Layout (`v0.1.0`)
```text
/Volumes/EchoMacData/Dev/Projects/RustCV/mojing/
├── .gitignore
├── .github/workflows/
│   ├── ci.yml                  # cargo test --workspace --lib, wasm32 check, cargo doc -D warnings, cargo package --list
│   └── release.yml             # Tag v*.*.* -> sequential crates.io publish (core -> native -> mojing) + GH Release
├── Cargo.toml                  # workspace: crates/mojing, crates/mojing-core, crates/mojing-native (version 0.1.0)
├── CONTRIBUTING.md
├── LICENSE-APACHE
├── LICENSE-MIT
├── README.md                   # English README + Mojing (《墨经》) optics story + Rust quickstart
├── README.zh-CN.md             # Simplified Chinese README + 《墨经》光学八条故事 + Rust 快速上手
├── SECURITY.md
└── crates/
    ├── mojing/                 # Unified top-level Facade Crate (`cargo add mojing`)
    │   ├── Cargo.toml          # deps: mojing-core (0.1.0+path), optional mojing-native (0.1.0+path); default=[]; native=["dep:mojing-native"]
    │   ├── README.md
    │   └── src/lib.rs          # pub use mojing_core::*; pub use mojing_core as core; #[cfg(feature="native")] pub use mojing_native as native; + unit tests
    ├── mojing-core/            # Migrated from gpujs-core (includes build.rs WGSL minifier & all shaders)
    │   ├── Cargo.toml          # crates.io metadata (homepage=github.com/mojing-org/mojing, docs.rs/mojing-core)
    │   ├── README.md
    │   ├── build.rs
    │   └── src/                # MojingError / MojingResult, "mojing.*" debug labels, clean Rustdoc/WGSL comments
    └── mojing-native/          # Migrated from gpujs-native (pure library crate!)
        ├── Cargo.toml          # crates.io metadata + mojing-core (0.1.0+path); winit moved to [dev-dependencies]!
        ├── README.md
        ├── examples/
        │   └── desktop_demo.rs # Relocated from src/main.rs (`cargo run -p mojing-native --example desktop_demo`)
        ├── src/lib.rs          # HeadlessRenderer + GoldenTestConfig
        └── tests/              # 7 Golden Image integration tests + tests/golden/*.png
```

### Verification & Publish Sequence
1. Local verification:
   - `cargo test --workspace` (52+ core unit tests + facade unit tests + 7 Native Headless Golden Image tests on Metal)
   - `cargo check -p mojing --target wasm32-unknown-unknown`
   - `cargo check -p mojing --features native`
   - `cargo check -p mojing-native --example desktop_demo`
   - `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`
   - `cargo package --list --allow-dirty -p mojing-core` / `-p mojing-native` / `-p mojing`
   - `cargo publish --dry-run -p mojing-core`
2. Initialize clean Git repo (`main`), commit with Conventional Commits v1.0.0, add remote `git@github.com:mojing-org/mojing.git`, push `main` and tag `v0.1.0` (after user confirmation).
3. Verify/guide `cargo login` with user, then publish sequentially to `crates.io`:
   - `cargo publish -p mojing-core`
   - Wait for sparse index visibility -> `cargo publish -p mojing-native`
   - Wait for sparse index visibility -> `cargo publish -p mojing`
4. Verify `https://crates.io/api/v1/crates/mojing` returns `200` with `0.1.0`.

## 3. Stage B — Refactor `mojing-org/gpujs` (`/Volumes/EchoMacData/Dev/Projects/RustCV/gpujs`)

### Workspace & Dependency Changes
1. Git remote: `git remote set-url origin git@github.com:mojing-org/gpujs.git`.
2. Root `Cargo.toml`:
   - `workspace.members = ["crates/gpujs-wasm"]`
   - `workspace.package.repository = "https://github.com/mojing-org/gpujs"` (version remains `0.1.1`)
   - Keep only WASM-relevant workspace dependencies (`wgpu`, `glam`, `wasm-bindgen`, `wasm-bindgen-futures`, `web-sys`, `js-sys`, `serde`, `serde-wasm-bindgen`, `console_error_panic_hook`).
3. Remove `crates/gpujs-core/` and `crates/gpujs-native/` via `git rm -r`.
4. Update `crates/gpujs-wasm/` (keeping crate name `gpujs-wasm` and `publish = false`!):
   - `Cargo.toml`: `repository = "https://github.com/mojing-org/gpujs"`, `publish = false`, and replace `gpujs-core = { path = "../gpujs-core" }` with **`mojing = "0.1.0"`** (pure `crates.io` registry dependency!).
   - `src/lib.rs`: switch `gpujs_core::` -> `mojing::` and `GpuJsError` -> `MojingError`; keep all `#[wasm_bindgen]` JS exports identical; add native-runnable unit tests for `cargo test --workspace --lib`.
5. Build, Budget & Package Scripts (Minimal, Clean Changes):
   - `scripts/build-wasm.mjs` & `scripts/verify-budgets.mjs` continue working with `crates/gpujs-wasm` and `gpujs_wasm_bg.wasm` seamlessly!
   - `scripts/sync-pkg-readme.mjs`: rewrite relative links to `https://github.com/mojing-org/gpujs/...` and `https://raw.githubusercontent.com/mojing-org/gpujs/...`.
   - `packages/gpujs/package.json`: keep `"name": "@gpujs-org/core"`, update `repository.url`, `bugs.url`, `author` to `mojing-org/gpujs` / `mojing-org Contributors`.
   - `packages/gpujs/src/**`: update comments referencing `crates/gpujs-core` -> `mojing-core` (no public TS API changes).
   - `SECURITY.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/workflows/{ci,release}.yml`: update `gpujs-org/gpujs` -> `mojing-org/gpujs`.
6. Bilingual Story, Website, READMEs & VitePress Docs:
   - `README.md`, `README.zh-CN.md` + resync `packages/gpujs/README.md`: add *Mojing* (《墨经》) origin story, link Rust users directly to `https://github.com/mojing-org/mojing` & `https://crates.io/crates/mojing`, update all `mojing-org/gpujs` links.
   - `apps/website/index.html` & `apps/website/src/site-state.ts`: update GitHub links to `mojing-org/gpujs`, update Architecture Layer 2 to `Mojing Core (Rust + wgpu)` / `Mojing 墨经内核（Rust + wgpu）` with bilingual copy.
   - `apps/docs/.vitepress/config.mts`: update GitHub social link, `editLink`, and copyright to `mojing-org`.
   - `apps/docs/**` (60 pages): weave the *Mojing* (《墨经》) story into Introduction, Architecture, and Fundamentals (EN & ZH); split every Rust core/native/WGSL GitHub link to `https://github.com/mojing-org/mojing/blob/main/crates/mojing-...` and every WASM/TS SDK/Scripts/Docs link to `https://github.com/mojing-org/gpujs/blob/main/...`.

## 4. Verification Strategy

- **`mojing` repo**: `cargo test --workspace`, `cargo check -p mojing --target wasm32-unknown-unknown`, `cargo check -p mojing --features native`, `cargo check -p mojing-native --example desktop_demo`, `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`, `cargo package --list`, `cargo publish --dry-run`.
- **`gpujs` repo**: `cargo test --workspace --lib` (resolving `mojing = "0.1.0"` from `crates.io`!), `npm run build:wasm`, `npm run build:sdk`, `npm run typecheck`, `npm run test:all`, `npm run check:budgets`, `npm run publish:check`, `npm run build:site`, 61-page static HTML audit, and live headless Chrome verification.
