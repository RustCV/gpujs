import assert from 'node:assert/strict';
import test from 'node:test';

import {
  composeTRS,
  extractFrustumPlanesGL,
  invertMat4,
  lookAtRH,
  mulMat4,
  normalMat3FromMat4,
  orthoGL,
  perspectiveGL,
  rayIntersectTriangle,
  sphereInFrustum,
  transformPointMat4,
} from '../src/backends/webgl2/math.ts';

test('perspectiveGL maps near to -1 and far to +1 in WebGL2 clip space (right-handed -Z forward)', () => {
  const proj = perspectiveGL(Math.PI / 2, 1.0, 0.1, 100.0);
  const nearClip = transformPointMat4(proj, 0, 0, -0.1);
  const farClip = transformPointMat4(proj, 0, 0, -100.0);
  assert.ok(Math.abs(nearClip[2] - -1.0) < 1e-4, `Expected near z=-1, got ${nearClip[2]}`);
  assert.ok(Math.abs(farClip[2] - 1.0) < 1e-4, `Expected far z=+1, got ${farClip[2]}`);
});

test('orthoGL maps left/right/bottom/top/near/far into [-1, 1] cube', () => {
  const proj = orthoGL(-10, 10, -5, 5, 1, 51);
  const nearCenter = transformPointMat4(proj, 0, 0, -1);
  const farCorner = transformPointMat4(proj, 10, 5, -51);
  assert.ok(Math.abs(nearCenter[2] - -1) < 1e-5);
  assert.ok(Math.abs(farCorner[0] - 1) < 1e-5);
  assert.ok(Math.abs(farCorner[1] - 1) < 1e-5);
  assert.ok(Math.abs(farCorner[2] - 1) < 1e-5);
});

test('composeTRS, mulMat4, invertMat4, and normalMat3FromMat4 handle non-uniform scale & rotation', () => {
  const m = composeTRS(3, -2, 5, 0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4), 2, 4, 2);
  const inv = invertMat4(m);
  assert.ok(inv, 'Matrix should be invertible');
  const id = mulMat4(m, inv);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const expected = r === c ? 1 : 0;
      assert.ok(Math.abs(id[c * 4 + r] - expected) < 1e-4);
    }
  }
  const n3 = normalMat3FromMat4(m);
  // Up vector (0, 1, 0) transformed by normal matrix should remain parallel to +Y with 1/4 magnitude
  assert.ok(Math.abs(n3[3]) < 1e-4 && Math.abs(n3[4] - 0.25) < 1e-4 && Math.abs(n3[5]) < 1e-4);
});

test('extractFrustumPlanesGL and sphereInFrustum cull spheres outside the camera view', () => {
  const view = lookAtRH([0, 0, 5], [0, 0, 0], [0, 1, 0]);
  const proj = perspectiveGL(Math.PI / 3, 1.0, 0.1, 50.0);
  const vp = mulMat4(proj, view);
  const planes = extractFrustumPlanesGL(vp);

  assert.equal(sphereInFrustum(planes, 0, 0, 0, 0.5), true);
  assert.equal(sphereInFrustum(planes, 0, 0, 20, 0.5), false, 'Behind camera must be culled');
  assert.equal(sphereInFrustum(planes, 100, 0, 0, 1.0), false, 'Far right must be culled');
  assert.equal(sphereInFrustum(planes, 0, 0, -100, 1.0), false, 'Beyond far plane must be culled');
});

test('rayIntersectTriangle computes exact distance and barycentric hit', () => {
  const hit = rayIntersectTriangle(
    [0.25, 0.25, 2],
    [0, 0, -1],
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  );
  assert.ok(hit);
  assert.ok(Math.abs(hit.t - 2.0) < 1e-5);
  assert.ok(Math.abs(hit.u - 0.25) < 1e-5);
  assert.ok(Math.abs(hit.v - 0.25) < 1e-5);

  const miss = rayIntersectTriangle([2, 2, 2], [0, 0, -1], [0, 0, 0], [1, 0, 0], [0, 1, 0]);
  assert.equal(miss, null);
});
