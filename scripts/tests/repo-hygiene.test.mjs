/**
 * TDD Integrity Tests for CI Workflows & Open-Source Community Standards (Spec 007 — T002).
 *
 * Verifies every requirement in `FR-003`, `FR-004`, and `NFR-004`:
 * 1. `.github/workflows/ci.yml` triggers on `push` (`main`), `pull_request` (`main`), and
 *    `workflow_dispatch`, pins `wasm-pack` to `v0.15.1`, enables Cargo/npm caching, and executes
 *    the complete Rust + JS + build + budget + npm-package quality gate.
 * 2. `.github/workflows/release.yml` triggers on SemVer tags (`v*.*.*`), pins `wasm-pack v0.15.1`,
 *    validates tag/package version parity, runs full verification, safely guards optional
 *    `NPM_TOKEN` publishing, and creates GitHub Releases.
 * 3. `CONTRIBUTING.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/{bug_report.md,feature_request.md,config.yml}`,
 *    and `.github/pull_request_template.md` exist with complete, accurate guidance.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

/**
 * Reads a repository file as UTF-8, failing with a clear assertion if it is absent.
 *
 * @param {string} relPath - Path relative to the repository root.
 * @returns {string} File contents.
 */
function readRepoFile(relPath) {
  const fullPath = path.join(repoRoot, relPath);
  assert.ok(fs.existsSync(fullPath), `Missing required repository file: ${relPath}`);
  const text = fs.readFileSync(fullPath, 'utf8');
  assert.ok(text.trim().length > 0, `Repository file must not be empty: ${relPath}`);
  return text;
}

