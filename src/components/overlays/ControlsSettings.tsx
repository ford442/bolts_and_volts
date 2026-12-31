import { useEffect, useState } from 'react';
import { ACTIONS, type Action, type Actions } from '../../game/actions';
import {
  ACTION_LABELS, MAX_BINDINGS_PER_ACTION, MOTION_MODES, TOUCH_MODES, withMotionMode, bindButton, bindKey, keyLabel, padLabel, resetDevice, unbind, withTouchMode,
  type Bindings, type EditResult, type MotionMode, type TouchMode,
} from '../../game/bindings';
import { newlyPressedButton } from '../../game/gamepad';

type Device = 'keyboard' | 'gamepad';
/** What is waiting for a key or button: an action's slot (`replace`) or a new entry (`replace` undefined). */
type Capture = { device: Device; action: Action; replace?: string | number };

type Props = {
  bindings: Bindings;
  actions: Actions;
  onChange: (bindings: Bindings) => void;
};

const TOUCH_LABELS: Record<TouchMode, string> = { auto: 'Auto (touch screens)', on: 'Always on', off: 'Off' };

const MOTION_LABELS: Record<MotionMode, string> = { auto: 'Auto', off: 'Off' };

const describe = (result: EditResult & { ok: true }): string =>
  result.movedFrom ? `Moved from "${ACTION_LABELS[result.movedFrom]}".` : '';

/**
 * The rebinding screen: per action, up to two keys and two gamepad buttons. Click a key to change it, "+" to add one,
 * "×" to clear it; the next key (or button) pressed is taken, Esc cancels. While one is awaited the input layer is
 * suspended, so the press is not also played by the game.
 */
const ControlsSettings = ({ bindings, actions, onChange }: Props) => {
  const [capture, setCapture] = useState<Capture | null>(null);
  const [message, setMessage] = useState('');

  const apply = (result: EditResult) => {
    if (result.ok) {
      onChange(result.bindings);
      setMessage(describe(result));
    } else {
      setMessage(result.error);
    }
    setCapture(null);
  };

  // Keyboard capture: the next keydown anywhere, taken before the game's own listeners see it.
  useEffect(() => {
    if (capture?.device !== 'keyboard') return;
    actions.suspend(true);
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') {
        setCapture(null);
        setMessage('');
        return;
      }
      apply(bindKey(bindings, capture.action, e.code, capture.replace as string | undefined));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      actions.suspend(false);
    };
    // `apply` closes over `bindings` and `onChange`, which are current for as long as this capture lasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capture, bindings, actions]);

  // Gamepad capture: poll the pads each frame for a button that just went down (or Esc on the keyboard to cancel).
  useEffect(() => {
    if (capture?.device !== 'gamepad') return;
    actions.suspend(true);
    const previous = new Set<string>();
    const pads = () => (typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []);
    newlyPressedButton(pads(), previous); // buttons already down when the capture starts do not count
    let frame = requestAnimationFrame(function poll() {
      const button = newlyPressedButton(pads(), previous);
      if (button !== null) {
        apply(bindButton(bindings, capture.action, button, capture.replace as number | undefined));
        return;
      }
      frame = requestAnimationFrame(poll);
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setCapture(null);
      setMessage('');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      actions.suspend(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capture, bindings, actions]);

  const isCapturing = (device: Device, action: Action, replace?: string | number) =>
    capture?.device === device && capture.action === action && capture.replace === replace;

  const clear = (device: Device, action: Action, input: string | number) => {
    const result = unbind(bindings, device, action, input);
    if (result.ok) onChange(result.bindings);
    setMessage(result.ok ? '' : result.error);
  };

  const table = (device: Device) => (
    <table className="settings-table" data-testid={`bindings-${device}`}>
      <tbody>
        {ACTIONS.map((action) => {
          const inputs: Array<string | number> = device === 'keyboard' ? bindings.keyboard[action] : bindings.gamepad[action];
          const label = (input: string | number) => (device === 'keyboard' ? keyLabel(input as string) : padLabel(input as number));
          return (
            <tr key={action}>
              <th scope="row">{ACTION_LABELS[action]}</th>
              <td>
                {inputs.map((input) => (
                  <span key={input} className="settings-chip">
                    <button
                      type="button"
                      className="settings-key"
                      data-testid={`bind-${device}-${action}-${input}`}
                      aria-label={`Change ${label(input)} for ${ACTION_LABELS[action]}`}
                      onClick={() => setCapture({ device, action, replace: input })}
                    >
                      {isCapturing(device, action, input) ? (device === 'keyboard' ? 'press a key…' : 'press a button…') : label(input)}
                    </button>
                    <button type="button" className="settings-clear" aria-label={`Clear ${label(input)} for ${ACTION_LABELS[action]}`} onClick={() => clear(device, action, input)}>×</button>
                  </span>
                ))}
                {inputs.length === 0 && !isCapturing(device, action) && <span className="settings-unbound">unbound</span>}
                {inputs.length < MAX_BINDINGS_PER_ACTION && (
                  <button
                    type="button"
                    className="settings-key settings-key--add"
                    data-testid={`bind-${device}-${action}-add`}
                    aria-label={`Add a ${device === 'keyboard' ? 'key' : 'button'} for ${ACTION_LABELS[action]}`}
                    onClick={() => setCapture({ device, action })}
                  >
                    {isCapturing(device, action) ? (device === 'keyboard' ? 'press a key…' : 'press a button…') : '+'}
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div className="settings-section" data-testid="controls-settings">
      <h3>Keyboard</h3>
      {table('keyboard')}
      <div className="settings-row">
        <button type="button" className="game-overlay-button" onClick={() => { onChange(resetDevice(bindings, 'keyboard')); setMessage(''); setCapture(null); }}>Reset keyboard</button>
        <span className="settings-note">Fixed keys: 1-9 map, G / H / P / K authoring.</span>
      </div>

      <h3>Gamepad</h3>
      {table('gamepad')}
      <div className="settings-row">
        <button type="button" className="game-overlay-button" onClick={() => { onChange(resetDevice(bindings, 'gamepad')); setMessage(''); setCapture(null); }}>Reset gamepad</button>
        <span className="settings-note">The left stick always steers. Press any button on the pad once if it is not found.</span>
      </div>

      <h3>Touch buttons</h3>
      <div className="settings-row">
        <select
          value={bindings.touch}
          data-testid="touch-mode"
          aria-label="Touch buttons"
          className="game-control"
          onChange={(e) => onChange(withTouchMode(bindings, e.target.value as TouchMode))}
        >
          {TOUCH_MODES.map((mode) => <option key={mode} value={mode}>{TOUCH_LABELS[mode]}</option>)}
        </select>
      </div>
      <h3>Display</h3>
      <div className="settings-row">
        <label className="settings-note" htmlFor="motion-mode">Smooth motion on high-refresh displays</label>
        <select
          id="motion-mode"
          value={bindings.motion}
          data-testid="motion-mode"
          className="game-control"
          onChange={(e) => onChange(withMotionMode(bindings, e.target.value as MotionMode))}
        >
          {MOTION_MODES.map((mode) => <option key={mode} value={mode}>{MOTION_LABELS[mode]}</option>)}
        </select>
      </div>
      <div className="settings-message" role="status" data-testid="bindings-message">{message}</div>
    </div>
  );
};

export default ControlsSettings;
