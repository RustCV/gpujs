import assert from 'node:assert/strict';
import test from 'node:test';

import {
  probeWebGpuAvailability,
  selectAndCreateBackend,
} from '../src/backends/selector.ts';
import { GpuJsError } from '../src/errors.ts';
import { CustomShaderMaterial } from '../src/material/custom-shader-material.ts';

function makeFakeBackend(kind) {
  return {
    kind,
    submitCommands() {},
    uploadTextureRgba() {},
    loadHdrEnvironment() {},
    loadGlbBytes() {
      return { rootClientId: 1, nextClientId: 2, nodes: [] };
    },
    getFrameStats() {
      return { totalInstances: 0, visibleInstances: 0, culledRatio: 0, drawCalls: 0 };
    },
    raycastSync() {
      return [];
    },
    async pickAsync() {
      return null;
    },
    async pickRectAsync() {
      return [];
    },
    async createCustomMaterialAsync() {},
    getPoolTransformsView() {
      return new Float32Array(0);
    },
    getPoolColorsView() {
      return new Float32Array(0);
    },
    getPoolUserDataView() {
      return new Float32Array(0);
    },
    getPoolFlagsView() {
      return new Uint32Array(0);
    },
    resize() {},
    render() {},
    dispose() {},
  };
}

test('probeWebGpuAvailability retries unconstrained requestAdapter when high-performance returns null', async () => {
  const calls = [];
  const fakeNav = {
    gpu: {
      async requestAdapter(opts) {
        calls.push(opts ?? null);
        if (opts && opts.powerPreference === 'high-performance') {
          return null;
        }
        return { name: 'mobile-low-power' };
      },
    },
  };
  const res = await probeWebGpuAvailability(fakeNav);
  assert.equal(res.available, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { powerPreference: 'high-performance' });
  assert.deepEqual(calls[1], {});
});

test('probeWebGpuAvailability distinguishes WEBGPU_UNAVAILABLE vs ADAPTER_NOT_FOUND', async () => {
  const missing = await probeWebGpuAvailability({});
  assert.equal(missing.available, false);
  assert.equal(missing.errorCode, 'WEBGPU_UNAVAILABLE');

  const noAdapter = await probeWebGpuAvailability({
    gpu: {
      async requestAdapter() {
        return null;
      },
    },
  });
  assert.equal(noAdapter.available, false);
  assert.equal(noAdapter.errorCode, 'ADAPTER_NOT_FOUND');
});

test('selectAndCreateBackend skips WebGPU WASM and falls back to WebGL2 by default when WebGPU is missing', async () => {
  let webgpuCalled = 0;
  let webgl2Called = 0;

  const backend = await selectAndCreateBackend({
    preference: 'auto',
    fallback: 'webgl2',
    navigatorObj: {},
    createWebGpu: async () => {
      webgpuCalled++;
      return makeFakeBackend('webgpu');
    },
    createWebGl2: async () => {
      webgl2Called++;
      return makeFakeBackend('webgl2');
    },
  });

  assert.equal(backend.kind, 'webgl2');
  assert.equal(webgpuCalled, 0, 'WebGPU WASM loader MUST NOT be invoked when probe fails');
  assert.equal(webgl2Called, 1);
});

test('selectAndCreateBackend skips WebGPU WASM and falls back to WebGL2 when requestAdapter returns null', async () => {
  let webgpuCalled = 0;
  let webgl2Called = 0;

  const backend = await selectAndCreateBackend({
    preference: 'auto',
    fallback: 'webgl2',
    navigatorObj: {
      gpu: {
        async requestAdapter() {
          return null;
        },
      },
    },
    createWebGpu: async () => {
      webgpuCalled++;
      return makeFakeBackend('webgpu');
    },
    createWebGl2: async () => {
      webgl2Called++;
      return makeFakeBackend('webgl2');
    },
  });

  assert.equal(backend.kind, 'webgl2');
  assert.equal(webgpuCalled, 0);
  assert.equal(webgl2Called, 1);
});

test('selectAndCreateBackend throws structured GpuJsError and never loads WebGL2 when fallback is none', async () => {
  let webgl2Called = 0;

  await assert.rejects(
    () =>
      selectAndCreateBackend({
        preference: 'auto',
        fallback: 'none',
        navigatorObj: {},
        createWebGpu: async () => makeFakeBackend('webgpu'),
        createWebGl2: async () => {
          webgl2Called++;
          return makeFakeBackend('webgl2');
        },
      }),
    (err) => err instanceof GpuJsError && err.code === 'WEBGPU_UNAVAILABLE',
  );
  assert.equal(webgl2Called, 0);

  await assert.rejects(
    () =>
      selectAndCreateBackend({
        preference: 'webgpu',
        fallback: 'webgl2',
        navigatorObj: {
          gpu: {
            async requestAdapter() {
              return null;
            },
          },
        },
        createWebGpu: async () => makeFakeBackend('webgpu'),
        createWebGl2: async () => {
          webgl2Called++;
          return makeFakeBackend('webgl2');
        },
      }),
    (err) => err instanceof GpuJsError && err.code === 'ADAPTER_NOT_FOUND',
  );
  assert.equal(webgl2Called, 0);
});

test('selectAndCreateBackend never loads WebGL2 when WebGPU succeeds, and supports explicit backend=webgl2', async () => {
  let webgl2Called = 0;
  const gpuBackend = await selectAndCreateBackend({
    preference: 'auto',
    fallback: 'webgl2',
    navigatorObj: {
      gpu: {
        async requestAdapter() {
          return { name: 'apple-gpu' };
        },
      },
    },
    createWebGpu: async () => makeFakeBackend('webgpu'),
    createWebGl2: async () => {
      webgl2Called++;
      return makeFakeBackend('webgl2');
    },
  });
  assert.equal(gpuBackend.kind, 'webgpu');
  assert.equal(webgl2Called, 0);

  let webgpuCalled = 0;
  const glBackend = await selectAndCreateBackend({
    preference: 'webgl2',
    fallback: 'none',
    navigatorObj: {
      gpu: {
        async requestAdapter() {
          return { name: 'apple-gpu' };
        },
      },
    },
    createWebGpu: async () => {
      webgpuCalled++;
      return makeFakeBackend('webgpu');
    },
    createWebGl2: async () => makeFakeBackend('webgl2'),
  });
  assert.equal(glBackend.kind, 'webgl2');
  assert.equal(webgpuCalled, 0);
});

test('CustomShaderMaterial preserves optional vertexGlsl and fragmentGlsl overrides', () => {
  const mat = new CustomShaderMaterial({
    mode: 'raw',
    vertexWgsl: '@vertex fn vs_main() {}',
    fragmentWgsl: '@fragment fn fs_main() {}',
    vertexGlsl: '#version 300 es\nvoid main() {}',
    fragmentGlsl: '#version 300 es\nvoid main() {}',
  });
  assert.equal(mat.vertexGlsl, '#version 300 es\nvoid main() {}');
  assert.equal(mat.fragmentGlsl, '#version 300 es\nvoid main() {}');

  const wgslOnly = new CustomShaderMaterial({ mode: 'pbr-hook', vertexHookWgsl: '' });
  assert.equal(wgslOnly.vertexGlsl, undefined);
  assert.equal(wgslOnly.fragmentGlsl, undefined);
});