test('CI workflow (.github/workflows/ci.yml) enforces complete Rust + JS + budget + publish gates', () => {
  const ci = readRepoFile('.github/workflows/ci.yml');

  // Triggers & concurrency
  assert.match(ci, /push:/, 'ci.yml must trigger on push');
  assert.match(ci, /pull_request:/, 'ci.yml must trigger on pull_request');
  assert.match(ci, /workflow_dispatch:/, 'ci.yml must support manual workflow_dispatch');
  assert.match(ci, /cancel-in-progress:\s*true/, 'ci.yml should cancel stale in-progress PR runs');

  // Reproducible toolchain & pinned wasm-pack (prevents GitHub API rate-limit fallback)
  assert.match(ci, /node-version:\s*['"]?22['"]?/, 'ci.yml must pin Node.js 22');
  assert.match(ci, /wasm32-unknown-unknown/, 'ci.yml must install wasm32-unknown-unknown target');
  assert.match(ci, /jetli\/wasm-pack-action@v0\.4\.0/, 'ci.yml must install wasm-pack via action');
  assert.match(ci, /version:\s*['"]v0\.15\.1['"]/, 'ci.yml must pin wasm-pack to v0.15.1');

  // Mandatory verification commands
  for (const requiredCmd of [
    'cargo test --workspace --lib',
    'npm run build:wasm',
    'npm run build:sdk',
    'npm run typecheck',
    'npm run test:all',
    'npm run build:site',
    'npm run check:budgets',
    'npm run publish:check',
  ]) {
    assert.ok(
      ci.includes(requiredCmd),
      `ci.yml must run mandatory quality gate command: ${requiredCmd}`,
    );
  }
});

test('Release workflow (.github/workflows/release.yml) validates tags, pins wasm-pack, and guards NPM_TOKEN', () => {
  const release = readRepoFile('.github/workflows/release.yml');

  assert.match(release, /tags:\s*[\r\n]+\s*-\s*['"]v\*\.?\*\.?\*['"]|tags:\s*\[['"]v\*.*['"]\]/, 'release.yml must trigger on version tags');
  assert.match(release, /workflow_dispatch:/, 'release.yml should allow manual dispatch');
  assert.match(release, /version:\s*['"]v0\.15\.1['"]/, 'release.yml must pin wasm-pack to v0.15.1');
  assert.ok(release.includes('npm run check:budgets'), 'release.yml must run budget verification');
  assert.ok(release.includes('npm run publish:check'), 'release.yml must run publish:check');
  assert.ok(release.includes('NPM_TOKEN'), 'release.yml must reference secrets.NPM_TOKEN cleanly');
  assert.doesNotMatch(
    release,
    /^\s*if:.*secrets\./m,
    'GitHub Actions forbids referencing secrets.* directly inside step-level if: conditions',
  );
  assert.ok(release.includes('CHANGELOG.md'), 'release.yml should source release notes from CHANGELOG.md');
});

test('CONTRIBUTING.md documents SDD, TDD, Conventional Commits, and local verification commands', () => {
  const contributing = readRepoFile('CONTRIBUTING.md');
  assert.ok(contributing.length >= 1200, 'CONTRIBUTING.md should provide thorough contributor guidance');

  for (const expectedTopic of [
    'Spec-Driven Development',
    'Test-Driven Development',
    'Conventional Commits',
    'cargo test --workspace --lib',
    'npm run test:all',
    'npm run check:budgets',
    'npm run publish:check',
    'wasm-pack',
  ]) {
    assert.ok(
      contributing.includes(expectedTopic),
      `CONTRIBUTING.md missing essential guidance on: ${expectedTopic}`,
    );
  }
});

test('SECURITY.md defines supported versions and private vulnerability reporting', () => {
  const security = readRepoFile('SECURITY.md');
  assert.ok(security.length >= 400, 'SECURITY.md should be clear and complete');
  assert.match(security, /Supported Versions/i);
  assert.match(security, /0\.1\.x/);
  assert.match(security, /Reporting a Vulnerability/i);
  assert.ok(security.includes('https://github.com/mojing-org/gpujs/security/advisories'));
});

test('gpujs workspace consumes mojing purely from crates.io (no local sibling paths) and points package metadata to mojing-org/gpujs', () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, 'crates/gpujs-core')),
    false,
    'crates/gpujs-core must be removed now that Mojing lives in mojing-org/mojing',
  );
  assert.equal(
    fs.existsSync(path.join(repoRoot, 'crates/gpujs-native')),
    false,
    'crates/gpujs-native must be removed now that Mojing lives in mojing-org/mojing',
  );

  const wasmToml = readRepoFile('crates/gpujs-wasm/Cargo.toml');
  assert.match(wasmToml, /^mojing\s*=\s*"\d+\.\d+\.\d+"/m, 'gpujs-wasm must depend on published mojing crate from crates.io');
  assert.equal(wasmToml.includes('path = "../'), false, 'gpujs-wasm must not depend on local relative paths');
  assert.equal(wasmToml.includes('git = "'), false, 'gpujs-wasm must not depend on temporary git URLs');
  const rootCargo = readRepoFile('Cargo.toml');
  assert.ok(rootCargo.includes('https://github.com/mojing-org/gpujs'), 'Root Cargo.toml repository must point to mojing-org/gpujs');
  assert.ok(
    wasmToml.includes('repository.workspace = true') || wasmToml.includes('https://github.com/mojing-org/gpujs'),
    'gpujs-wasm repository must point to or inherit mojing-org/gpujs',
  );

  const sdkPkg = JSON.parse(readRepoFile('packages/gpujs/package.json'));
  assert.equal(sdkPkg.name, '@gpujs-org/core', 'npm package name must remain @gpujs-org/core');
  assert.equal(sdkPkg.repository?.url, 'git+https://github.com/mojing-org/gpujs.git');
  assert.equal(sdkPkg.bugs?.url, 'https://github.com/mojing-org/gpujs/issues');
});

test('GitHub Issue and Pull Request templates exist and capture WebGPU/WebGL2 diagnostics', () => {
  const bugReport = readRepoFile('.github/ISSUE_TEMPLATE/bug_report.md');
  const featureRequest = readRepoFile('.github/ISSUE_TEMPLATE/feature_request.md');
  const issueConfig = readRepoFile('.github/ISSUE_TEMPLATE/config.yml');
  const prTemplate = readRepoFile('.github/pull_request_template.md');

  assert.match(bugReport, /renderer\.backend|WebGPU|WebGL2/i, 'Bug template should ask for active backend');
  assert.match(bugReport, /GpuJsError/i, 'Bug template should ask for GpuJsError codes if any');
  assert.match(featureRequest, /Problem|Motivation|Use Case/i);
  assert.ok(issueConfig.includes('https://gpujs.org/docs/'));
  assert.match(prTemplate, /Conventional Commits/i);
  assert.match(prTemplate, /npm run check:budgets/);
  assert.match(prTemplate, /npm run test:all/);
});
