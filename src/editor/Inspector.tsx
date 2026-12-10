import type { LevelFile, Vec2 } from '../lib/levelSchema';
import type { LevelIssue } from '../lib/levelValidator';
import {
  defaultPatrol,
  entityBox,
  entryOf,
  moveEntity,
  removeEntity,
  renameId,
  selectionForPath,
  setEntityBox,
  setLevelField,
  setPatrol,
  targetIds,
  updateEntry,
} from './document';
import { CheckField, NumberField, TextField } from './fields';
import { DOG_SIZE, isBoxKind, KIND_INFO, type BoxEntry, type Selection } from './kinds';

/**
 * The right-hand panel: the selected entity's fields (box, patrol, velocity, id and target links, dialogue), or with
 * nothing selected the level's own (name, spawn, partner, payload, bounds, kill plane, camera); then the validator's
 * findings on the draft, each a link to the entity it is about.
 */

type Props = {
  draft: LevelFile;
  selection: Selection | null;
  issues: readonly LevelIssue[];
  /** What the opened file had that the draft dropped. */
  openIssues: readonly LevelIssue[];
  onChange: (draft: LevelFile, selection?: Selection | null) => void;
  onSelect: (selection: Selection | null) => void;
  onDuplicate: () => void;
};

const MIN_SIZE = 0.05;

const VecFields = ({ label, value, onCommit, min, testId }: {
  label: string;
  value: Vec2;
  onCommit: (value: Vec2) => void;
  min?: number;
  testId?: string;
}) => (
  <div className="editor-row">
    <NumberField label={`${label} x`} value={value.x} min={min} onCommit={(x) => onCommit({ ...value, x })} testId={testId ? `${testId}-x` : undefined} />
    <NumberField label={`${label} y`} value={value.y} min={min} onCommit={(y) => onCommit({ ...value, y })} testId={testId ? `${testId}-y` : undefined} />
  </div>
);

const TargetField = ({ label, value, ids, required, onCommit }: {
  label: string;
  value: string | undefined;
  ids: readonly string[];
  required: boolean;
  onCommit: (value: string | undefined) => void;
}) => {
  const options = value !== undefined && !ids.includes(value) ? [...ids, value] : ids;
  return (
    <label className="editor-field editor-field--wide">
      <span className="editor-field__label">{label}</span>
      <select
        className="editor-input"
        data-testid="inspector-target"
        value={value ?? ''}
        onChange={(e) => onCommit(e.currentTarget.value === '' ? undefined : e.currentTarget.value)}
      >
        {(!required || value === undefined) && <option value="">{required ? '(choose)' : '(nothing)'}</option>}
        {options.map((id) => (
          <option key={id} value={id}>{ids.includes(id) ? id : `${id} (missing)`}</option>
        ))}
      </select>
    </label>
  );
};

