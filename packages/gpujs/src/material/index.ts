export type CullMode = 'back' | 'front' | 'none';

export interface BasicMaterialOptions {
  color?: [number, number, number] | [number, number, number, number];
  cullMode?: CullMode;
}

let nextMaterialId = 1;

export class BasicMaterial {
  public readonly id: number;
  public readonly color: [number, number, number, number];
  public readonly cullMode: CullMode;
  public disposed = false;

  /** @internal */
  public _uploadedSessions = new WeakSet<object>();
  /** @internal */
  public _onDispose?: (id: number) => void;

  constructor(options: BasicMaterialOptions = {}) {
    this.id = nextMaterialId++;
    const c = options.color ?? [1, 1, 1, 1];
    this.color = [c[0], c[1], c[2], c[3] ?? 1];
    this.cullMode = options.cullMode ?? 'back';
  }

  /** @internal */
  public _cullModeU32(): number {
    if (this.cullMode === 'front') return 1;
    if (this.cullMode === 'none') return 2;
    return 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._onDispose?.(this.id);
  }
}
