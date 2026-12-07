/**
 * Stateful cross-engine benchmark comparison store, percentile math, and Markdown
 * report exporter powering Playground Demo 3 (Benchmark Arena).
 */

import type { Locale } from '../i18n.ts';

export type BenchmarkEngineMode = 'gpujs' | 'three-webgl' | 'three-webgpu';

export const BENCHMARK_ENGINES: readonly BenchmarkEngineMode[] = [
  'gpujs',
  'three-webgl',
  'three-webgpu',
] as const;

export const BENCHMARK_ENGINE_COLORS: Record<BenchmarkEngineMode, string> = {
  gpujs: '#3fb950',
  'three-webgl': '#f0883e',
  'three-webgpu': '#a371f7',
};

export const BENCHMARK_WARMUP_MS = 1000;
export const BENCHMARK_AUTO_LOCK_MS = 3500;
export const BENCHMARK_AUTORUN_SAMPLE_MS = 3800;

export type BenchmarkSnapshotStatus = 'warmup' | 'sampling' | 'locked' | 'done';

export interface BenchmarkRecordInput {
  engine: BenchmarkEngineMode;
  count: number;
  avgFps: number;
  onePercentLowFps: number;
  p95FrameMs: number;
  cpuMs: number;
  updateMs: number;
  renderMs: number;
  visibleInstances: number;
  status: BenchmarkSnapshotStatus;
  errorMessage?: string;
}

export interface BenchmarkSnapshot extends BenchmarkRecordInput {
  culledRatio: number;
  drawnTriangles: number;
  uploadMBPerFrame: number;
  cpuBudgetPct: number;
  updatedAt: number;
}

export interface BenchmarkComparisonRow {
  engine: BenchmarkEngineMode;
  snapshot: BenchmarkSnapshot | null;
  isBestFps: boolean;
  isBestOnePctLow: boolean;
  isBestCpu: boolean;
  /** Ratio `row.cpuMs / gpujs.cpuMs` (`> 1` means slower CPU than gpujs). */
  cpuRelativeRatio: number | null;
  /** Ratio `gpujs.avgFps / row.avgFps` (`> 1` means gpujs has higher FPS). */
  fpsSpeedupVsRow: number | null;
}

/**
 * Computes per-frame CPU→GPU transform upload bandwidth in MB:
 * - `gpujs` TRS mode writes 12 f32s (`48 B`) per instance directly into WASM linear memory.
 * - Three.js `InstancedMesh` writes a full `mat4` (`64 B`) per instance into `instanceMatrix`.
 */
export function computeUploadMBPerFrame(engine: BenchmarkEngineMode, count: number): number {
  const bytesPerInstance = engine === 'gpujs' ? 48 : 64;
  return (count * bytesPerInstance) / 1_000_000;
}

/**
 * Computes mean FPS, 1% low FPS (99th-percentile slowest frame), and P95 frame time (ms)
 * from a rolling window of frame delta durations in milliseconds.
 */
export function computeFramePercentiles(deltasMs: readonly number[]): {
  avgFps: number;
  onePercentLowFps: number;
  p95FrameMs: number;
} {
  if (deltasMs.length === 0) {
    return { avgFps: 0, onePercentLowFps: 0, p95FrameMs: 0 };
  }
  const avgMs = deltasMs.reduce((a, b) => a + b, 0) / deltasMs.length;
  const sortedDesc = [...deltasMs].sort((a, b) => b - a);
  const lowCount = Math.max(1, Math.ceil(sortedDesc.length * 0.01));
  let lowSum = 0;
  for (let i = 0; i < lowCount; i++) lowSum += sortedDesc[i];
  const lowAvgMs = lowSum / lowCount;
  const p95Idx = Math.max(0, Math.ceil(sortedDesc.length * 0.05) - 1);
  return {
    avgFps: 1000 / Math.max(avgMs, 0.1),
    onePercentLowFps: 1000 / Math.max(lowAvgMs, 0.1),
    p95FrameMs: sortedDesc[p95Idx],
  };
}

/**
 * Stores benchmark snapshots and sparkline FPS histories keyed by `(count, engine)` so
 * switching engines or cube counts preserves prior measurements for side-by-side comparison.
 */
export class BenchmarkStore {
  private readonly snapshots = new Map<string, BenchmarkSnapshot>();
  private readonly histories = new Map<string, number[]>();

