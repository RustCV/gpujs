import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BENCHMARK_ENGINES,
  BenchmarkStore,
  computeFramePercentiles,
  computeUploadMBPerFrame,
  exportBenchmarkMarkdown,
} from '../src/demos/benchmark-store.ts';

test('computeUploadMBPerFrame reflects 48B TRS (gpujs) vs 64B Mat4 (Three.js)', () => {
  const gpujsMb = computeUploadMBPerFrame('gpujs', 100_000);
  const webglMb = computeUploadMBPerFrame('three-webgl', 100_000);
  const webgpuMb = computeUploadMBPerFrame('three-webgpu', 100_000);

  assert.ok(Math.abs(gpujsMb - 4.8) < 1e-6);
  assert.ok(Math.abs(webglMb - 6.4) < 1e-6);
  assert.ok(Math.abs(webgpuMb - 6.4) < 1e-6);
});

test('computeFramePercentiles computes accurate avgFps, 1% low, and P95 frame ms', () => {
  // 99 frames at 16ms + 1 spike at 50ms -> avg ~16.34ms (~61.2 FPS), 1% low = 20 FPS, P95 = 16ms
  const deltas = Array.from({ length: 99 }, () => 16.0);
  deltas.push(50.0);
  const res = computeFramePercentiles(deltas);
  assert.ok(res.avgFps > 60.5 && res.avgFps < 62.0);
  assert.ok(Math.abs(res.onePercentLowFps - 20.0) < 0.5);
  assert.equal(res.p95FrameMs, 16.0);
});

test('BenchmarkStore isolates snapshots by cube count and preserves results across engine switches', () => {
  const store = new BenchmarkStore();
  assert.deepEqual(BENCHMARK_ENGINES, ['gpujs', 'three-webgl', 'three-webgpu']);

  store.record({
    engine: 'gpujs',
    count: 100_000,
    avgFps: 60.0,
    onePercentLowFps: 58.5,
    p95FrameMs: 16.8,
    cpuMs: 2.5,
    updateMs: 1.9,
    renderMs: 0.6,
    visibleInstances: 32_000,
    status: 'done',
  });

  store.record({
    engine: 'three-webgl',
    count: 100_000,
    avgFps: 24.0,
    onePercentLowFps: 18.0,
    p95FrameMs: 44.0,
    cpuMs: 36.0,
    updateMs: 31.0,
    renderMs: 5.0,
    visibleInstances: 100_000,
    status: 'done',
  });

  // Record at a different cube count — must NOT overwrite 100k snapshots
  store.record({
    engine: 'gpujs',
    count: 50_000,
    avgFps: 60.0,
    onePercentLowFps: 59.8,
    p95FrameMs: 16.7,
    cpuMs: 1.3,
    updateMs: 0.9,
    renderMs: 0.4,
    visibleInstances: 18_000,
    status: 'done',
  });

  const rows100k = store.getComparisonRows(100_000);
  assert.equal(rows100k.length, 3);
  assert.equal(rows100k[0].engine, 'gpujs');
  assert.equal(rows100k[0].snapshot?.avgFps, 60.0);
  assert.equal(rows100k[0].isBestFps, true);
  assert.equal(rows100k[0].isBestCpu, true);
  assert.equal(rows100k[0].cpuRelativeRatio, 1.0);
  assert.ok(Math.abs((rows100k[0].snapshot?.culledRatio ?? 0) - 0.68) < 1e-6);
  assert.equal(rows100k[0].snapshot?.drawnTriangles, 32_000 * 12);

  assert.equal(rows100k[1].engine, 'three-webgl');
  assert.equal(rows100k[1].isBestCpu, false);
  // 36.0 / 2.5 = 14.4x slower CPU
  assert.ok(Math.abs((rows100k[1].cpuRelativeRatio ?? 0) - 14.4) < 1e-3);
  assert.equal(rows100k[2].snapshot, null);

  // 50k slice stays independent
  const rows50k = store.getComparisonRows(50_000);
  assert.equal(rows50k[0].snapshot?.cpuMs, 1.3);
  assert.equal(rows50k[1].snapshot, null);

  // History appends up to 90 points per engine+count
  for (let i = 0; i < 100; i++) {
    store.pushFpsSample('gpujs', 100_000, 60);
  }
  assert.equal(store.getFpsHistory('gpujs', 100_000).length, 90);

  store.clearCount(100_000);
  assert.equal(store.getSnapshot('gpujs', 100_000), null);
  assert.equal(store.getSnapshot('gpujs', 50_000)?.cpuMs, 1.3);
});

