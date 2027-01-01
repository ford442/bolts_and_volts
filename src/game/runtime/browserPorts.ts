/** The real `RuntimePorts`: the WASM module, WebGL2 renderer, Web Audio, input devices, rAF loop and the page. */
import { AudioManager } from '../../audio/AudioManager';
import { Renderer } from '../../gl/renderer';
import { observeCanvasSize } from '../../lib/canvasSize';
import { loadWasmModule } from '../../wasm/loader';
import { GamepadInput } from '../gamepad';
import { KeyboardInput } from '../input';
import { startGameLoop } from '../loop';
import { browserStorage } from '../session';
import type { RuntimePorts } from './ports';

import vertexShaderSource from '../../gl/shaders/tex.vert.glsl?raw';
import fragmentShaderSource from '../../gl/shaders/tex.frag.glsl?raw';
import backgroundFragmentSource from '../../gl/shaders/background.frag.glsl?raw';
import backgroundVertexSource from '../../gl/shaders/background.vert.glsl?raw';

export const browserPorts = (): RuntimePorts => ({
  loadModule: loadWasmModule,
  createRenderer: (canvas) => new Renderer(canvas, vertexShaderSource, fragmentShaderSource, backgroundVertexSource, backgroundFragmentSource),
  createAudio: () => new AudioManager(),
  createDevices: (actions, bindings) => {
    const keyboard = new KeyboardInput(actions, () => bindings().keyboard);
    const gamepad = new GamepadInput(actions, () => bindings().gamepad);
    return {
      poll: () => gamepad.poll(),
      releaseGamepads: () => gamepad.reset(),
      dispose: () => {
        keyboard.dispose();
        gamepad.reset();
      },
    };
  },
  startLoop: startGameLoop,
  fetch: (url) => fetch(url),
  storage: browserStorage(),
  clock: { now: () => Date.now() },
  page: {
    search: () => window.location.search,
    hash: () => window.location.hash,
    reload: () => window.location.reload(),
    onHidden: (listener) => {
      const onVisibility = () => { if (document.hidden) listener(); };
      document.addEventListener('visibilitychange', onVisibility);
      return () => document.removeEventListener('visibilitychange', onVisibility);
    },
    onHashChange: (listener) => {
      window.addEventListener('hashchange', listener);
      return () => window.removeEventListener('hashchange', listener);
    },
    observeCanvasSize,
    setTestHook: (hook) => {
      if (hook) window.__bv = hook;
      else delete window.__bv;
    },
  },
});