  private key(engine: BenchmarkEngineMode, count: number): string {
    return `${count}:${engine}`;
  }

  isLocked(engine: BenchmarkEngineMode, count: number): boolean {
    const snap = this.snapshots.get(this.key(engine, count));
    return snap !== undefined && !snap.errorMessage && snap.status === 'locked';
  }

  /**
   * Starts a benchmark recording session for `(engine, count)`.
   *
   * - If the slot is already locked and `force` is false, returns `false` and leaves both the
   *   recorded snapshot and FPS history completely untouched so switching back to view the engine
   *   never wipes prior comparison data.
   * - If unlocked or `force === true`, clears prior history for that slot and returns `true`.
   */
  beginRun(engine: BenchmarkEngineMode, count: number, force = false): boolean {
    if (this.isLocked(engine, count) && !force) {
      return false;
    }
    const k = this.key(engine, count);
    this.snapshots.delete(k);
    this.histories.delete(k);
    return true;
  }

  /** Explicitly unlocks and clears a single `(engine, count)` slot for re-measurement. */
  unlock(engine: BenchmarkEngineMode, count: number): void {
    const k = this.key(engine, count);
    this.snapshots.delete(k);
    this.histories.delete(k);
  }

  /** Locks the latest valid sampling snapshot for `(engine, count)` in place. */
  lock(engine: BenchmarkEngineMode, count: number): BenchmarkSnapshot | null {
    const k = this.key(engine, count);
    const existing = this.snapshots.get(k);
    if (!existing || existing.errorMessage || existing.avgFps <= 0) {
      return existing ?? null;
    }
    const locked: BenchmarkSnapshot = { ...existing, status: 'locked', updatedAt: Date.now() };
    this.snapshots.set(k, locked);
    return locked;
  }

  record(input: BenchmarkRecordInput): BenchmarkSnapshot {
    const k = this.key(input.engine, input.count);
    const existing = this.snapshots.get(k);
    // Protect locked comparison results from accidental overwrite during live mode switching.
    if (existing && !existing.errorMessage && existing.status === 'locked') {
      return existing;
    }

    const visible = Math.max(0, Math.min(input.visibleInstances, input.count));
    const culledRatio = input.count > 0 ? Math.max(0, (input.count - visible) / input.count) : 0;
    const snap: BenchmarkSnapshot = {
      ...input,
      visibleInstances: visible,
      culledRatio,
      drawnTriangles: visible * 12,
      uploadMBPerFrame: computeUploadMBPerFrame(input.engine, input.count),
      cpuBudgetPct: (input.cpuMs / 16.6667) * 100,
      updatedAt: Date.now(),
    };
    this.snapshots.set(k, snap);
    return snap;
  }

  getSnapshot(engine: BenchmarkEngineMode, count: number): BenchmarkSnapshot | null {
    return this.snapshots.get(this.key(engine, count)) ?? null;
  }

  pushFpsSample(engine: BenchmarkEngineMode, count: number, fps: number): void {
    if (this.isLocked(engine, count)) {
      return;
    }
    const k = this.key(engine, count);
    let arr = this.histories.get(k);
    if (!arr) {
      arr = [];
      this.histories.set(k, arr);
    }
    arr.push(Math.min(Math.max(fps, 0), 120));
    if (arr.length > 90) arr.shift();
  }

  getFpsHistory(engine: BenchmarkEngineMode, count: number): readonly number[] {
    return this.histories.get(this.key(engine, count)) ?? [];
  }

  clearHistory(engine: BenchmarkEngineMode, count: number): void {
    this.histories.delete(this.key(engine, count));
  }

  clearCount(count: number): void {
    for (const engine of BENCHMARK_ENGINES) {
      const k = this.key(engine, count);
      this.snapshots.delete(k);
      this.histories.delete(k);
    }
  }