test('exportBenchmarkMarkdown formats localized zh and en tables accurately', () => {
  const store = new BenchmarkStore();
  store.record({
    engine: 'gpujs',
    count: 100_000,
    avgFps: 60.0,
    onePercentLowFps: 59.0,
    p95FrameMs: 16.8,
    cpuMs: 2.0,
    updateMs: 1.5,
    renderMs: 0.5,
    visibleInstances: 30_000,
    status: 'done',
  });
  store.record({
    engine: 'three-webgl',
    count: 100_000,
    avgFps: 25.0,
    onePercentLowFps: 20.0,
    p95FrameMs: 42.0,
    cpuMs: 30.0,
    updateMs: 26.0,
    renderMs: 4.0,
    visibleInstances: 100_000,
    status: 'done',
  });

  const mdZh = exportBenchmarkMarkdown(store, 100_000, 'zh', { width: 1280, height: 720 });
  assert.match(mdZh, /100,000/);
  assert.match(mdZh, /1280×720/);
  assert.match(mdZh, /gpujs/);
  assert.match(mdZh, /15\.0×/);
  assert.match(mdZh, /未测试/);

  const mdEn = exportBenchmarkMarkdown(store, 100_000, 'en', { width: 1280, height: 720 });
  assert.match(mdEn, /Avg FPS/);
  assert.match(mdEn, /15\.0×/);
  assert.match(mdEn, /Not run/);
});

test('locked engine snapshots and FPS history are preserved across mode switches until explicitly unlocked', () => {
  const store = new BenchmarkStore();

  // First run: begins cleanly, records sampling data, and locks at steady state.
  assert.equal(store.beginRun('gpujs', 100_000), true);
  store.pushFpsSample('gpujs', 100_000, 59.8);
  store.pushFpsSample('gpujs', 100_000, 60.0);
  store.record({
    engine: 'gpujs',
    count: 100_000,
    avgFps: 60.0,
    onePercentLowFps: 59.2,
    p95FrameMs: 16.7,
    cpuMs: 2.8,
    updateMs: 2.4,
    renderMs: 0.4,
    visibleInstances: 41_000,
    status: 'locked',
  });
  assert.equal(store.isLocked('gpujs', 100_000), true);

  // User switches to Three.js WebGL & WebGPU, then switches BACK to gpujs:
  // beginRun MUST return false and preserve both snapshot and history untouched!
  assert.equal(store.beginRun('gpujs', 100_000), false);
  store.pushFpsSample('gpujs', 100_000, 12.0); // ignored while locked
  store.record({
    engine: 'gpujs',
    count: 100_000,
    avgFps: 0,
    onePercentLowFps: 0,
    p95FrameMs: 0,
    cpuMs: 0,
    updateMs: 0,
    renderMs: 0,
    visibleInstances: 100_000,
    status: 'warmup',
  });

  const preserved = store.getSnapshot('gpujs', 100_000);
  assert.equal(preserved?.status, 'locked');
  assert.equal(preserved?.avgFps, 60.0);
  assert.equal(preserved?.cpuMs, 2.8);
  assert.deepEqual(store.getFpsHistory('gpujs', 100_000), [59.8, 60.0]);

  // Explicit single-engine unlock / forced re-run clears ONLY that engine slot.
  store.record({
    engine: 'three-webgl',
    count: 100_000,
    avgFps: 45.0,
    onePercentLowFps: 40.0,
    p95FrameMs: 24.0,
    cpuMs: 12.0,
    updateMs: 10.0,
    renderMs: 2.0,
    visibleInstances: 100_000,
    status: 'locked',
  });

  assert.equal(store.beginRun('gpujs', 100_000, true), true);
  assert.equal(store.isLocked('gpujs', 100_000), false);
  assert.equal(store.getFpsHistory('gpujs', 100_000).length, 0);
  // Sibling engine stays completely untouched!
  assert.equal(store.isLocked('three-webgl', 100_000), true);
  assert.equal(store.getSnapshot('three-webgl', 100_000)?.avgFps, 45.0);
});
