// TypeScript bindings for emscripten-generated code.  Automatically generated at compile time.
declare namespace RuntimeExports {
    let HEAPF32: Float32Array;
}
interface WasmModule {
}

export interface ClassHandle {
  isAliasOf(other: ClassHandle): boolean;
  delete(): void;
  deleteLater(): this;
  isDeleted(): boolean;
  // @ts-ignore - If targeting lower than ESNext, this symbol might not exist.
  [Symbol.dispose](): void;
  clone(): this;
}
export interface Game extends ClassHandle {
  setSoundCallback(_0: (soundName: string) => void): void;
  loadLevel(_0: object): void;
  setLevelCompleteCallback(_0: (results: MissionResults) => void): void;
  setCheckpointCallback(_0: (index: number) => void): void;
  setDialogueCallback(_0: (index: number) => void): void;
  switchCharacter(): void;
  handleInput(_0: InputState): void;
  getResults(): MissionResults;
  captureFrame(): number;
  restoreCheckpoint(_0: number): boolean;
  framePtr(): number;
  update(_0: number): void;
  getLevelName(): string;
  getLevelDescription(): string;
}

export type InputState = {
  left: boolean,
  right: boolean,
  jump: boolean,
  abilityKey: boolean
};

export type MissionResults = {
  ticks: number,
  respawns: number,
  collected: number,
  collectibles: number
};

interface EmbindModule {
  Game: {
    new(): Game;
  };
}

export type MainModule = WasmModule & typeof RuntimeExports & EmbindModule;
export default function MainModuleFactory (options?: unknown): Promise<MainModule>;