  getComparisonRows(count: number): BenchmarkComparisonRow[] {
    const snaps = BENCHMARK_ENGINES.map((engine) => this.getSnapshot(engine, count));
    const valid = snaps.filter(
      (s): s is BenchmarkSnapshot => s !== null && !s.errorMessage && s.avgFps > 0,
    );

    const bestFps = valid.length > 0 ? Math.max(...valid.map((s) => s.avgFps)) : null;
    const bestLow = valid.length > 0 ? Math.max(...valid.map((s) => s.onePercentLowFps)) : null;
    const bestCpu = valid.length > 0 ? Math.min(...valid.map((s) => s.cpuMs)) : null;
    const gpujsSnap = snaps[0] && !snaps[0].errorMessage && snaps[0].cpuMs > 0 ? snaps[0] : null;

    return BENCHMARK_ENGINES.map((engine, i) => {
      const snapshot = snaps[i];
      const ok = snapshot !== null && !snapshot.errorMessage && snapshot.avgFps > 0;
      return {
        engine,
        snapshot,
        isBestFps: ok && bestFps !== null && snapshot.avgFps >= bestFps - 0.15,
        isBestOnePctLow: ok && bestLow !== null && snapshot.onePercentLowFps >= bestLow - 0.15,
        isBestCpu: ok && bestCpu !== null && snapshot.cpuMs <= bestCpu + 0.05,
        cpuRelativeRatio:
          ok && gpujsSnap ? snapshot.cpuMs / Math.max(gpujsSnap.cpuMs, 0.01) : null,
        fpsSpeedupVsRow:
          ok && gpujsSnap ? gpujsSnap.avgFps / Math.max(snapshot.avgFps, 0.01) : null,
      };
    });
  }
}

export function engineDisplayName(engine: BenchmarkEngineMode, locale: Locale): string {
  if (locale === 'zh') {
    if (engine === 'gpujs') return 'gpujs (WebGPU + GPU剔除)';
    if (engine === 'three-webgl') return 'Three.js (WebGL)';
    return 'Three.js (WebGPU)';
  }
  if (engine === 'gpujs') return 'gpujs (WebGPU + GPU Cull)';
  if (engine === 'three-webgl') return 'Three.js (WebGL)';
  return 'Three.js (WebGPU)';
}

/** Exports the current cube-count comparison scoreboard as a ready-to-paste Markdown table. */
export function exportBenchmarkMarkdown(
  store: BenchmarkStore,
  count: number,
  locale: Locale,
  meta: { width: number; height: number },
): string {
  const rows = store.getComparisonRows(count);
  const title =
    locale === 'zh'
      ? `### gpujs 性能对比报告（${count.toLocaleString()} 个动态 PBR 立方体 · ${meta.width}×${meta.height} · 1x MSAA · 关闭 Bloom）`
      : `### gpujs Benchmark Report (${count.toLocaleString()} Dynamic PBR Cubes · ${meta.width}×${meta.height} · 1x MSAA · Bloom Off)`;

  const header =
    locale === 'zh'
      ? '| 引擎 | Avg FPS | 1% Low | CPU 总耗时 (更新/提交) | 实际绘制实例 (剔除率) | 每帧上传 | CPU 倍率 |'
      : '| Engine | Avg FPS | 1% Low | CPU Time (Update/Submit) | Drawn Instances (Culled) | Upload/Frame | CPU Ratio |';

  const sep = '| :--- | :---: | :---: | :---: | :---: | :---: | :---: |';
  const lines = [title, '', header, sep];

  for (const row of rows) {
    const name = engineDisplayName(row.engine, locale);
    const s = row.snapshot;
    if (!s) {
      const pending = locale === 'zh' ? '未测试' : 'Not run';
      lines.push(`| ${name} | ${pending} | — | — | — | — | — |`);
      continue;
    }
    if (s.errorMessage) {
      lines.push(`| ${name} | Error | — | — | — | — | ${s.errorMessage} |`);
      continue;
    }
    const cpuCell = `${s.cpuMs.toFixed(2)} ms (${s.updateMs.toFixed(2)} / ${s.renderMs.toFixed(2)})`;
    const visCell = `${s.visibleInstances.toLocaleString()} (${(s.culledRatio * 100).toFixed(1)}%)`;
    const upCell = `${s.uploadMBPerFrame.toFixed(1)} MB`;
    const ratioCell =
      row.cpuRelativeRatio === null
        ? '—'
        : row.engine === 'gpujs'
          ? locale === 'zh'
            ? '基准 (1.0×)'
            : 'Baseline (1.0×)'
          : `${row.cpuRelativeRatio.toFixed(1)}×`;
    lines.push(
      `| ${name} | ${s.avgFps.toFixed(1)} | ${s.onePercentLowFps.toFixed(1)} | ${cpuCell} | ${visCell} | ${upCell} | ${ratioCell} |`,
    );
  }

  return lines.join('\n');
}
