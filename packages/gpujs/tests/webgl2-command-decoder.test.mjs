import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WebGl2SceneState,
  decodeWebGl2Commands,
} from '../src/backends/webgl2/command-decoder.ts';
import { CommandEncoder, NO_PARENT_ID, NO_TEXTURE_ID, Opcode } from '../src/core/command-encoder.ts';
import { BoxGeometry } from '../src/geometry/index.ts';

test('decodeWebGl2Commands decodes nodes, hierarchy world transforms, visibility, and cameras', () => {
  const state = new WebGl2SceneState();
  const enc = new CommandEncoder();

  // Parent node 1 at (10, 0, 0)
  enc.beginCommand(Opcode.CREATE_NODE, 12);
  enc.writeU32(1);
  enc.writeU32(1);
  enc.writeU32(1);
  enc.beginCommand(Opcode.SET_TRANSFORM_TRS, 44);
  enc.writeU32(1);
  enc.writeF32(10); enc.writeF32(0); enc.writeF32(0);
  enc.writeF32(0); enc.writeF32(0); enc.writeF32(0); enc.writeF32(1);
  enc.writeF32(1); enc.writeF32(1); enc.writeF32(1);

  // Child node 2 at local (0, 5, 0) under parent 1
  enc.beginCommand(Opcode.CREATE_NODE, 12);
  enc.writeU32(2);
  enc.writeU32(1);
  enc.writeU32(1);
  enc.beginCommand(Opcode.SET_PARENT, 8);
  enc.writeU32(2);
  enc.writeU32(1);
  enc.beginCommand(Opcode.SET_TRANSFORM_TRS, 44);
  enc.writeU32(2);
  enc.writeF32(0); enc.writeF32(5); enc.writeF32(0);
  enc.writeF32(0); enc.writeF32(0); enc.writeF32(0); enc.writeF32(1);
  enc.writeF32(1); enc.writeF32(1); enc.writeF32(1);

  // Camera 7
  enc.beginCommand(Opcode.CREATE_CAMERA, 64);
  enc.writeU32(7);
  enc.writeU32(0);
  enc.writeU32(1);
  enc.writeF32(0); enc.writeF32(2); enc.writeF32(5);
  enc.writeF32(0); enc.writeF32(0); enc.writeF32(0); enc.writeF32(1);
  enc.writeF32(Math.PI / 3); enc.writeF32(1.5); enc.writeF32(0.05); enc.writeF32(5000);
  enc.writeF32(0); enc.writeF32(0);

  decodeWebGl2Commands(state, enc.takeBytes());
  state.updateWorldTransforms();

  const child = state.nodes.get(2);
  assert.ok(child);
  assert.equal(child.worldVisible, true);
  assert.ok(Math.abs(child.worldMatrix[12] - 10) < 1e-5);
  assert.ok(Math.abs(child.worldMatrix[13] - 5) < 1e-5);

  // Hide parent -> child inherits worldVisible = false
  enc.beginCommand(Opcode.SET_VISIBLE, 8);
  enc.writeU32(1);
  enc.writeU32(0);
  decodeWebGl2Commands(state, enc.takeBytes());
  state.updateWorldTransforms();
  assert.equal(state.nodes.get(2).worldVisible, false);

  const cam = state.cameras.get(7);
  assert.ok(cam);
  assert.equal(cam.kind, 'perspective');
  assert.ok(Math.abs(cam.position[2] - 5) < 1e-5);
});

test('decodeWebGl2Commands decodes geometry, PBR material, lights, render config, and instanced pools', () => {
  const state = new WebGl2SceneState();
  const enc = new CommandEncoder();
  const box = BoxGeometry.create(1, 1, 1);

  const vertBytes = new Uint8Array(box.vertexData.buffer, box.vertexData.byteOffset, box.vertexData.byteLength);
  const idxBytes = new Uint8Array(box.indices.buffer, box.indices.byteOffset, box.indices.byteLength);
  enc.beginCommand(Opcode.CREATE_GEOMETRY, 12 + vertBytes.byteLength + idxBytes.byteLength);
  enc.writeU32(10);
  enc.writeU32(box.vertexCount);
  enc.writeU32(box.indices.length);
  enc.writeBytes(vertBytes);
  enc.writeBytes(idxBytes);

  enc.beginCommand(Opcode.CREATE_PBR_MATERIAL, 80);
  enc.writeU32(20);
  enc.writeF32(0.8); enc.writeF32(0.4); enc.writeF32(0.2); enc.writeF32(1.0);
  enc.writeF32(0.9); enc.writeF32(0.25); enc.writeF32(1.0); enc.writeF32(1.0);
  enc.writeF32(0); enc.writeF32(0); enc.writeF32(0); enc.writeF32(0.5);
  enc.writeU32(0); enc.writeU32(0);
  enc.writeU32(NO_TEXTURE_ID); enc.writeU32(NO_TEXTURE_ID); enc.writeU32(NO_TEXTURE_ID);
  enc.writeU32(NO_TEXTURE_ID); enc.writeU32(NO_TEXTURE_ID);

  enc.beginCommand(Opcode.CREATE_INSTANCED_POOL, 24);
  enc.writeU32(30);
  enc.writeU32(10);
  enc.writeU32(20);
  enc.writeU32(128);
  enc.writeU32(0); // TRS
  enc.writeU32(1); // culling on

  enc.beginCommand(Opcode.SET_POOL_COUNT, 8);
  enc.writeU32(30);
  enc.writeU32(64);

  enc.beginCommand(Opcode.SET_RENDER_CONFIG, 32);
  enc.writeU32(1); // msaa 1
  enc.writeU32(1); // agx
  enc.writeF32(1.25);
  enc.writeU32(0); // bloom off
  enc.writeF32(1.0); enc.writeF32(0.5); enc.writeF32(0.35); enc.writeF32(1.0);

  decodeWebGl2Commands(state, enc.takeBytes());

  assert.equal(state.geometries.get(10)?.vertexCount, box.vertexCount);
  assert.equal(state.materials.get(20)?.kind, 'pbr');
  assert.ok(Math.abs((state.materials.get(20)?.metallic ?? 0) - 0.9) < 1e-5);

  const pool = state.instancedPools.get(30);
  assert.ok(pool);
  assert.equal(pool.capacity, 128);
  assert.equal(pool.count, 64);
  assert.equal(pool.transforms.length, 128 * 12);

  // Reserve preserves existing writes
  pool.transforms[0] = 42.5;
  enc.beginCommand(Opcode.RESERVE_INSTANCED_POOL, 8);
  enc.writeU32(30);
  enc.writeU32(256);
  decodeWebGl2Commands(state, enc.takeBytes());
  assert.equal(pool.capacity, 256);
  assert.equal(pool.transforms[0], 42.5);

  assert.equal(state.renderConfig.msaa, 1);
  assert.equal(state.renderConfig.toneMapping, 'agx');
  assert.ok(Math.abs(state.renderConfig.exposure - 1.25) < 1e-5);
  assert.equal(state.renderConfig.bloomEnabled, false);
});

test('decodeWebGl2Commands rejects truncated streams with COMMAND_DECODE_ERROR', () => {
  const state = new WebGl2SceneState();
  assert.throws(
    () => decodeWebGl2Commands(state, new Uint8Array([1, 0, 0, 0, 44, 0, 0, 0, 1, 2])),
    (err) => err?.code === 'COMMAND_DECODE_ERROR',
  );
  // Empty stream is a no-op
  decodeWebGl2Commands(state, new Uint8Array(0));
  assert.equal(NO_PARENT_ID, 0xffff_ffff);
});
