/**
 * Mutable 3D Cartesian vector with optional reactive change notification.
 *
 * When owned by an {@link ObjectNode}, {@link Camera}, or {@link Light}, mutating
 * any component (`x`, `y`, `z`, `set()`, `copy()`) automatically fires `onChange` so
 * the renderer marks only modified transforms/lights dirty without requiring manual
 * `updateMatrix()` calls.
 */
export class Vec3 {
  private _x: number;
  private _y: number;
  private _z: number;
  private onChange?: () => void;

  /**
   * Creates a 3D vector.
   *
   * @param x - Initial X component (default `0`).
   * @param y - Initial Y component (default `0`).
   * @param z - Initial Z component (default `0`).
   * @param onChange - Optional dirty-tracking callback invoked on mutations.
   */
  constructor(x = 0, y = 0, z = 0, onChange?: () => void) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange = onChange;
  }

  /** X component. Setting a distinct value triggers the dirty callback. */
  get x(): number {
    return this._x;
  }
  set x(v: number) {
    if (this._x !== v) {
      this._x = v;
      this.onChange?.();
    }
  }

  /** Y component. Setting a distinct value triggers the dirty callback. */
  get y(): number {
    return this._y;
  }
  set y(v: number) {
    if (this._y !== v) {
      this._y = v;
      this.onChange?.();
    }
  }

  /** Z component. Setting a distinct value triggers the dirty callback. */
  get z(): number {
    return this._z;
  }
  set z(v: number) {
    if (this._z !== v) {
      this._z = v;
      this.onChange?.();
    }
  }

  /**
   * Sets all three components in a single call, firing `onChange` once.
   *
   * @param x - New X component.
   * @param y - New Y component.
   * @param z - New Z component.
   * @returns `this` for chaining.
   */
  set(x: number, y: number, z: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange?.();
    return this;
  }

  /**
   * Copies `(x, y, z)` from another vector into this vector.
   *
   * @param other - Source vector.
   * @returns `this` for chaining.
   */
  copy(other: Vec3): this {
    return this.set(other._x, other._y, other._z);
  }
}

/**
 * Unit quaternion `(x, y, z, w)` representing 3D orientation in a right-handed
 * Y-up coordinate system (`-Z` forward).
 */
export class Quat {
  /** Imaginary `i` component. */
  public x: number;
  /** Imaginary `j` component. */
  public y: number;
  /** Imaginary `k` component. */
  public z: number;
  /** Real scalar component (`1` for identity). */
  public w: number;
  private onChange?: () => void;

