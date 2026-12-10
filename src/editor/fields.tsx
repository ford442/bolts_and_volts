import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { round } from './document';

/**
 * Inspector inputs. Text and number fields edit a local copy and commit on Enter or when they lose focus (Escape
 * cancels), so typing "-1.25" is one undo step, not five.
 */

const formatNumber = (value: number | undefined): string => (value === undefined ? '' : String(round(value)));

type FieldProps = { label: string; title?: string; children: ReactNode; wide?: boolean };

export const Field = ({ label, title, children, wide }: FieldProps) => (
  <label className={wide ? 'editor-field editor-field--wide' : 'editor-field'} title={title}>
    <span className="editor-field__label">{label}</span>
    {children}
  </label>
);

type DraftInput<T> = {
  value: T;
  onCommit: (value: T) => void;
  /** Turns the text into a value, or undefined to refuse it (the field goes back to the current value). */
  parse: (text: string) => T | undefined;
  format: (value: T) => string;
};

const useDraftInput = <T,>({ value, onCommit, parse, format }: DraftInput<T>) => {
  const [text, setText] = useState<string | null>(null);
  // Escape leaves without committing; Enter commits by leaving (blur), so a value is committed exactly once.
  const cancelled = useRef(false);
  return {
    value: text ?? format(value),
    onFocus: () => {
      cancelled.current = false;
      setText(format(value));
    },
    onChange: (e: { currentTarget: { value: string } }) => setText(e.currentTarget.value),
    onBlur: () => {
      if (text === null) return;
      setText(null);
      if (cancelled.current) return;
      const parsed = parse(text);
      if (parsed !== undefined && parsed !== value) onCommit(parsed);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Keys typed here are text, not editor shortcuts.
      e.stopPropagation();
      if (e.key === 'Enter' && !(e.currentTarget instanceof HTMLTextAreaElement && e.shiftKey)) {
        e.preventDefault();
        e.currentTarget.blur();
      } else if (e.key === 'Escape') {
        cancelled.current = true;
        e.currentTarget.blur();
      }
    },
  };
};

type NumberFieldProps = {
  label: string;
  value: number | undefined;
  onCommit: (value: number) => void;
  /** Smallest value accepted (a size must stay positive). */
  min?: number;
  title?: string;
  testId?: string;
};

export const NumberField = ({ label, value, onCommit, min, title, testId }: NumberFieldProps) => {
  const input = useDraftInput<number | undefined>({
    value,
    onCommit: (n) => { if (n !== undefined) onCommit(n); },
    parse: (text) => {
      const n = Number(text.trim());
      if (text.trim() === '' || !Number.isFinite(n)) return undefined;
      return round(min === undefined ? n : Math.max(min, n));
    },
    format: formatNumber,
  });
  return (
    <Field label={label} title={title}>
      <input className="editor-input editor-input--number" inputMode="decimal" data-testid={testId} {...input} />
    </Field>
  );
};

type TextFieldProps = {
  label: string;
  value: string | undefined;
  onCommit: (value: string) => void;
  /** Empty text is a value (it removes an optional field); otherwise it is refused. */
  allowEmpty?: boolean;
  multiline?: boolean;
  title?: string;
  testId?: string;
};

export const TextField = ({ label, value, onCommit, allowEmpty, multiline, title, testId }: TextFieldProps) => {
  const input = useDraftInput<string>({
    value: value ?? '',
    onCommit,
    parse: (text) => (allowEmpty || text.trim() !== '' ? text : undefined),
    format: (text) => text,
  });
  return (
    <Field label={label} title={title} wide>
      {multiline
        ? <textarea className="editor-input editor-input--text" rows={3} data-testid={testId} {...input} />
        : <input className="editor-input editor-input--text" data-testid={testId} {...input} />}
    </Field>
  );
};

export const CheckField = ({ label, checked, onChange, title, testId }: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
  testId?: string;
}) => (
  <label className="editor-check" title={title}>
    <input type="checkbox" checked={checked} data-testid={testId} onChange={(e) => onChange(e.currentTarget.checked)} />
    {label}
  </label>
);
