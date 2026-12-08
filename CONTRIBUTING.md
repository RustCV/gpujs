# Contributing to gpujs

Thank you for your interest in contributing to **gpujs** (`@gpujs-org/core`)! This guide outlines our engineering standards, local development workflow, testing requirements, and pull request process.

---

## 1. Engineering Methodology

Every feature or architectural change in this repository strictly follows three core rules (see [`specs/constitution.md`](./specs/constitution.md) and [`AGENTS.md`](./AGENTS.md)):

1. **Spec-Driven Development (SDD)**
   - Non-trivial features start with a specification under `specs/<NNN>-<feature-slug>/{spec.md,plan.md,tasks.md}`.
   - Specifications are the single source of truth; implementation code must stay faithful to approved specs and architectural decision records (`docs/architecture-adr.md`).
2. **Mandatory Test-Driven Development (TDD)**
   - Every task follows **Red → Green → Refactor**: write unit tests, edge-case assertions, error semantics tests, and visual/integration checks **before** writing production code.
   - Pull requests must achieve 100% pass rate with zero skipped or weakened tests.
3. **Conventional Commits v1.0.0**
   - All commit messages must conform to [Conventional Commits v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):
     ```text
     <type>(<optional-scope>): <concise imperative summary>
     ```
   - Common types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`.
   - Common scopes: `core`, `wasm`, `native`, `sdk`, `webgl2`, `playground`, `website`, `docs`, `ci`.

---

## 2. Architectural Guardrails

Before coding, keep these non-negotiable invariants in mind:

- **Rust Core Purity (`Mojing`)**: Core rendering logic lives in the standalone [`mojing-org/mojing`](https://github.com/mojing-org/mojing) Rust workspace (`mojing`, `mojing-core`, `mojing-native`) published on `crates.io`. In this repository, `crates/gpujs-wasm` consumes `mojing` from `crates.io` and targets WebGPU exclusively — **never add WebGL2 code or dependencies to Rust crates**.
- **Isolated Lazy WebGL2 Compatibility Backend**: Compatibility code lives strictly in `packages/gpujs/src/backends/webgl2/` and must remain dynamically imported (`0 KB` downloaded on WebGPU-capable browsers, `< 60 KB` gzip).
- **Zero Runtime npm Dependencies**: `packages/gpujs/package.json` must have **zero** entries in `dependencies`.
- **Bundle Size Ceilings**:
  - Core `.wasm` (`packages/gpujs/wasm/gpujs_wasm_bg.wasm`): **`< 500 KB` gzip-9**
  - Lazy WebGL2 chunk (`packages/gpujs/dist/webgl2-*.js`): **`< 60 KB` gzip-9**
- **Coordinate System & Depth**: Right-Handed Y-up (`+X` right, `+Y` up, `-Z` forward) with **Reverse-Z `[1, 0]`** (`Depth32Float`) in `mojing-core`.
- **Thorough Code Comments**: Public APIs require complete TSDoc / Rustdoc comments; non-obvious math, GPU buffer layouts, binary command opcodes, and fallback invariants must include inline rationale comments.

---

## 3. Local Development Setup

### Prerequisites
- **Node.js `>= 22`** (required for native `--experimental-strip-types` and `node:test`)
- **Rust `stable`** (Edition 2024) with the `wasm32-unknown-unknown` target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```
- **`wasm-pack` `v0.15.1`** (matches CI):
  ```bash
  cargo install wasm-pack --version 0.15.1 --locked
  ```

### Install & Run Locally
```bash
# Install workspace dependencies
npm ci

# Build Rust WASM core & TypeScript SDK
npm run build:wasm
npm run build:sdk

# Start local dev servers
npm run dev       # Interactive Playground (Vite)
npm run dev:docs  # Bilingual VitePress documentation
npm run dev:site  # Unified Website + /docs/ + /playground/
```

---

## 4. Pre-PR Verification Checklist

Run the exact same quality gate executed by `.github/workflows/ci.yml` before opening a Pull Request:

```bash
# 1. Rust unit tests
cargo test --workspace --lib

# 2. Build WASM & SDK
npm run build:wasm
npm run build:sdk

# 3. Strict TypeScript typechecking
npm run typecheck

# 4. All JS/TS & repository hygiene tests
npm run test:all

# 5. Unified Website + Docs + Playground build (includes VitePress dead-link check)
npm run build:site

# 6. Constitutional bundle size, WebGL2 isolation & version parity check
npm run check:budgets

# 7. Real npm tarball pack + isolated TypeScript & Vite 6 consumer smoke test
npm run publish:check
```

---

## 5. Documentation Expectations

- User-facing API or behavioral changes must update **both** English (`apps/docs/`) and Simplified Chinese (`apps/docs/zh/`) documentation pages.
- Run `npm --workspace apps/docs test` and `npm run build:site` to guarantee bilingual parity and zero broken links.

---

## 6. Licensing

By contributing to `gpujs`, you agree that your contributions are dual-licensed under **MIT OR Apache-2.0** (see [`LICENSE-MIT`](./LICENSE-MIT) and [`LICENSE-APACHE`](./LICENSE-APACHE)).