const EntityFields = ({ draft, selection, onChange }: Pick<Props, 'draft' | 'selection' | 'onChange'> & { selection: Selection }) => {
  const box = entityBox(draft, selection);
  if (!box) return null;
  const entry = entryOf(draft, selection);
  const update = (change: (entry: BoxEntry) => BoxEntry) => onChange(updateEntry(draft, selection, change));
  const set = (key: string, value: unknown) => update((current) => {
    const next = { ...current };
    if (value === undefined) delete next[key]; else next[key] = value;
    return next;
  });
  const { kind } = selection;
  const patrol = entry?.patrol as Record<string, number> | undefined;
  const setPatrolField = (key: string, value: number) => onChange(setPatrol(draft, selection, { ...patrol, [key]: value }));
  const ids = targetIds(draft);

  return (
    <>
      {kind === 'spawn' || kind === 'partner'
        ? <VecFields label="position" value={box.position} onCommit={(p) => onChange(moveEntity(draft, selection, p))} testId="inspector-position" />
        : (
          <>
            <VecFields label="position" value={box.position} onCommit={(position) => onChange(setEntityBox(draft, selection, { ...box, position }))} testId="inspector-position" />
            <VecFields label="size" value={box.size} min={MIN_SIZE} onCommit={(size) => onChange(setEntityBox(draft, selection, { ...box, size }))} testId="inspector-size" />
          </>
        )}

      {kind === 'platforms' && entry && (
        <div className="editor-row editor-row--checks">
          <CheckField label="one-way" checked={entry.oneWay === true} onChange={(on) => set('oneWay', on ? true : undefined)} title="Only the top is solid, for a body coming down onto it." testId="inspector-oneWay" />
          <CheckField label="breakable" checked={entry.breakable === true} onChange={(on) => set('breakable', on ? true : undefined)} title="A ground pound destroys it." testId="inspector-breakable" />
          <CheckField label="drawn" checked={entry.visual !== false} onChange={(on) => set('visual', on ? undefined : false)} title="Off: collides but is not drawn (to match a painted background)." />
        </div>
      )}

      {(kind === 'platforms' || kind === 'hazards' || kind === 'cats') && entry && (
        <>
          <CheckField
            label={kind === 'platforms' ? 'moving (patrol)' : 'patrols'}
            checked={patrol !== undefined}
            onChange={(on) => set('patrol', on ? defaultPatrol(kind, entry.position) : undefined)}
            title="Drag the blue end markers on the canvas to set the path."
            testId="inspector-patrol"
          />
          {patrol && (
            <div className="editor-row">
              <NumberField label="x0" value={patrol.x0} onCommit={(n) => setPatrolField('x0', n)} />
              {kind === 'platforms' && <NumberField label="y0" value={patrol.y0} onCommit={(n) => setPatrolField('y0', n)} />}
              <NumberField label="x1" value={patrol.x1} onCommit={(n) => setPatrolField('x1', n)} />
              {kind === 'platforms' && <NumberField label="y1" value={patrol.y1} onCommit={(n) => setPatrolField('y1', n)} />}
              <NumberField label="speed" value={patrol.speed} min={0} onCommit={(n) => setPatrolField('speed', n)} title="Units per second." testId="inspector-speed" />
            </div>
          )}
        </>
      )}

      {kind === 'cats' && entry && (
        <CheckField label="starts facing left" checked={entry.faceLeft === true} onChange={(on) => set('faceLeft', on ? true : undefined)} />
      )}

      {(kind === 'doors' || kind === 'hazards') && entry && (
        <TextField
          label="id"
          value={typeof entry.id === 'string' ? entry.id : ''}
          allowEmpty={kind === 'hazards'}
          onCommit={(id) => onChange(renameId(draft, selection, id))}
          title="Plates and terminals name it in their target. Renaming updates them."
          testId="inspector-id"
        />
      )}

      {(kind === 'plates' || kind === 'terminals') && entry && (
        <TargetField
          label="target (door or hazard id)"
          value={typeof entry.target === 'string' ? entry.target : undefined}
          ids={ids}
          required={kind === 'plates'}
          onCommit={(target) => { if (target !== undefined || kind === 'terminals') set('target', target); }}
        />
      )}
      {kind === 'plates' && entry && (
        <CheckField label="latch (stays pressed)" checked={entry.latch === true} onChange={(on) => set('latch', on ? true : undefined)} />
      )}

      {kind === 'launchers' && entry && (
        <>
          <VecFields label="velocity" value={(entry.velocity as Vec2 | undefined) ?? { x: 0, y: 0 }} onCommit={(velocity) => set('velocity', velocity)} testId="inspector-velocity" />
          <p className="editor-note">The orange dots are where the real simulation sends the dog from this pad.</p>
        </>
      )}

      {kind === 'dialogue' && entry && (
        <>
          <TextField label="speaker" value={typeof entry.speaker === 'string' ? entry.speaker : ''} allowEmpty onCommit={(speaker) => set('speaker', speaker.trim() === '' ? undefined : speaker)} />
          <TextField label="text" value={typeof entry.text === 'string' ? entry.text : ''} multiline onCommit={(text) => set('text', text)} testId="inspector-text" />
        </>
      )}

      {entry && (entry.label === undefined || typeof entry.label === 'string') && (
        <TextField
          label="label (authors only)"
          value={typeof entry.label === 'string' ? entry.label : ''}
          allowEmpty
          onCommit={(label) => set('label', label.trim() === '' ? undefined : label)}
        />
      )}
    </>
  );
};

