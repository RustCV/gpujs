# Task Breakdown: 008 Website Version & `wgpu` Copy Sync + Zero-to-One Bilingual 3D Fundamentals Curriculum

- **Plan**: [plan.md](./plan.md)
- **Workflow Mandate**: Strict **TDD (Red -> Green -> Refactor)** with thorough code comments and deeply detailed bilingual documentation.

## Phase 1: Website & README Version / `wgpu` Synchronization

- [x] **T001** [FR-001, FR-002, AC-001] Add failing TDD anti-drift tests in `apps/website/tests/site-state.test.mjs` (Red: locking website version to `packages/gpujs/package.json` and forbidding `wgpu <num>`), then update `apps/website/index.html`, `apps/website/src/site-state.ts`, `README.md`, `README.zh-CN.md`, and resync `packages/gpujs/README.md` — *Verify*: `npm --workspace apps/website test && npm --workspace apps/website run typecheck`

## Phase 2: Bilingual Zero-to-One 3D Fundamentals Chapter (`fundamentals/01..06`)

- [x] **T002** [FR-004, NFR-002] Expand `apps/docs/tests/docs-integrity.test.mjs` first (Red) to require all 6 EN + 6 ZH `fundamentals/01..06` pages, rich depth (`>= 2500` chars), ASCII diagrams, and VitePress top-nav + sidebar wiring — *Verify*: `npm --workspace apps/docs test` (confirm Red before authoring)

- [x] **T003** [FR-003, NFR-001, NFR-002] Author English Lessons `01`–`03` (`apps/docs/fundamentals/{01-3d-math-and-transforms,02-gpu-pipeline-and-depth,03-lighting-pbr-and-hdr}.md`) and Simplified Chinese Lessons `01`–`03` (`apps/docs/zh/fundamentals/{01..03}.md`) covering 3D math/MVP, GPU pipeline/Reverse-Z, and Lighting/PBR/IBL/HDR — *Verify*: Verify all 6 files meet depth, diagram, and link standards

- [x] **T004** [FR-003, NFR-001, NFR-002] Author English Lessons `04`–`06` (`apps/docs/fundamentals/{04-webgpu-wgsl-and-gpu-driven,05-raycasting-bvh-and-picking,06-how-gpujs-was-built}.md`) and Simplified Chinese Lessons `04`–`06` (`apps/docs/zh/fundamentals/{04..06}.md`) covering WebGPU/WGSL/GPU-Driven, Raycasting/BVH/ID-Buffer, and `gpujs`'s full 0→1 engineering journey — *Verify*: Verify all 6 files meet depth, diagram, and link standards

- [x] **T005** [FR-004, AC-002] Wire `3D Fundamentals` / `零基础 3D 必修` into `apps/docs/.vitepress/config.mts` (both top nav & sidebar), add beginner entry callouts to `apps/docs/{index.md,zh/index.md,guide/introduction.md,zh/guide/introduction.md}` and root READMEs, and turn `apps/docs` tests Green — *Verify*: `npm --workspace apps/docs test`

## Phase 3: Full Convergence Verification & Deployment

- [x] **T006** [AC-003, AC-004, NFR-003, NFR-004] Run full verification matrix (`npm run typecheck`, `npm run test:all`, `npm run build:site`, `npm run check:budgets`) plus headless Chrome inspection of `/`, `/docs/fundamentals/01-3d-math-and-transforms.html`, `/docs/zh/fundamentals/01-3d-math-and-transforms.html`, and `/docs/zh/fundamentals/06-how-gpujs-was-built.html` (0 console/page errors, zero `wgpu 31`), commit via Conventional Commits v1.0.0, and await user confirmation before `git push` — *Verify*: All suites & Chrome check 100% green
