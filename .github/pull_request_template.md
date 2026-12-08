## Summary
Briefly describe what this PR changes and link any related issue or `specs/<NNN>-<feature>/` document.

## Type of Change
- [ ] `feat`: New feature (Spec + TDD tests included)
- [ ] `fix`: Bug fix (regression test added)
- [ ] `docs`: Documentation only (EN & ZH kept in sync)
- [ ] `refactor` / `perf` / `ci` / `chore`

## Verification Checklist
- [ ] Commit messages follow [Conventional Commits v1.0.0](https://www.conventionalcommits.org/)
- [ ] All unit & integration tests added first (TDD) and passing:
  - `cargo test --workspace --lib`
  - `npm run typecheck`
  - `npm run test:all`
- [ ] Constitutional budgets & isolation verified: `npm run check:budgets` (WASM `< 500 KB` gzip, WebGL2 lazy chunk `< 60 KB` gzip, `0 KB` WebGPU overhead)
- [ ] Unified site & npm packaging verified: `npm run build:site && npm run publish:check`
- [ ] Code includes clear TSDoc/Rustdoc and rationale comments; EN & ZH docs updated where applicable