  /**
   * Creates a quaternion (defaults to the identity rotation `(0, 0, 0, 1)`).
   *
   * @param x - X component (default `0`).
   * @param y - Y component (default `0`).
   * @param z - Z component (default `0`).
   * @param w - W component (default `1`).
   * @param onChange - Optional dirty-tracking callback invoked on mutations.
   */
  constructor(x = 0, y = 0, z = 0, w = 1, onChange?: () => void) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    this.onChange = onChange;
  }

  /**
   * Sets all four quaternion components, re-normalizes to unit length, and notifies listeners.
   *
   * @param x - X component.
   * @param y - Y component.
   * @param z - Z component.
   * @param w - W component.
   * @returns `this` for chaining.
   */
  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    this.normalize();
    this.onChange?.();
    return this;
  }

  /**
   * Normalizes this quaternion to unit length.
   * Falls back to the identity quaternion `(0, 0, 0, 1)` if the norm is near zero.
   *
   * @returns `this` for chaining.
   */
  normalize(): this {
    const len = Math.hypot(this.x, this.y, this.z, this.w);
    if (len > 1e-8) {
      this.x /= len;
      this.y /= len;
      this.z /= len;
      this.w /= len;
    } else {
      // Guard against division by zero / NaN propagation on degenerate input.
      this.x = 0;
      this.y = 0;
      this.z = 0;
      this.w = 1;
    }
    return this;
  }

  /**
   * Sets quaternion from intrinsic XYZ Euler angles (radians).
   *
   * @param x - Rotation around the X axis in radians.
   * @param y - Rotation around the Y axis in radians.
   * @param z - Rotation around the Z axis in radians.
   * @param notify - Whether to fire the `onChange` dirty callback (default `true`).
   * @returns `this` for chaining.
   */
  setFromEulerXYZ(x: number, y: number, z: number, notify = true): this {
    const c1 = Math.cos(x * 0.5);
    const c2 = Math.cos(y * 0.5);
    const c3 = Math.cos(z * 0.5);
    const s1 = Math.sin(x * 0.5);
    const s2 = Math.sin(y * 0.5);
    const s3 = Math.sin(z * 0.5);

    this.x = s1 * c2 * c3 + c1 * s2 * s3;
    this.y = c1 * s2 * c3 - s1 * c2 * s3;
    this.z = c1 * c2 * s3 + s1 * s2 * c3;
    this.w = c1 * c2 * c3 - s1 * s2 * s3;
    this.normalize();
    if (notify) this.onChange?.();
    return this;
  }

  /**
   * Sets quaternion to orient local `-Z` forward toward `target - eye` with right-handed `up`.
   *
   * Builds an orthonormal `[X, Y, Z]` camera/node basis and extracts the equivalent unit
   * quaternion using a numerically stable trace-branched conversion (avoiding cancellation
   * when the rotation angle approaches `π`).
   *
   * @param eye - World-space origin position.
   * @param target - World-space point to look at.
   * @param up - Reference up vector (usually `[0, 1, 0]`).
   * @returns `this` for chaining.
   */
  setFromLookAt(eye: Vec3, target: Vec3, up: Vec3): this {
    let fx = target.x - eye.x;
    let fy = target.y - eye.y;
    let fz = target.z - eye.z;
    const flen = Math.hypot(fx, fy, fz);
    if (flen < 1e-8) return this;
    fx /= flen;
    fy /= flen;
    fz /= flen;

    // Back axis (+Z in camera local space) = -forward
    const zx = -fx;
    const zy = -fy;
    const zz = -fz;

    // Right axis (+X) = normalize(up x Z); falls back to +X if forward is collinear with up.
    let xx = up.y * zz - up.z * zy;
    let xy = up.z * zx - up.x * zz;
    let xz = up.x * zy - up.y * zx;
    const xlen = Math.hypot(xx, xy, xz);
    if (xlen < 1e-8) {
      xx = 1;
      xy = 0;
      xz = 0;
    } else {
      xx /= xlen;
      xy /= xlen;
      xz /= xlen;
    }

    // Re-orthogonalized up (+Y) = Z x X
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    // Rotation matrix [X Y Z] -> Quaternion (branch on largest diagonal term for stability)
    const trace = xx + yy + zz;
    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1.0);
      this.w = 0.25 / s;
      this.x = (yz - zy) * s;
      this.y = (zx - xz) * s;
      this.z = (xy - yx) * s;
    } else if (xx > yy && xx > zz) {
      const s = 2.0 * Math.sqrt(1.0 + xx - yy - zz);
      this.w = (yz - zy) / s;
      this.x = 0.25 * s;
      this.y = (xy + yx) / s;
      this.z = (zx + xz) / s;
    } else if (yy > zz) {
      const s = 2.0 * Math.sqrt(1.0 + yy - xx - zz);
      this.w = (zx - xz) / s;
      this.x = (xy + yx) / s;
      this.y = 0.25 * s;
      this.z = (yz + zy) / s;
    } else {
      const s = 2.0 * Math.sqrt(1.0 + zz - xx - yy);
      this.w = (xy - yx) / s;
      this.x = (zx + xz) / s;
      this.y = (yz + zy) / s;
      this.z = 0.25 * s;
    }
    this.normalize();
    this.onChange?.();
    return this;
  }
}

/**
 * Intrinsic XYZ Euler angle triad `(x, y, z)` in radians with reactive change notification.
 *
 * On {@link ObjectNode} and {@link Camera}, mutating any Euler axis automatically
 * synchronizes the sibling {@link Quat} via {@link Quat.setFromEulerXYZ}.
 */
export class Euler {
  private _x: number;
  private _y: number;
  private _z: number;
  private onChange?: () => void;

  /**
   * Creates an Euler angle triplet in radians.
   *
   * @param x - Rotation about X in radians (default `0`).
   * @param y - Rotation about Y in radians (default `0`).
   * @param z - Rotation about Z in radians (default `0`).
   * @param onChange - Optional callback invoked on mutations.
   */
  constructor(x = 0, y = 0, z = 0, onChange?: () => void) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange = onChange;
  }

  /** Rotation around the X axis in radians. */
  get x(): number {
    return this._x;
  }
  set x(v: number) {
    if (this._x !== v) {
      this._x = v;
      this.onChange?.();
    }
  }

  /** Rotation around the Y axis in radians. */
  get y(): number {
    return this._y;
  }
  set y(v: number) {
    if (this._y !== v) {
      this._y = v;
      this.onChange?.();
    }
  }

  /** Rotation around the Z axis in radians. */
  get z(): number {
    return this._z;
  }
  set z(v: number) {
    if (this._z !== v) {
      this._z = v;
      this.onChange?.();
    }
  }

  /**
   * Sets all three Euler angles (radians) in one operation, invoking `onChange` once.
   *
   * @param x - X rotation in radians.
   * @param y - Y rotation in radians.
   * @param z - Z rotation in radians.
   * @returns `this` for chaining.
   */
  set(x: number, y: number, z: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange?.();
    return this;
  }
}
