
/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module '*/wasm/main.js' {
  const createWasmModule: () => Promise<import('./src/wasm/loader').GameModule>;
  export default createWasmModule;
}
