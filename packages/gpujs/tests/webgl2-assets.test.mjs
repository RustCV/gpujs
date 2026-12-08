import assert from 'node:assert/strict';
import test from 'node:test';

import { parseGlbContainer } from '../src/backends/webgl2/glb-loader.ts';
import { decodeRadianceHdr } from '../src/backends/webgl2/hdr-loader.ts';

function buildMinimalGlb() {
  // Single triangle in BIN chunk
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 0]); // padded to 4B
  const binBuf = new Uint8Array(positions.byteLength + indices.byteLength);
  binBuf.set(new Uint8Array(positions.buffer), 0);
  binBuf.set(new Uint8Array(indices.buffer), positions.byteLength);

  const gltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'TriNode', mesh: 0, translation: [1, 2, 3] }],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorFactor: [0.9, 0.3, 0.1, 1.0],
          metallicFactor: 0.7,
          roughnessFactor: 0.3,
        },
      },
    ],
    meshes: [
      {
        name: 'TriMesh',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }],
      },
    ],
    buffers: [{ byteLength: binBuf.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltfJson));
  const jsonPadLen = (jsonRaw.byteLength + 3) & ~3;
  const binPadLen = (binBuf.byteLength + 3) & ~3;
  const totalLen = 12 + 8 + jsonPadLen + 8 + binPadLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonPadLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonPadLen; i++) out[20 + i] = 0x20;
  const binHeaderOff = 20 + jsonPadLen;
  dv.setUint32(binHeaderOff, binPadLen, true);
  dv.setUint32(binHeaderOff + 4, 0x004e4942, true); // BIN
  out.set(binBuf, binHeaderOff + 8);
  return out;
}

test('decodeRadianceHdr decodes uncompressed Radiance .hdr and rejects malformed inputs', () => {
  const header = new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n');
  // 2 pixels: RGBE (128, 64, 32, 129) -> scale = 2^(129-128)/256 = 2/256 = 1/128 => (1.0, 0.5, 0.25)
  const pixels = new Uint8Array([128, 64, 32, 129, 0, 0, 0, 0]);
  const bytes = new Uint8Array(header.length + pixels.length);
  bytes.set(header, 0);
  bytes.set(pixels, header.length);

  const img = decodeRadianceHdr(bytes);
  assert.equal(img.width, 2);
  assert.equal(img.height, 1);
  assert.ok(Math.abs(img.rgba[0] - 1.0) < 0.02);
  assert.ok(Math.abs(img.rgba[1] - 0.5) < 0.02);
  assert.ok(Math.abs(img.rgba[2] - 0.25) < 0.02);
  assert.equal(img.rgba[3], 1.0);
  assert.equal(img.rgba[4], 0);

  assert.throws(() => decodeRadianceHdr(new Uint8Array([1, 2, 3])), (e) => e?.code === 'ASSET_DECODE_ERROR');
});

test('parseGlbContainer extracts hierarchy, interleaved geometry, and PBR material from valid .glb', () => {
  const glb = buildMinimalGlb();
  const parsed = parseGlbContainer(glb);
  assert.equal(parsed.nodes.length, 1);
  assert.equal(parsed.nodes[0].name, 'TriNode');
  assert.deepEqual(parsed.nodes[0].translation, [1, 2, 3]);
  assert.equal(parsed.meshes.length, 1);
  assert.equal(parsed.meshes[0].primitives[0].vertexCount, 3);
  assert.equal(parsed.meshes[0].primitives[0].indices.length, 3);
  assert.ok(Math.abs(parsed.materials[0].metallic - 0.7) < 1e-5);

  assert.throws(() => parseGlbContainer(new Uint8Array([0, 1, 2, 3])), (e) => e?.code === 'ASSET_DECODE_ERROR');
});
