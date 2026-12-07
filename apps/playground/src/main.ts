import {
  BasicMaterial,
  BoxGeometry,
  GpuJsError,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  TorusGeometry,
  WebGPURenderer,
} from 'gpujs';

async function bootstrap() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const statsEl = document.getElementById('stats')!;
  const toggleVisible = document.getElementById('toggle-visible') as HTMLInputElement;
  const toggleLayer2 = document.getElementById('toggle-layer2') as HTMLInputElement;
  const toggleOrtho = document.getElementById('toggle-ortho') as HTMLInputElement;

  const renderer = await WebGPURenderer.create(canvas, { autoResize: true, maxDevicePixelRatio: 2 });
  renderer.onDeviceLost((err) => {
    showError(err);
  });

  const scene = new Scene();
  scene.background = [0.06, 0.07, 0.1, 1.0];

  const perspCam = new PerspectiveCamera(50, canvas.width / canvas.height, 0.05, 50_000);
  perspCam.position.set(0, 1.8, 5.5);
  perspCam.lookAt([0, 0, 0]);

  const orthoCam = new OrthographicCamera(-3.2, 3.2, 3.2, -3.2, 0.1, 100);
  orthoCam.position.set(0, 1.8, 5.5);
  orthoCam.lookAt([0, 0, 0]);

  const boxGeo = BoxGeometry.create(1.5, 1.5, 1.5);
  const sphereGeo = SphereGeometry.create(0.42, 24, 16);
  const torusGeo = TorusGeometry.create(2.2, 0.08, 16, 48);

  const cobaltMat = new BasicMaterial({ color: [0.24, 0.56, 0.96, 1.0] });
  const coralMat = new BasicMaterial({ color: [0.98, 0.44, 0.28, 1.0] });
  const emeraldMat = new BasicMaterial({ color: [0.2, 0.84, 0.56, 1.0] });

  // 3-level hierarchy test (AC-002)
  const rootCube = new Mesh(boxGeo, cobaltMat);
  const childOrbit = new Mesh(sphereGeo, coralMat);
  childOrbit.position.set(1.75, 0.35, 0);
  rootCube.add(childOrbit);
  scene.add(rootCube);

  // Layer-2 ring test (AC-003)
  const layer2Ring = new Mesh(torusGeo, emeraldMat);
  layer2Ring.layers = 0b10;
  layer2Ring.rotation.x = Math.PI * 0.35;
  scene.add(layer2Ring);

  toggleVisible.addEventListener('change', () => {
    rootCube.visible = toggleVisible.checked;
  });

  const updateLayers = () => {
    const mask = toggleLayer2.checked ? 0b11 : 0b01;
    perspCam.layers = mask;
    orthoCam.layers = mask;
  };
  toggleLayer2.addEventListener('change', updateLayers);
  updateLayers();

  let frames = 0;
  let fpsTimer = 0;
  let fps = 0;

  renderer.setAnimationLoop((dt, elapsed) => {
    rootCube.rotation.set(elapsed * 0.45, elapsed * 0.85, 0);
    childOrbit.rotation.y = elapsed * 1.6;
    layer2Ring.rotation.z = elapsed * 0.35;

    const aspect = renderer.pixelWidth / Math.max(renderer.pixelHeight, 1);
    const orthoHalfH = 2.8;
    orthoCam.setBounds(-orthoHalfH * aspect, orthoHalfH * aspect, orthoHalfH, -orthoHalfH);

    const activeCam = toggleOrtho.checked ? orthoCam : perspCam;
    renderer.render(scene, activeCam);

    frames++;
    fpsTimer += dt;
    if (fpsTimer >= 0.5) {
      fps = Math.round(frames / fpsTimer);
      frames = 0;
      fpsTimer = 0;
      statsEl.textContent = `${fps} FPS · ${renderer.pixelWidth}×${renderer.pixelHeight}px · Reverse-Z`;
    }
  });
}

function showError(err: unknown) {
  const banner = document.getElementById('error-banner')!;
  const msgEl = document.getElementById('error-message')!;
  const codeEl = document.getElementById('error-code')!;
  const gpuErr = GpuJsError.fromUnknown(err, 'WEBGPU_UNAVAILABLE');
  msgEl.textContent = gpuErr.message;
  codeEl.textContent = `Error Code: ${gpuErr.code}`;
  banner.style.display = 'flex';
}

bootstrap().catch(showError);
