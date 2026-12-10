import { useEffect } from 'react';
import { dialogueDurationMs } from '../../game/dialogue';
import type { ShownDialogue } from '../useGameRuntime';

/**
 * A dialogue beat: one short line at the bottom of the screen, set by the dialogue callback (React state changes only
 * when a box is entered) and dismissed by its own timer. Not focusable and click-through, so it never takes a key.
 */
const DialogueOverlay = ({ dialogue, onDone }: { dialogue: ShownDialogue; onDone: () => void }) => {
  useEffect(() => {
    const timer = window.setTimeout(onDone, dialogueDurationMs(dialogue.text));
    return () => window.clearTimeout(timer);
  }, [dialogue.key, dialogue.text, onDone]);

  return (
    <div data-testid="dialogue" className="game-panel game-dialogue" role="status" aria-live="polite">
      {dialogue.speaker && <span className="game-dialogue__speaker">{dialogue.speaker}:</span>} {dialogue.text}
    </div>
  );
};

export default DialogueOverlay;
