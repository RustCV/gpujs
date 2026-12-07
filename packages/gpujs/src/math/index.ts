export class Vec3 {
  private _x: number;
  private _y: number;
  private _z: number;
  private onChange?: () => void;

  constructor(x = 0, y = 0, z = 0, onChange?: () => void) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange = onChange;
  }

  get x(): number {
    return this._x;
  }
  set x(v: number) {
    if (this._x !== v) {
      this._x = v;
      this.onChange?.();
    }
  }

  get y(): number {
    return this._y;
  }
  set y(v: number) {
    if (this._y !== v) {
      this._y = v;
      this.onChange?.();
    }
  }

  get z(): number {
    return this._z;
  }
  set z(v: number) {
    if (this._z !== v) {
      this._z = v;
      this.onChange?.();
    }
  }

  set(x: number, y: number, z: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange?.();
    return this;
  }

  copy(other: Vec3): this {
    return this.set(other._x, other._y, other._z);
  }
}

export class Quat {
  public x: number;
  public y: number;
  public z: number;
  public w: number;
  private onChange?: () => void;

  constructor(x = 0, y = 0, z = 0, w = 1, onChange?: () => void) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    this.onChange = onChange;
  }

  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    this.normalize();
    this.onChange?.();
    return this;
  }

  normalize(): this {
    const len = Math.hypot(this.x, this.y, this.z, this.w);
    if (len > 1e-8) {
      this.x /= len;
      this.y /= len;
      this.z /= len;
      this.w /= len;
    } else {
      this.x = 0;
      this.y = 0;
      this.z = 0;
      this.w = 1;
    }
    return this;
  }

  /** Sets quaternion from intrinsic XYZ Euler angles (radians). */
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

  /** Sets quaternion to orient `-Z` forward toward `target - eye` with right-handed `up`. */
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

    // Right axis (+X) = normalize(up x Z)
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

    // Rotation matrix [X Y Z] -> Quaternion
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

export class Euler {
  private _x: number;
  private _y: number;
  private _z: number;
  private onChange?: () => void;

  constructor(x = 0, y = 0, z = 0, onChange?: () => void) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange = onChange;
  }

  get x(): number {
    return this._x;
  }
  set x(v: number) {
    if (this._x !== v) {
      this._x = v;
      this.onChange?.();
    }
  }

  get y(): number {
    return this._y;
  }
  set y(v: number) {
    if (this._y !== v) {
      this._y = v;
      this.onChange?.();
    }
  }

  get z(): number {
    return this._z;
  }
  set z(v: number) {
    if (this._z !== v) {
      this._z = v;
      this.onChange?.();
    }
  }

  set(x: number, y: number, z: number): this {
    this._x = x;
    this._y = y;
    this._z = z;
    this.onChange?.();
    return this;
  }
}