const LevelFields = ({ draft, onChange }: Pick<Props, 'draft' | 'onChange'>) => {
  const field = <K extends keyof LevelFile>(key: K, value: LevelFile[K] | undefined) => onChange(setLevelField(draft, key, value));
  const text = (value: string) => (value.trim() === '' ? undefined : value);
  const bounds = draft.bounds;
  const camera = draft.camera ?? {};
  const setCamera = (change: Partial<NonNullable<LevelFile['camera']>>) => {
    const next: Record<string, unknown> = { ...camera, ...change };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    field('camera', Object.keys(next).length > 0 ? next : undefined);
  };
  const center = draft.spawn ?? { x: 0, y: 0.5 };
  return (
    <>
      <TextField label="name" value={draft.name} allowEmpty onCommit={(name) => field('name', text(name))} testId="level-name" />
      <TextField label="description" value={draft.description} allowEmpty multiline onCommit={(value) => field('description', text(value))} />
      <TextField label="author" value={draft.author} allowEmpty onCommit={(value) => field('author', text(value))} />

      <h4 className="editor-subhead">Dogs and package</h4>
      {draft.spawn
        ? <VecFields label="spawn" value={draft.spawn} onCommit={(spawn) => field('spawn', spawn)} />
        : <button type="button" className="editor-button" onClick={() => field('spawn', { x: 0, y: 0.5 })}>Add spawn</button>}
      <CheckField
        label="two dogs (Volts starts at the partner point)"
        checked={draft.partner !== undefined}
        onChange={(on) => field('partner', on ? { x: center.x + 1.5, y: center.y } : undefined)}
        testId="level-partner"
      />
      <CheckField
        label="payload (goals need it carried)"
        checked={draft.payload !== undefined}
        onChange={(on) => field('payload', on ? { position: { x: center.x + 3, y: center.y }, size: KIND_INFO.payload.size } : undefined)}
      />

      <h4 className="editor-subhead">Camera and world</h4>
      <CheckField
        label="bounds (camera limits)"
        checked={bounds !== undefined}
        onChange={(on) => field('bounds', on ? { min: { x: center.x - 4, y: center.y - 4 }, max: { x: center.x + 30, y: center.y + 8 } } : undefined)}
      />
      {bounds && (
        <>
          <VecFields label="min" value={bounds.min} onCommit={(min) => field('bounds', { ...bounds, min })} />
          <VecFields label="max" value={bounds.max} onCommit={(max) => field('bounds', { ...bounds, max })} />
        </>
      )}
      <CheckField label="kill plane at a set height" checked={draft.killY !== undefined} onChange={(on) => field('killY', on ? (bounds ? bounds.min.y - 8 : -10) : undefined)} title="Off: 8 units under the bounds (or the lowest platform)." />
      {draft.killY !== undefined && <NumberField label="kill y" value={draft.killY} onCommit={(killY) => field('killY', killY)} />}
      <CheckField label="camera follows y" checked={camera.followY === true} onChange={(on) => setCamera({ followY: on ? true : undefined })} />
      {camera.followY === true && (
        <div className="editor-row">
          <NumberField label="deadzone" value={camera.verticalDeadzone ?? 0.75} min={0} onCommit={(n) => setCamera({ verticalDeadzone: n })} />
          <NumberField label="look-ahead" value={camera.lookAheadY ?? 0.8} onCommit={(n) => setCamera({ lookAheadY: n })} />
        </div>
      )}
      <p className="editor-note">Background layers and decor are kept as they are; edit them in the JSON.</p>
    </>
  );
};

const IssueList = ({ title, issues, onSelect }: { title: string; issues: readonly LevelIssue[]; onSelect: Props['onSelect'] }) => (
  <>
    <h4 className="editor-subhead">{title}</h4>
    <ul className="editor-issues" data-testid="editor-issues">
      {issues.slice(0, 50).map((issue, index) => {
        const target = selectionForPath(issue.path);
        return (
          <li key={index} className={`editor-issue editor-issue--${issue.severity}`}>
            <button type="button" className="editor-issue__button" disabled={!target} onClick={() => target && onSelect(target)}>
              <strong>{issue.path || '(level)'}</strong>: expected {issue.expected}, found {issue.found} — {issue.effect}
            </button>
          </li>
        );
      })}
    </ul>
  </>
);

const titleOf = (selection: Selection): string =>
  isBoxKind(selection.kind) || selection.kind === 'payload' ? `${KIND_INFO[selection.kind].label} ${isBoxKind(selection.kind) ? `#${selection.index}` : ''}`.trim() : KIND_INFO[selection.kind].label;

const Inspector = (props: Props) => {
  const { draft, selection, issues, openIssues, onChange, onSelect } = props;
  const selected = selection && entityBox(draft, selection) ? selection : null;
  return (
    <aside className="editor-panel editor-inspector" data-testid="editor-inspector" aria-label="Inspector">
      {selected ? (
        <>
          <div className="editor-panel__head">
            <h3 className="editor-panel__title" data-testid="inspector-title">{titleOf(selected)}</h3>
            <button type="button" className="editor-button" onClick={() => onSelect(null)} title="Level settings (Esc)">Level</button>
          </div>
          <EntityFields draft={draft} selection={selected} onChange={onChange} />
          <div className="editor-row">
            {isBoxKind(selected.kind) && (
              <button type="button" className="editor-button" onClick={props.onDuplicate} title="Ctrl+D">Duplicate</button>
            )}
            <button type="button" className="editor-button editor-button--danger" data-testid="inspector-delete" onClick={() => onChange(removeEntity(draft, selected), null)} title="Delete">
              Delete
            </button>
          </div>
          {(selected.kind === 'spawn' || selected.kind === 'partner') && (
            <p className="editor-note">The dog is {DOG_SIZE.x} × {DOG_SIZE.y}; the point is its centre.</p>
          )}
        </>
      ) : (
        <>
          <div className="editor-panel__head">
            <h3 className="editor-panel__title" data-testid="inspector-title">Level</h3>
          </div>
          <LevelFields draft={draft} onChange={onChange} />
        </>
      )}
      {issues.length > 0
        ? <IssueList title={`Issues (${issues.length})`} issues={issues} onSelect={onSelect} />
        : <p className="editor-note editor-note--ok" data-testid="editor-no-issues">No issues: the level passes the schema.</p>}
      {openIssues.length > 0 && <IssueList title={`Dropped when opened (${openIssues.length})`} issues={openIssues} onSelect={() => undefined} />}
    </aside>
  );
};

export default Inspector;
