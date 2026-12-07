import { type Camera } from '../scene/index.js';

/** Configuration options for {@link OrbitControls}. */
export interface OrbitControlsOptions {
  /** Initial orbit pivot point in world space (default `[0, 0, 0]`). */
  target?: [number, number, number];
  /** Smooth exponential inertia damping (default `true`). */
  enableDamping?: boolean;
  /** Exponential damping responsiveness factor (default `8.0`). */
  dampingFactor?: number;
  /** Orbit angular speed multiplier (default `1.0`). */
  rotateSpeed?: number;
  /** Pan translation speed multiplier (default `1.0`). */
  panSpeed?: number;
  /** Wheel / pinch zoom speed multiplier (default `1.0`). */
  zoomSpeed?: number;
  /** Minimum distance from camera to target (default `0.5`). */
  minDistance?: number;
  /** Maximum distance from camera to target (default `500.0`). */
  maxDistance?: number;
  /** Minimum polar angle from +Y zenith in radians (default `0.05`). */
  minPolarAngle?: number;
  /** Maximum polar angle from +Y zenith in radians (default `Math.PI - 0.05`). */
  maxPolarAngle?: number;
  /** Disable orbit/pan/zoom input without disposing listeners (default `true`). */
  enabled?: boolean;
}

/**
 * Zero-dependency damped orbital camera controller (`FR-005`).
 *
 * Supports:
 * - **Left-drag**: Spherical orbit around {@link target}
 * - **Right-drag / Middle-drag / Shift+Left-drag**: Screen-plane pan
 * - **Mouse wheel**: Exponential zoom toward target
 * - **Touch**: Single-finger orbit, two-finger pinch-zoom & pan
 *
 * Call {@link update}(dt) inside your animation loop and {@link dispose}() when unmounting to
 * remove all DOM event listeners cleanly.
 */
export class OrbitControls {
  private readonly camera: Camera;
  private readonly domElement: HTMLElement;

  public enabled: boolean;
  public enableDamping: boolean;
  public dampingFactor: number;
  public rotateSpeed: number;
  public panSpeed: number;
  public zoomSpeed: number;
  public minDistance: number;
  public maxDistance: number;
  public minPolarAngle: number;
  public maxPolarAngle: number;

  /** Current smoothed world-space target pivot `[x, y, z]`. */
  public readonly target: [number, number, number];
  private targetGoal: [number, number, number];

  // Spherical coordinates relative to target: radius `r`, polar `phi` (from +Y), azimuth `theta`.
  private radius = 5;
  private phi = Math.PI * 0.4;
  private theta = 0;

  private radiusGoal = 5;
  private phiGoal = Math.PI * 0.4;
  private thetaGoal = 0;

  private readonly activePointers = new Map<number, { x: number; y: number; button: number }>();
  private dragMode: 'none' | 'orbit' | 'pan' = 'none';
  private lastX = 0;
  private lastY = 0;
  private lastPinchDist = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private disposed = false;

