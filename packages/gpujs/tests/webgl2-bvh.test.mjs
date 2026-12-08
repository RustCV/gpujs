import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGeometryBvh, raycastWebGl2Scene } from '../src/backends/webgl2/bvh.ts';
import {
  WebGl2SceneState,
  decodeWebGl2Commands,
} from '../src/backends/webgl2/command-decoder.ts';
import { CommandEncoder, Opcode } from '../src/core/command-encoder.ts';
import { BoxGeometry } from '../src/geometry/index.ts';

test('buildGeometryBvh and raycastWebGl2Scene return sorted world hits respecting layers and maxDistance', () => {
  const state = new WebGl2SceneState();
  const enc = new CommandEncoder();
  const box = BoxGeometry.create(2, 2, 2);
  const vertBytes = new Uint8Array(box.vertexData.buffer, box.vertexData.byteOffset, box.vertexData.byteLength);
  const idxBytes = new Uint8Array(box.indices.buffer, box.indices.byteOffset, box.indices.byteLength);

  enc.beginCommand(Opcode.CREATE_GEOMETRY, 12 + vertBytes.byteLength + idxBytes.byteLength);
  enc.writeU32(1);
  enc.writeU32(box.vertexCount);
  enc.writeU32(box.indices.length);
  enc.writeBytes(vertBytes);
  enc.writeBytes(idxBytes);

  // Near box (node 10) at z = -4 (layer 1), far box (node 11) at z = -10 (layer 2)
  for (const [id, z, layer] of [
    [10, -4, 1],
    [11, -10, 2],
  ]) {
    enc.beginCommand(Opcode.CREATE_NODE, 12);
    enc.writeU32(id);
    enc.writeU32(layer);
    enc.writeU32(1);
    enc.beginCommand(Opcode.SET_TRANSFORM_TRS, 44);
    enc.writeU32(id);
    enc.writeF32(0); enc.writeF32(0); enc.writeF32(z);
    enc.writeF32(0); enc.writeF32(0); enc.writeF32(0); enc.writeF32(1);
    enc.writeF32(1); enc.writeF32(1); enc.writeF32(1);
    enc.beginCommand(Opcode.ATTACH_MESH, 16);
    enc.writeU32(id);
    enc.writeU32(1);
    enc.writeU32(99);
    enc.writeU32(3);
  }

  decodeWebGl2Commands(state, enc.takeBytes());
  const geo = state.geometries.get(1);
  assert.ok(buildGeometryBvh(geo).nodes.length > 0);

  const hitsAll = raycastWebGl2Scene(state, 0, 0, 0, 0, 0, -1, 0xffff_ffff, Infinity, false);
  assert.equal(hitsAll.length, 2);
  assert.equal(hitsAll[0].nodeId, 10);
  assert.ok(Math.abs(hitsAll[0].distance - 3.0) < 1e-4);
  assert.ok(Math.abs(hitsAll[0].normal[2] - 1.0) < 1e-4);
  assert.equal(hitsAll[1].nodeId, 11);
  assert.ok(Math.abs(hitsAll[1].distance - 9.0) < 1e-4);

  // Layer mask filters to layer 2 only
  const hitsLayer2 = raycastWebGl2Scene(state, 0, 0, 0, 0, 0, -1, 2, Infinity, false);
  assert.equal(hitsLayer2.length, 1);
  assert.equal(hitsLayer2[0].nodeId, 11);

  // Max distance filters out far box
  const hitsClose = raycastWebGl2Scene(state, 0, 0, 0, 0, 0, -1, 0xffff_ffff, 5.0, false);
  assert.equal(hitsClose.length, 1);
  assert.equal(hitsClose[0].nodeId, 10);
});
