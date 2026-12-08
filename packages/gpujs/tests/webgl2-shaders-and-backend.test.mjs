import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildBasicShaderSources,
  buildBloomBlurShaderSources,
  buildBloomPrefilterShaderSources,
  buildPbrShaderSources,
  buildPickingShaderSources,
  buildShadowShaderSources,
  buildSkyboxShaderSources,
  buildToneMapShaderSources,
} from '../src/backends/webgl2/shaders.ts';
import { createWebGl2Backend } from '../src/backends/webgl2/index.ts';
import { GpuJsError } from '../src/errors.ts';

test('all GLSL ES 3.00 shader builders emit valid #version 300 es headers and precision qualifiers', () => {
  const bundles = [
    buildBasicShaderSources(false),
    buildBasicShaderSources(true),
    buildPbrShaderSources(false),
    buildPbrShaderSources(true),
    buildShadowShaderSources(false),
    buildShadowShaderSources(true),
    buildSkyboxShaderSources(),
    buildBloomPrefilterShaderSources(),
    buildBloomBlurShaderSources(),
    buildToneMapShaderSources(),
    buildPickingShaderSources(false),
    buildPickingShaderSources(true),
  ];

  for (const s of bundles) {
    assert.ok(s.vert.startsWith('#version 300 es\n'), 'Vertex shader must start with #version 300 es');
    assert.ok(s.frag.startsWith('#version 300 es\n'), 'Fragment shader must start with #version 300 es');
    assert.ok(s.frag.includes('precision highp float;'), 'Fragment shader must declare highp float');
  }
  assert.ok(buildPbrShaderSources(true).vert.includes('a_instCol0'), 'Instanced PBR must read instance matrix attrs');
  assert.ok(buildToneMapShaderSources().frag.includes('u_toneMode'), 'ToneMap shader must support ACES/AgX/None');
});

test('createWebGl2Backend rejects with GpuJsError when canvas cannot create a webgl2 context', async () => {
  const fakeCanvas = {
    getContext() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  await assert.rejects(
    () => createWebGl2Backend(fakeCanvas, 800, 600, () => {}),
    (err) => err instanceof GpuJsError && err.code === 'WEBGPU_UNAVAILABLE',
  );
});