  constructor(camera: Camera, domElement: HTMLElement, options: OrbitControlsOptions = {}) {
    this.camera = camera;
    this.domElement = domElement;

    this.enabled = options.enabled ?? true;
    this.enableDamping = options.enableDamping ?? true;
    this.dampingFactor = options.dampingFactor ?? 8.0;
    this.rotateSpeed = options.rotateSpeed ?? 1.0;
    this.panSpeed = options.panSpeed ?? 1.0;
    this.zoomSpeed = options.zoomSpeed ?? 1.0;
    this.minDistance = options.minDistance ?? 0.5;
    this.maxDistance = options.maxDistance ?? 500.0;
    this.minPolarAngle = options.minPolarAngle ?? 0.05;
    this.maxPolarAngle = options.maxPolarAngle ?? Math.PI - 0.05;

    const t = options.target ?? [0, 0, 0];
    this.target = [t[0], t[1], t[2]];
    this.targetGoal = [t[0], t[1], t[2]];

    this.syncFromCamera();

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  /** Synchronizes internal spherical coordinates from the camera's current world position. */
  syncFromCamera(): void {
    const dx = this.camera.position.x - this.target[0];
    const dy = this.camera.position.y - this.target[1];
    const dz = this.camera.position.z - this.target[2];
    const r = Math.hypot(dx, dy, dz);
    this.radius = Math.max(this.minDistance, Math.min(this.maxDistance, r || 5));
    this.phi = Math.max(
      this.minPolarAngle,
      Math.min(this.maxPolarAngle, Math.acos(Math.max(-1, Math.min(1, dy / this.radius)))),
    );
    this.theta = Math.atan2(dx, dz);

    this.radiusGoal = this.radius;
    this.phiGoal = this.phi;
    this.thetaGoal = this.theta;
    this.targetGoal = [this.target[0], this.target[1], this.target[2]];
  }

  /** Smoothly moves the orbit focus pivot to `(x, y, z)`. */
  setTarget(x: number, y: number, z: number): void {
    this.targetGoal[0] = x;
    this.targetGoal[1] = y;
    this.targetGoal[2] = z;
    if (!this.enableDamping) {
      this.target[0] = x;
      this.target[1] = y;
      this.target[2] = z;
      this.applyToCamera();
    }
  }

  /** Advances exponential damping by `dt` seconds and updates the camera pose. */
  update(dt: number): void {
    if (this.disposed) return;
    if (this.enableDamping) {
      const alpha = 1 - Math.exp(-this.dampingFactor * Math.max(dt, 0));
      this.radius += (this.radiusGoal - this.radius) * alpha;
      this.phi += (this.phiGoal - this.phi) * alpha;
      this.theta += (this.thetaGoal - this.theta) * alpha;
      this.target[0] += (this.targetGoal[0] - this.target[0]) * alpha;
      this.target[1] += (this.targetGoal[1] - this.target[1]) * alpha;
      this.target[2] += (this.targetGoal[2] - this.target[2]) * alpha;
    } else {
      this.radius = this.radiusGoal;
      this.phi = this.phiGoal;
      this.theta = this.thetaGoal;
      this.target[0] = this.targetGoal[0];
      this.target[1] = this.targetGoal[1];
      this.target[2] = this.targetGoal[2];
    }
    this.applyToCamera();
  }

  private applyToCamera(): void {
    const sinPhi = Math.sin(this.phi);
    const x = this.target[0] + this.radius * sinPhi * Math.sin(this.theta);
    const y = this.target[1] + this.radius * Math.cos(this.phi);
    const z = this.target[2] + this.radius * sinPhi * Math.cos(this.theta);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(this.target);
  }

  private panByPixels(dx: number, dy: number): void {
    const rect = this.domElement.getBoundingClientRect();
    const h = Math.max(rect.height, 1);
    const scale = (2 * this.radiusGoal * this.panSpeed) / h;

    // Right and Up basis vectors perpendicular to the view ray.
    const sinTheta = Math.sin(this.thetaGoal);
    const cosTheta = Math.cos(this.thetaGoal);
    const cosPhi = Math.cos(this.phiGoal);
    const sinPhi = Math.sin(this.phiGoal);

    const rightX = cosTheta;
    const rightZ = -sinTheta;

    const upX = -cosPhi * sinTheta;
    const upY = sinPhi;
    const upZ = -cosPhi * cosTheta;

    this.targetGoal[0] += (-dx * rightX + dy * upX) * scale;
    this.targetGoal[1] += dy * upY * scale;
    this.targetGoal[2] += (-dx * rightZ + dy * upZ) * scale;
  }

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.enabled) e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    // Allow Shift+Left-drag to be reserved by external marquee tools when needed unless user drags right/middle.
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });

    if (this.activePointers.size === 2) {
      const pts = [...this.activePointers.values()];
      this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      this.lastPinchMidX = 0.5 * (pts[0].x + pts[1].x);
      this.lastPinchMidY = 0.5 * (pts[0].y + pts[1].y);
      this.dragMode = 'none';
      return;
    }

    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey)) {
      this.dragMode = 'pan';
    } else if (e.button === 0) {
      this.dragMode = 'orbit';
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.enabled || !this.activePointers.has(e.pointerId)) return;
    const prev = this.activePointers.get(e.pointerId)!;
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: prev.button });

    if (this.activePointers.size === 2) {
      const pts = [...this.activePointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = 0.5 * (pts[0].x + pts[1].x);
      const midY = 0.5 * (pts[0].y + pts[1].y);

      if (this.lastPinchDist > 1) {
        const ratio = this.lastPinchDist / Math.max(dist, 1);
        this.radiusGoal = Math.max(
          this.minDistance,
          Math.min(this.maxDistance, this.radiusGoal * Math.pow(ratio, this.zoomSpeed)),
        );
      }
      this.panByPixels(midX - this.lastPinchMidX, midY - this.lastPinchMidY);
      this.lastPinchDist = dist;
      this.lastPinchMidX = midX;
      this.lastPinchMidY = midY;
      return;
    }

    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.dragMode === 'orbit') {
      const rect = this.domElement.getBoundingClientRect();
      const h = Math.max(rect.height, 1);
      this.thetaGoal -= (2 * Math.PI * dx * this.rotateSpeed) / h;
      this.phiGoal = Math.max(
        this.minPolarAngle,
        Math.min(this.maxPolarAngle, this.phiGoal - (2 * Math.PI * dy * this.rotateSpeed) / h),
      );
    } else if (this.dragMode === 'pan') {
      this.panByPixels(dx, dy);
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size === 0) {
      this.dragMode = 'none';
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    const factor = Math.pow(0.95, (-e.deltaY / 100) * this.zoomSpeed);
    this.radiusGoal = Math.max(
      this.minDistance,
      Math.min(this.maxDistance, this.radiusGoal * factor),
    );
  };

  /** Removes all attached DOM event listeners cleanly. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activePointers.clear();
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }
}
