import {
  BasicMaterial,
  BoxGeometry,
  DirectionalLight,
  GpuJsError,
  Mesh,
  ObjectNode,
  PbrMaterial,
  PerspectiveCamera,
  PointLight,
  Scene,
  SphereGeometry,
  SpotLight,
  TorusGeometry,
  WebGPURenderer,
} from 'gpujs';

const HELMET_URL =
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb';

async function bootstrap() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const statsEl = document.getElementById('stats')!;
  const statusHint = document.getElementById('status-hint')!;
  const demoSelect = document.getElementById('demo-select') as HTMLSelectElement;
  const bgSelect = document.getElementById('bg-select') as HTMLSelectElement;
  const blurSlider = document.getElementById('blur-slider') as HTMLInputElement;
  const envSlider = document.getElementById('env-slider') as HTMLInputElement;
  const btnHelmet = document.getElementById('btn-helmet') as HTMLButtonElement;
  const btnFile = document.getElementById('btn-file') as HTMLButtonElement;
  const fileInput = document.getElementById('file-input') as HTMLInputElement;

  const renderer = await WebGPURenderer.create(canvas, { autoResize: true, maxDevicePixelRatio: 2 });
  renderer.onDeviceLost((err) => showError(err));

  // Build Demo 1 (PBR + IBL + Multi-Light + glTF)
  const pbrScene = new Scene();
  const pbrCamera = new PerspectiveCamera(45, canvas.width / canvas.height, 0.05, 50_000);
  pbrCamera.position.set(0, 0.3, 8.8);
  pbrCamera.lookAt([0, 0, 0]);

  pbrScene.add(
    new DirectionalLight({ direction: [0.6, 0.85, 0.5], color: [1.0, 0.96, 0.9], intensity: 2.2 }),
    new PointLight({ position: [-4.5, -2.5, 4.0], color: [0.25, 0.78, 1.0], intensity: 18, range: 18 }),
    new SpotLight({
      position: [4.5, 3.0, 5.0],
      direction: [-0.5, -0.35, -0.75],
      color: [1.0, 0.52, 0.28],
      intensity: 24,
      range: 22,
    }),
  );

  const pbrShowcaseGroup = new ObjectNode();
  const sphereGeo = SphereGeometry.create(0.55, 32, 24);
  for (let row = 0; row < 4; row++) {
    const metallic = row / 3;
    for (let col = 0; col < 5; col++) {
      const roughness = 0.08 + (col / 4) * 0.92;
      const mat = new PbrMaterial({
        baseColor: [0.92, 0.72, 0.34, 1.0],
        metallic,
        roughness,
      });
      const sphere = new Mesh(sphereGeo, mat);
      sphere.position.set((col - 2) * 1.45, (row - 1.5) * 1.45, 0);
      pbrShowcaseGroup.add(sphere);
    }
  }
  pbrScene.add(pbrShowcaseGroup);

  let loadedModel: ObjectNode | null = null;

  // Build Demo 0 (Week 1 Reverse-Z Hierarchy)
  const hierarchyScene = new Scene();
  const hierarchyCamera = new PerspectiveCamera(50, canvas.width / canvas.height, 0.05, 50_000);
  hierarchyCamera.position.set(0, 1.8, 5.5);
  hierarchyCamera.lookAt([0, 0, 0]);
  const rootCube = new Mesh(
    BoxGeometry.create(1.5, 1.5, 1.5),
    new BasicMaterial({ color: [0.24, 0.56, 0.96, 1.0] }),
  );
  const childOrbit = new Mesh(
    TorusGeometry.create(0.42, 0.14, 16, 32),
    new BasicMaterial({ color: [0.98, 0.44, 0.28, 1.0] }),
  );
  childOrbit.position.set(1.85, 0.35, 0);
  rootCube.add(childOrbit);
  hierarchyScene.add(rootCube);

  const applyEnvControls = () => {
    const blur = parseFloat(blurSlider.value);
    const envI = parseFloat(envSlider.value);
    const bgMode = bgSelect.value;
    const bg =
      bgMode === 'skybox'
        ? { type: 'skybox' as const, blur, intensity: 0.9 }
        : bgMode === 'transparent'
          ? ('transparent' as const)
          : ([0.06, 0.07, 0.1, 1.0] as [number, number, number, number]);
    pbrScene.background = bg;
    pbrScene.environmentIntensity = envI;
    hierarchyScene.background = bg;
  };
  bgSelect.addEventListener('change', applyEnvControls);
  blurSlider.addEventListener('input', applyEnvControls);
  envSlider.addEventListener('input', applyEnvControls);
  applyEnvControls();

  const loadGlbSource = async (source: string | ArrayBuffer, label: string) => {
    statusHint.textContent = `Loading ${label}...`;
    try {
      const root = await pbrScene.loadGLB(source);
      if (loadedModel) {
        pbrScene.remove(loadedModel);
        loadedModel.dispose();
      }
      pbrShowcaseGroup.visible = false;
      loadedModel = root;
      loadedModel.scale.set(2.0, 2.0, 2.0);
      pbrCamera.position.set(0, 0.2, 5.6);
      pbrCamera.lookAt([0, 0, 0]);
      demoSelect.value = 'pbr';
      statusHint.textContent = `Loaded ${label} (Rust glTF 2.0 + HDR IBL).`;
    } catch (err) {
      const e = GpuJsError.fromUnknown(err, 'ASSET_DECODE_ERROR');
      statusHint.textContent = `Load failed [${e.code}]: ${e.message}`;
    }
  };

  btnHelmet.addEventListener('click', () => void loadGlbSource(HELMET_URL, 'DamagedHelmet.glb'));
  btnFile.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith('.hdr')) {
      statusHint.textContent = `Generating Compute HDR IBL for ${file.name}...`;
      await pbrScene.setEnvironmentHDR(buf);
      statusHint.textContent = `HDR IBL ready: ${file.name}`;
    } else {
      await loadGlbSource(buf, file.name);
    }
  });

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith('.hdr')) {
      await pbrScene.setEnvironmentHDR(buf);
      statusHint.textContent = `HDR IBL ready: ${file.name}`;
    } else if (file.name.toLowerCase().endsWith('.glb')) {
      await loadGlbSource(buf, file.name);
    }
  });

  let frames = 0;
  let fpsTimer = 0;

  renderer.setAnimationLoop((dt, elapsed) => {
    if (demoSelect.value === 'pbr') {
      pbrScene.environmentRotation = elapsed * 0.18;
      if (loadedModel) {
        loadedModel.rotation.y = elapsed * 0.55;
      } else {
        pbrShowcaseGroup.rotation.y = Math.sin(elapsed * 0.4) * 0.25;
      }
      renderer.render(pbrScene, pbrCamera);
    } else {
      rootCube.rotation.set(elapsed * 0.45, elapsed * 0.85, 0);
      childOrbit.rotation.x = elapsed * 1.5;
      renderer.render(hierarchyScene, hierarchyCamera);
    }

    frames++;
    fpsTimer += dt;
    if (fpsTimer >= 0.5) {
      const fps = Math.round(frames / fpsTimer);
      frames = 0;
      fpsTimer = 0;
      statsEl.textContent = `${fps} FPS · ${renderer.pixelWidth}×${renderer.pixelHeight}px · WebGPU PBR`;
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
