export interface WasmEngineHandle {
  submit_commands(bytes: Uint8Array): void;
  resize(width: number, height: number): void;
  render(cameraClientId: number, timeSec: number): void;
  dispose(): void;
}

export interface WasmModule {
  default: (input?: string | URL) => Promise<unknown>;
  WasmEngine: {
    create(
      canvas: HTMLCanvasElement,
      width: number,
      height: number,
      onDeviceLost?: (err: unknown) => void,
    ): Promise<WasmEngineHandle>;
  };
}

let wasmInitPromise: Promise<WasmModule> | null = null;

/**
 * Loads the compiled `gpujs-wasm` WebAssembly module.
 * Relative path `../wasm/gpujs_wasm.js` resolves identically from both `src/` and `dist/`.
 */
export function loadWasmModule(wasmUrl?: string | URL): Promise<WasmModule> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const mod = (await import('../wasm/gpujs_wasm.js')) as unknown as WasmModule;
      await mod.default(wasmUrl);
      return mod;
    })();
  }
  return wasmInitPromise;
}
