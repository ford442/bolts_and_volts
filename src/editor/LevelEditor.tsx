import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { characterPresentation } from '../game/characters';
import type { EditorHost, EditorMode } from '../game/editorHost';
import { isFormControl } from '../game/input';
import { browserStorage, formatMissionTime, type MissionResult } from '../game/session';
import { AnimState, AbilityState, CatState, type CatView, type FlagBox, type PlayerAnimation } from '../game/snapshot';
import { emptyDecorLayers, type BackgroundLayer, type DecorLayers, type Scene, type ScenePartner } from '../gl/scene';
import { readShareCode } from '../lib/editMode';
import { normalizeLevelData } from '../lib/levelData';
import type { LevelFile, Vec2 } from '../lib/levelSchema';
import { decodeLevelShare, encodeLevelShare, shareUrl } from '../lib/levelShare';
import { validateLevel } from '../lib/levelValidator';
import type { GamePort } from '../game/runtime/ports';
import { launcherArc } from './arc';
import {
  addEntity,
  addEntityAt,
  duplicateEntity,
  emptyDraft,
  entityBox,
  entityCounts,
  draftExtent,
  moveEntity,
  openDraft,
  removeEntity,
  setEntityBox,
  setPatrolEnd,
  type Box,
  type PatrolEnd,
} from './document';
import { canSaveInPlace, downloadText, isAbort, pickLevelFile, saveToFile, type LevelFileHandle } from './files';
import { formatLevel, levelFileName } from './format';
import { boxFromCorners, handleAt, hitTest, patrolEndAt, resizeBox, snap, snapVec, type Handle } from './geometry';
import Inspector from './Inspector';
import { DOG_SIZE, ENTITY_KINDS, isBoxKind, KIND_INFO, type EntityKind, type Selection } from './kinds';
import { buildOverlay } from './overlay';
import {
  currentDraft,
  EDITOR_GRID_STEPS,
  editorReducer,
  gridStep,
  initialEditorState,
  isDirty,
  type EditorState,
} from './state';
import {
  fileSource,
  levelSource,
  loadStore,
  NEW_SOURCE,
  saveStore,
  SHARED_SOURCE,
  sourceLevelId,
  withDraft,
  withLast,
  withoutDraft,
  type SourceKey,
} from './storage';
import { defaultView, frameRectIn, toWorld, viewHeight, visibleGridStep, worldPerPixel, zoomAround, type EditorView } from './view';
import './LevelEditor.css';

/**
 * The level editor (`?edit`), loaded on demand so the game bundle does not carry it. It edits a draft in the level
 * format itself (document.ts), draws it on the game's own canvas through the runtime's decorate hook, and playtests it
 * in the live game. Edits are pure functions of the draft, so undo is a list of drafts (history.ts).
 */

type Props = {
  host: EditorHost;
  mode: EditorMode;
  /** `?edit=<id>`: the manifest level to open. */
  requestedLevelId: string | null;
  /** The level the game booted on: opened when nothing else is asked for or remembered. */
  currentLevelId: string;
};

type Gesture =
  | { kind: 'pan'; pointerId: number; last: { x: number; y: number } }
  | { kind: 'move'; pointerId: number; selection: Selection; start: LevelFile; origin: Vec2; grab: Vec2; preview: LevelFile | null }
  | { kind: 'resize'; pointerId: number; selection: Selection; start: LevelFile; box: Box; handle: Handle; preview: LevelFile | null }
  | { kind: 'patrol'; pointerId: number; selection: Selection; start: LevelFile; end: PatrolEnd; preview: LevelFile | null }
  | { kind: 'place'; pointerId: number; tool: EntityKind; from: Vec2; to: Vec2; screen: { x: number; y: number }; dragged: boolean };

/** Grip and pick distances, CSS pixels. */
const HANDLE_RADIUS_PX = 8;
const PICK_SLOP_PX = 5;
/** A pointer that moves less than this between down and up placed with a click, not a drag. */
const DRAG_THRESHOLD_PX = 4;
const AUTOSAVE_DELAY_MS = 400;
const NOTE_MS = 4000;

const IDLE: PlayerAnimation = { state: AnimState.Idle, frame: 0, facingLeft: false };
const NO_BACKGROUND: BackgroundLayer[] = [];
const NO_DECOR: DecorLayers = emptyDecorLayers();
const CURSORS: Record<Handle, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };

/** The draft's entities in the shape the scene composer draws (all at rest: hazards on, doors shut, nothing taken). */
type DraftScene = {
  platformVisualFlags: boolean[];
  entities: Scene['entities'];
  partners: ScenePartner[];
};

const buildDraftScene = (draft: LevelFile): DraftScene => {
  const flag = (box: { position: Vec2; size: Vec2 }, on: boolean): FlagBox => ({ position: box.position, size: box.size, flag: on });
  const cats: CatView[] = (draft.cats ?? []).map((cat) => ({ position: cat.position, size: cat.size, state: CatState.Patrol, facingLeft: cat.faceLeft === true }));
  return {
    platformVisualFlags: (draft.platforms ?? []).map((platform) => platform.visual !== false),
    entities: {
      hazards: (draft.hazards ?? []).map((hazard) => flag(hazard, true)),
      payloads: draft.payload ? [flag(draft.payload, false)] : [],
      terminals: (draft.terminals ?? []).map((terminal) => flag(terminal, false)),
      doors: (draft.doors ?? []).map((door) => flag(door, false)),
      plates: (draft.plates ?? []).map((plate) => flag(plate, false)),
      crates: (draft.crates ?? []).map((crate) => flag(crate, false)),
      collectibles: (draft.collectibles ?? []).map((item) => flag(item, false)),
      cats,
    },
    partners: draft.partner
      ? [{ position: draft.partner, size: DOG_SIZE, animation: IDLE, tint: characterPresentation(1).tint, abilityState: AbilityState.Ready, character: 1 }]
      : [],
  };
};

const sourceTitle = (source: SourceKey, label: string): string => {
  const levelId = sourceLevelId(source);
  if (levelId) return `level ${levelId}`;
  if (source === SHARED_SOURCE) return 'shared level';
  if (source === NEW_SOURCE) return 'new level';
  return label;
};

const LevelEditor = ({ host, mode, requestedLevelId, currentLevelId }: Props) => {
  const [state, dispatch] = useReducer(editorReducer, undefined, initialEditorState);
  const [note, setNote] = useState<string | null>(null);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [playResult, setPlayResult] = useState<MissionResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [arc, setArc] = useState<Vec2[] | null>(null);

  const stateRef = useRef<EditorState>(state);
  const modeRef = useRef<EditorMode>(mode);
  const viewRef = useRef<EditorView>(defaultView());
  const gestureRef = useRef<Gesture | null>(null);
  const hoverRef = useRef<Selection | null>(null);
  const cursorRef = useRef<Vec2 | null>(null);
  const arcRef = useRef<Vec2[] | null>(null);
  const arcGameRef = useRef<GamePort | null>(null);
  const layersRef = useRef<{ background: BackgroundLayer[]; decor: DecorLayers } | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fileHandleRef = useRef<LevelFileHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileInputResolve = useRef<((file: File | null) => void) | null>(null);
  const playLevelRef = useRef<LevelFile | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);

  useEffect(() => { stateRef.current = state; });
  useEffect(() => { modeRef.current = mode; }, [mode]);

  const draft = currentDraft(state);
  const present = state.history.present;
  const issues = useMemo(() => validateLevel(present), [present]);
  const counts = useMemo(() => entityCounts(draft), [draft]);
  const levels = host.levels();

  const showNote = useCallback((text: string) => {
    setNote(text);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  const commit = useCallback((next: LevelFile, selection?: Selection | null) => dispatch({ type: 'commit', draft: next, selection }), []);

  const aspect = () => host.canvas.clientWidth / Math.max(1, host.canvas.clientHeight);
  const pixel = () => worldPerPixel(viewRef.current, host.canvas.clientWidth);

  const frameDraft = useCallback((level: LevelFile) => {
    const extent = draftExtent(level);
    if (!extent) { viewRef.current = defaultView(); return; }
    const canvas = host.canvas.getBoundingClientRect();
    const area = { left: 0, top: 0, right: canvas.width, bottom: canvas.height };
    // Keep the level clear of the panels over the canvas.
    const root = rootRef.current;
    const edge = (selector: string) => root?.querySelector(selector)?.getBoundingClientRect() ?? null;
    const toolbar = edge('.editor-toolbar');
    const palette = edge('.editor-palette');
    const inspector = edge('.editor-inspector');
    const status = edge('.editor-status');
    if (toolbar) area.top = Math.max(area.top, toolbar.bottom - canvas.top);
    if (palette) area.left = Math.max(area.left, palette.right - canvas.left);
    if (inspector) area.right = Math.min(area.right, inspector.left - canvas.left);
    if (status) area.bottom = Math.min(area.bottom, status.top - canvas.top);
    viewRef.current = frameRectIn(extent, canvas.width, canvas.height, area);
  }, [host]);

  // --- opening ---------------------------------------------------------------------------------------------------------

  const open = useCallback((json: unknown, source: SourceKey, label: string, options: { restored?: boolean; frame?: boolean } = {}) => {
    const { draft: opened, issues: openIssues } = openDraft(json);
    // Keep the draft being left now, not after the autosave delay (which this switch would cancel).
    const leaving = stateRef.current;
    let store = loadStore(browserStorage());
    if (isDirty(leaving)) store = withDraft(store, leaving.source, leaving.history.present, Date.now());
    saveStore(browserStorage(), withLast(store, source));
    // A restored autosave differs from its file by definition: nothing counts as saved.
    dispatch({ type: 'open', draft: opened, source, label, issues: openIssues, restored: options.restored, saved: options.restored ? null : opened });
    fileHandleRef.current = null;
    if (options.frame !== false) frameDraft(opened);
  }, [frameDraft]);

  const openLevel = useCallback(async (levelId: string, options: { ignoreAutosave?: boolean } = {}) => {
    const source = levelSource(levelId);
    const stored = loadStore(browserStorage()).drafts[source];
    if (stored && !options.ignoreAutosave) {
      open(stored.level, source, levelId, { restored: true });
      showNote(`Restored your unsaved draft of ${levelId} (Revert goes back to the file).`);
      return;
    }
    setLoading(true);
    try {
      open(await host.fetchLevel(levelId), source, levelId);
    } catch (error) {
      showNote(`Could not open ${levelId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(false);
    }
  }, [host, open, showNote]);

  // What to open first: a shared link, else ?edit=<id>, else the draft edited last, else the level the game is on.
  const openedOnce = useRef(false);
  useEffect(() => {
    if (openedOnce.current) return;
    openedOnce.current = true;
    void (async () => {
      const code = readShareCode(window.location.hash);
      if (code) {
        const shared = await decodeLevelShare(code);
        if (shared.ok) {
          open(shared.level, SHARED_SOURCE, 'shared level');
          if (shared.warnings.length > 0) showNote(shared.warnings.join(' '));
          setLoading(false);
          return;
        }
        showNote(`Could not open the shared level: ${shared.error}`);
      }
      if (requestedLevelId) {
        await openLevel(requestedLevelId);
        setLoading(false);
        return;
      }
      const store = loadStore(browserStorage());
      const last = store.last && store.drafts[store.last] ? store.last : null;
      if (last) {
        open(store.drafts[last].level, last, sourceLevelId(last) ?? last.replace(/^file:/, ''), { restored: true });
        setLoading(false);
        return;
      }
      await openLevel(currentLevelId);
      setLoading(false);
    })();
  }, [currentLevelId, open, openLevel, requestedLevelId, showNote]);

  // --- autosave ----------------------------------------------------------------------------------------------------------

  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => {
      const storage = browserStorage();
      const store = loadStore(storage);
      // Back where it was opened or saved: nothing to keep.
      const next = isDirty(state) ? withDraft(store, state.source, present, Date.now()) : withLast(withoutDraft(store, state.source), state.source);
      saveStore(storage, next);
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loading, present, state]);

  // --- the draft's textures and the launcher arc ------------------------------------------------------------------------

  const backgroundKey = present.backgroundLayers;
  const decorKey = present.decor;
  const boundsKey = present.bounds;
  useEffect(() => {
    let current = true;
    const normalized = normalizeLevelData({ backgroundLayers: backgroundKey, decor: decorKey, bounds: boundsKey, platforms: [] });
    void Promise.all([host.loadBackgroundLayers(normalized.backgroundLayers), host.loadDecorLayers(normalized.decor)])
      .then(([background, decor]) => { if (current) layersRef.current = { background, decor }; })
      .catch((error: unknown) => console.warn('[editor] background or decor failed to load', error));
    return () => { current = false; };
  }, [host, backgroundKey, decorKey, boundsKey]);

  useEffect(() => {
    const game = new host.module.Game();
    arcGameRef.current = game;
    return () => {
      arcGameRef.current = null;
      game.delete();
    };
  }, [host]);

  const selection = state.selection;
  useEffect(() => {
    const game = arcGameRef.current;
    const points = game && selection?.kind === 'launchers' ? launcherArc(host.module, game, draft, selection.index) : null;
    arcRef.current = points;
    setArc(points);
  }, [host, draft, selection]);

  // --- drawing -----------------------------------------------------------------------------------------------------------

  const sceneCache = useRef<{ draft: LevelFile; scene: DraftScene } | null>(null);
  useEffect(() => {
    host.setDecorator((scene) => {
      if (modeRef.current !== 'edit') return;
      const s = stateRef.current;
      const level = gestureRef.current && 'preview' in gestureRef.current && gestureRef.current.preview ? gestureRef.current.preview : currentDraft(s);
      if (sceneCache.current?.draft !== level) sceneCache.current = { draft: level, scene: buildDraftScene(level) };
      const built = sceneCache.current.scene;
      const view = viewRef.current;
      const canvas = host.canvas;
      const px = worldPerPixel(view, canvas.clientWidth);
      const height = viewHeight(view, canvas.clientWidth / Math.max(1, canvas.clientHeight));

      scene.camera = view.center;
      scene.viewWidth = view.width;
      scene.platforms = level.platforms ?? [];
      scene.platformVisualFlags = built.platformVisualFlags;
      scene.brokenPlatforms = [];
      scene.goals = level.goals ?? [];
      scene.launchers = level.launchers ?? [];
      scene.entities = built.entities;
      scene.partners = built.partners;
      scene.ghosts = [];
      scene.particles = [];
      if (!s.art) {
        scene.backgroundLayers = NO_BACKGROUND;
        scene.decorLayers = NO_DECOR;
      } else if (layersRef.current) {
        scene.backgroundLayers = layersRef.current.background;
        scene.decorLayers = layersRef.current.decor;
      }
      if (level.spawn) {
        scene.player.position = level.spawn;
        scene.player.size = DOG_SIZE;
        scene.player.animation = IDLE;
        scene.player.tint = characterPresentation(0).tint;
        scene.player.character = 0;
        scene.player.abilityState = AbilityState.Ready;
      } else {
        scene.player.animation = null;
      }
      scene.authoring = s.grid ? { grid: true, gridStep: visibleGridStep(gridStep(s), px), strongOutlines: false, snapMarker: null } : null;
      const gesture = gestureRef.current;
      const placement = gesture?.kind === 'place' && gesture.dragged && (isBoxKind(gesture.tool) || gesture.tool === 'payload')
        ? { kind: gesture.tool, box: boxFromCorners(gesture.from, gesture.to, gridStep(s)) }
        : null;
      scene.quads = buildOverlay({
        draft: level,
        px,
        view: { min: { x: view.center.x - view.width / 2, y: view.center.y - height / 2 }, max: { x: view.center.x + view.width / 2, y: view.center.y + height / 2 } },
        selection: s.selection,
        hover: hoverRef.current,
        arc: arcRef.current,
        placement,
      });

      const status = statusRef.current;
      if (status) {
        const cursor = cursorRef.current;
        const text = `${cursor ? `x ${cursor.x.toFixed(2)}  y ${cursor.y.toFixed(2)}` : 'x -  y -'}   view ${view.width.toFixed(1)} units`;
        if (status.textContent !== text) status.textContent = text;
      }
    });
    return () => host.setDecorator(null);
  }, [host]);

  // --- playtest ----------------------------------------------------------------------------------------------------------

  const playtest = useCallback((from: 'spawn' | 'cursor') => {
    const s = stateRef.current;
    const level = currentDraft(s);
    const cursor = cursorRef.current;
    const played = from === 'cursor' && cursor ? { ...level, spawn: snapVec(cursor, 0.05) } : level;
    playLevelRef.current = played;
    gestureRef.current = null;
    setPlayResult(null);
    modeRef.current = 'playtest';
    void host.playtest(played, level.name?.trim() || 'Draft');
  }, [host]);

  const backToEditing = useCallback(() => {
    modeRef.current = 'edit';
    setPlayResult(null);
    host.setMode('edit');
    host.canvas.focus({ preventScroll: true });
  }, [host]);

  useEffect(() => {
    host.setListener({
      onShellAction: (action) => {
        if (modeRef.current !== 'playtest') return;
        if (action === 'pause') backToEditing();
        else if (playLevelRef.current) {
          setPlayResult(null);
          void host.playtest(playLevelRef.current, playLevelRef.current.name?.trim() || 'Draft');
        }
      },
      onPlaytestComplete: (run) => setPlayResult(run),
    });
    return () => host.setListener(null);
  }, [host, backToEditing]);

  // --- canvas tools ------------------------------------------------------------------------------------------------------

  useEffect(() => {
    const canvas = host.canvas;
    const pointer = (e: { clientX: number; clientY: number }) => {
      const rect = canvas.getBoundingClientRect();
      const u = (e.clientX - rect.left - canvas.clientLeft) / Math.max(1, canvas.clientWidth);
      const v = (e.clientY - rect.top - canvas.clientTop) / Math.max(1, canvas.clientHeight);
      return toWorld(viewRef.current, u, v, aspect());
    };
    const snapStep = (e: { altKey: boolean }) => {
      const s = stateRef.current;
      // Alt flips snapping for one drag.
      return s.grid !== e.altKey ? gridStep(s) : 0;
    };
    const previewOf = (gesture: Gesture | null) => (gesture && 'preview' in gesture ? gesture.preview : null);
    const setCursor = (cursor: string) => { if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor; };

    const updateHover = (p: Vec2) => {
      const s = stateRef.current;
      const level = currentDraft(s);
      const px = pixel();
      if (s.tool) {
        hoverRef.current = null;
        setCursor('crosshair');
        return;
      }
      const selected = s.selection ? entityBox(level, s.selection) : null;
      const resizable = s.selection && (isBoxKind(s.selection.kind) || s.selection.kind === 'payload');
      const handle = selected && resizable ? handleAt(selected, p, HANDLE_RADIUS_PX * px) : null;
      if (handle) {
        hoverRef.current = null;
        setCursor(CURSORS[handle]);
        return;
      }
      if (s.selection && patrolEndAt(level, s.selection, p, HANDLE_RADIUS_PX * px) !== null) {
        hoverRef.current = null;
        setCursor('move');
        return;
      }
      hoverRef.current = hitTest(level, p, PICK_SLOP_PX * px);
      setCursor(hoverRef.current ? 'move' : 'grab');
    };

    const onPointerDown = (e: PointerEvent) => {
      if (modeRef.current !== 'edit' || gestureRef.current) return;
      canvas.focus({ preventScroll: true });
      const p = pointer(e);
      const s = stateRef.current;
      const level = s.history.present;
      const px = pixel();
      let gesture: Gesture;
      if (e.button === 1 || e.button === 2) {
        gesture = { kind: 'pan', pointerId: e.pointerId, last: { x: e.clientX, y: e.clientY } };
      } else if (e.button !== 0) {
        return;
      } else if (s.tool) {
        const at = snapVec(p, snapStep(e));
        gesture = { kind: 'place', pointerId: e.pointerId, tool: s.tool, from: at, to: at, screen: { x: e.clientX, y: e.clientY }, dragged: false };
      } else {
        const selected = s.selection ? entityBox(level, s.selection) : null;
        const resizable = s.selection && (isBoxKind(s.selection.kind) || s.selection.kind === 'payload');
        const handle = selected && resizable ? handleAt(selected, p, HANDLE_RADIUS_PX * px) : null;
        const end = s.selection ? patrolEndAt(level, s.selection, p, HANDLE_RADIUS_PX * px) : null;
        if (s.selection && selected && handle) {
          gesture = { kind: 'resize', pointerId: e.pointerId, selection: s.selection, start: level, box: selected, handle, preview: null };
        } else if (s.selection && end !== null) {
          gesture = { kind: 'patrol', pointerId: e.pointerId, selection: s.selection, start: level, end, preview: null };
        } else {
          const hit = hitTest(level, p, PICK_SLOP_PX * px);
          const box = hit ? entityBox(level, hit) : null;
          dispatch({ type: 'select', selection: hit });
          gesture = hit && box
            ? { kind: 'move', pointerId: e.pointerId, selection: hit, start: level, origin: box.position, grab: p, preview: null }
            : { kind: 'pan', pointerId: e.pointerId, last: { x: e.clientX, y: e.clientY } };
        }
      }
      gestureRef.current = gesture;
      if (gesture.kind === 'pan') setCursor('grabbing');
      canvas.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    };

    const onPointerMove = (e: PointerEvent) => {
      const p = pointer(e);
      cursorRef.current = p;
      const gesture = gestureRef.current;
      if (modeRef.current !== 'edit') return;
      if (!gesture) {
        updateHover(p);
        return;
      }
      if (gesture.pointerId !== e.pointerId) return;
      const stepSize = snapStep(e);
      switch (gesture.kind) {
        case 'pan': {
          const view = viewRef.current;
          const scale = view.width / Math.max(1, canvas.clientWidth);
          viewRef.current = { ...view, center: { x: view.center.x - (e.clientX - gesture.last.x) * scale, y: view.center.y + (e.clientY - gesture.last.y) * scale } };
          gesture.last = { x: e.clientX, y: e.clientY };
          return;
        }
        case 'move': {
          const target = { x: gesture.origin.x + snap(p.x - gesture.grab.x, stepSize), y: gesture.origin.y + snap(p.y - gesture.grab.y, stepSize) };
          gesture.preview = moveEntity(gesture.start, gesture.selection, target);
          break;
        }
        case 'resize':
          gesture.preview = setEntityBox(gesture.start, gesture.selection, resizeBox(gesture.box, gesture.handle, snapVec(p, stepSize), stepSize || 0.05));
          break;
        case 'patrol':
          gesture.preview = setPatrolEnd(gesture.start, gesture.selection, gesture.end, snapVec(p, stepSize));
          break;
        case 'place':
          gesture.to = snapVec(p, stepSize);
          gesture.dragged ||= Math.hypot(e.clientX - gesture.screen.x, e.clientY - gesture.screen.y) > DRAG_THRESHOLD_PX;
          return;
      }
      dispatch({ type: 'preview', draft: previewOf(gesture) });
    };

    const finish = (e: PointerEvent, cancelled: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      gestureRef.current = null;
      canvas.releasePointerCapture?.(e.pointerId);
      const s = stateRef.current;
      if (cancelled) {
        dispatch({ type: 'preview', draft: null });
        return;
      }
      if (gesture.kind === 'place') {
        const level = s.history.present;
        const added = gesture.dragged && (isBoxKind(gesture.tool) || gesture.tool === 'payload')
          ? addEntity(level, gesture.tool, boxFromCorners(gesture.from, gesture.to, gridStep(s)))
          : addEntityAt(level, gesture.tool, gesture.from);
        commit(added.draft, added.selection);
        // Shift keeps the tool for another one.
        if (!e.shiftKey) dispatch({ type: 'tool', tool: null });
      } else if (gesture.kind !== 'pan' && gesture.preview && gesture.preview !== s.history.present) {
        commit(gesture.preview);
      } else {
        dispatch({ type: 'preview', draft: null });
      }
      updateHover(pointer(e));
    };
    const onPointerUp = (e: PointerEvent) => finish(e, false);
    const onPointerCancel = (e: PointerEvent) => finish(e, true);
    const onPointerLeave = () => {
      if (!gestureRef.current) {
        cursorRef.current = null;
        hoverRef.current = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (modeRef.current !== 'edit') return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      viewRef.current = zoomAround(viewRef.current, pointer(e), Math.exp(delta * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    const onContextMenu = (e: MouseEvent) => { if (modeRef.current === 'edit') e.preventDefault(); };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.style.cursor = '';
    };
    // aspect / pixel read the canvas and the view refs at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, commit]);

  // --- commands ----------------------------------------------------------------------------------------------------------

  const duplicate = useCallback(() => {
    const s = stateRef.current;
    if (!s.selection) return;
    const copy = duplicateEntity(s.history.present, s.selection, { x: Math.max(gridStep(s), 0.5), y: 0 });
    if (copy) commit(copy.draft, copy.selection);
  }, [commit]);

  const zoom = useCallback((factor: number) => {
    viewRef.current = zoomAround(viewRef.current, viewRef.current.center, factor);
  }, []);

  const exportText = () => formatLevel(stateRef.current.history.present);

  const save = useCallback(async () => {
    const s = stateRef.current;
    const text = formatLevel(s.history.present);
    const name = levelFileName(s.history.present, sourceLevelId(s.source) ?? 'level');
    if (!canSaveInPlace()) {
      downloadText(text, name);
      dispatch({ type: 'saved', draft: s.history.present });
      showNote(`Downloaded ${name}.`);
      return;
    }
    try {
      const handle = await saveToFile(text, name, fileHandleRef.current);
      fileHandleRef.current = handle;
      dispatch({ type: 'saved', draft: s.history.present, source: fileSource(handle.name), label: handle.name });
      showNote(`Saved ${handle.name}.`);
    } catch (error) {
      if (!isAbort(error)) showNote(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [showNote]);

  const download = () => {
    const s = stateRef.current;
    const name = levelFileName(s.history.present, sourceLevelId(s.source) ?? 'level');
    downloadText(exportText(), name);
    showNote(`Downloaded ${name}.`);
  };

  const openFile = async () => {
    try {
      const picked = await pickLevelFile(() => new Promise<File | null>((resolve) => {
        fileInputResolve.current = resolve;
        fileInputRef.current?.click();
      }));
      if (!picked) return;
      let json: unknown;
      try {
        json = JSON.parse(await picked.file.text());
      } catch {
        showNote(`${picked.file.name} is not valid JSON.`);
        return;
      }
      open(json, fileSource(picked.file.name), picked.file.name);
      fileHandleRef.current = picked.handle;
    } catch (error) {
      if (!isAbort(error)) showNote(`Could not open the file: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const newLevel = () => {
    const store = loadStore(browserStorage());
    if (store.drafts[NEW_SOURCE] && !window.confirm('Start a new level? The unsaved new level you were editing will be replaced.')) return;
    saveStore(browserStorage(), withoutDraft(store, NEW_SOURCE));
    open(emptyDraft(), NEW_SOURCE, 'new level');
  };

  const revert = () => {
    const levelId = sourceLevelId(stateRef.current.source);
    if (!levelId) return;
    saveStore(browserStorage(), withoutDraft(loadStore(browserStorage()), levelSource(levelId)));
    void openLevel(levelId, { ignoreAutosave: true });
  };

  const share = async () => {
    try {
      const code = await encodeLevelShare(stateRef.current.history.present);
      const url = shareUrl(window.location.href, code);
      setShareLink(url);
      try {
        await navigator.clipboard.writeText(url);
        showNote(`Link copied (${url.length} characters): it plays the level.`);
      } catch {
        showNote('Copy the link below.');
      }
    } catch (error) {
      showNote(error instanceof Error ? error.message : String(error));
    }
  };

  // --- keyboard ----------------------------------------------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modeRef.current !== 'edit' || isFormControl(e.target)) return;
      const s = stateRef.current;
      const command = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (command) {
        if (key === 'z') dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
        else if (key === 'y') dispatch({ type: 'redo' });
        else if (key === 'd') duplicate();
        else if (key === 's') void save();
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey) return;
      const nudge = (dx: number, dy: number) => {
        e.preventDefault();
        const distance = (e.shiftKey ? 10 : 1) * (gridStep(s) || 0.1);
        if (s.selection) {
          const box = entityBox(s.history.present, s.selection);
          if (box) commit(moveEntity(s.history.present, s.selection, { x: box.position.x + dx * distance, y: box.position.y + dy * distance }));
        } else {
          const view = viewRef.current;
          viewRef.current = { ...view, center: { x: view.center.x + dx * view.width * 0.1, y: view.center.y + dy * view.width * 0.1 } };
        }
      };
      switch (e.key) {
        case 'Escape':
          if (gestureRef.current) return;
          if (s.tool) dispatch({ type: 'tool', tool: null });
          else dispatch({ type: 'select', selection: null });
          return;
        case 'Delete':
        case 'Backspace':
          if (s.selection) {
            e.preventDefault();
            commit(removeEntity(s.history.present, s.selection), null);
          }
          return;
        case 'ArrowLeft': nudge(-1, 0); return;
        case 'ArrowRight': nudge(1, 0); return;
        case 'ArrowUp': nudge(0, 1); return;
        case 'ArrowDown': nudge(0, -1); return;
        case '+':
        case '=': zoom(1 / 1.25); return;
        case '-':
        case '_': zoom(1.25); return;
        default:
          break;
      }
      if (e.repeat) return;
      if (key === 'b') dispatch({ type: 'art', art: !s.art });
      else if (key === 'g') dispatch(e.shiftKey ? { type: 'grid', grid: true, stepIndex: s.gridStepIndex + 1 } : { type: 'grid', grid: !s.grid });
      else if (key === 'p') playtest(e.shiftKey || !cursorRef.current ? 'spawn' : 'cursor');
      else if (key === 'f') frameDraft(s.history.present);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commit, duplicate, frameDraft, playtest, save, zoom]);

  // --- panels ------------------------------------------------------------------------------------------------------------

  if (mode === 'playtest') {
    return (
      <div className="editor editor--playtest">
        <div className="editor-panel editor-banner" data-testid="editor-playtest">
          {playResult
            ? <span data-testid="playtest-result">Goal reached in {formatMissionTime(playResult.ticks)}, {playResult.respawns} respawn{playResult.respawns === 1 ? '' : 's'}.</span>
            : <span>Playtesting {draft.name?.trim() || 'the draft'}.</span>}
          <span className="editor-banner__keys">Esc: back to editing · R: play again</span>
          <button type="button" className="editor-button" data-testid="playtest-stop" onClick={backToEditing}>Back to editing</button>
        </div>
      </div>
    );
  }

  const dirty = isDirty(state);
  const sourceId = sourceLevelId(state.source);
  return (
    <div className="editor" data-testid="level-editor" ref={rootRef}>
      <div className="editor-panel editor-toolbar" role="toolbar" aria-label="Level editor">
        <select
          className="editor-input"
          data-testid="editor-open-level"
          value={sourceId ?? ''}
          onChange={(e) => { if (e.currentTarget.value) void openLevel(e.currentTarget.value); }}
          title="Open a level of the game (your unsaved changes to each are kept)"
        >
          {!sourceId && <option value="">{sourceTitle(state.source, state.sourceLabel)}</option>}
          {levels.map((level) => <option key={level.id} value={level.id}>{level.name ?? level.id}</option>)}
        </select>
        <button type="button" className="editor-button" onClick={newLevel}>New</button>
        <button type="button" className="editor-button" onClick={() => void openFile()}>Open file…</button>
        <button type="button" className="editor-button" data-testid="editor-save" onClick={() => void save()} title={canSaveInPlace() ? 'Save to a file (Ctrl+S)' : 'Download the level file (Ctrl+S)'}>
          {canSaveInPlace() ? 'Save' : 'Save (download)'}
        </button>
        {canSaveInPlace() && <button type="button" className="editor-button" onClick={download}>Download</button>}
        <button type="button" className="editor-button" data-testid="editor-share" onClick={() => void share()} title="Copy a link that plays this level">Share link</button>
        {sourceId && state.restored && <button type="button" className="editor-button" onClick={revert} title="Drop your changes and reload the level file">Revert</button>}
        <span className="editor-toolbar__sep" />
        <button type="button" className="editor-button" data-testid="editor-undo" disabled={state.history.past.length === 0} onClick={() => dispatch({ type: 'undo' })} title="Ctrl+Z">Undo</button>
        <button type="button" className="editor-button" data-testid="editor-redo" disabled={state.history.future.length === 0} onClick={() => dispatch({ type: 'redo' })} title="Ctrl+Shift+Z / Ctrl+Y">Redo</button>
        <span className="editor-toolbar__sep" />
        <label className="editor-check" title="G; Alt while dragging flips snapping">
          <input type="checkbox" checked={state.grid} onChange={(e) => dispatch({ type: 'grid', grid: e.currentTarget.checked })} />
          grid
        </label>
        <select className="editor-input" value={state.gridStepIndex} onChange={(e) => dispatch({ type: 'grid', stepIndex: Number(e.currentTarget.value) })} title="Snap step (Shift+G)">
          {EDITOR_GRID_STEPS.map((value, index) => <option key={value} value={index}>{value}</option>)}
        </select>
        <label className="editor-check" title="Draw the background and decor (B)">
          <input type="checkbox" checked={state.art} data-testid="editor-art" onChange={(e) => dispatch({ type: 'art', art: e.currentTarget.checked })} />
          art
        </label>
        <button type="button" className="editor-button" onClick={() => frameDraft(stateRef.current.history.present)} title="Show the whole level (F)">Fit</button>
        <span className="editor-toolbar__sep" />
        <button type="button" className="editor-button editor-button--primary" data-testid="editor-play" onClick={() => playtest('spawn')} title="Play the draft from the spawn (Shift+P); P plays from the mouse pointer">▶ Play</button>
        <span className="editor-toolbar__status" data-testid="editor-source">
          {sourceTitle(state.source, state.sourceLabel)}{dirty ? ' • unsaved' : ''}{loading ? ' • loading…' : ''}
        </span>
        <a className="editor-button editor-link" href="./" title="Back to the game">Exit</a>
      </div>

      <nav className="editor-panel editor-palette" aria-label="Entities" data-testid="editor-palette">
        {ENTITY_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className={`editor-tool${state.tool === kind ? ' editor-tool--active' : ''}`}
            aria-pressed={state.tool === kind}
            data-testid={`tool-${kind}`}
            title={`${KIND_INFO[kind].hint} Click the canvas to place one${isBoxKind(kind) ? ', or drag to draw its box' : ''}; Shift keeps the tool.`}
            onClick={() => dispatch({ type: 'tool', tool: state.tool === kind ? null : kind })}
          >
            <span className={`editor-swatch editor-swatch--${kind}`} />
            {KIND_INFO[kind].label}
            <span className="editor-tool__count">{counts[kind] || ''}</span>
          </button>
        ))}
      </nav>

      <Inspector
        draft={draft}
        selection={state.selection}
        issues={issues}
        openIssues={state.openIssues}
        onChange={commit}
        onSelect={(next) => dispatch({ type: 'select', selection: next })}
        onDuplicate={duplicate}
      />

      <div className="editor-panel editor-status">
        <div ref={statusRef} data-testid="editor-cursor" />
        <div className="editor-status__help">
          drag: move / pan • wheel: zoom • Del • Ctrl+Z / Ctrl+Y • Ctrl+D • arrows: nudge • G: grid • B: art • F: fit • P: play from pointer
          {arc && arc.length > 1 && ` • arc ${arc.length - 1} ticks`}
        </div>
        {note && <div className="editor-status__note" role="status" data-testid="editor-note">{note}</div>}
        {shareLink && (
          <input className="editor-input editor-share-link" readOnly value={shareLink} data-testid="editor-share-link" onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="editor-file-input"
        onChange={(e) => {
          fileInputResolve.current?.(e.currentTarget.files?.[0] ?? null);
          fileInputResolve.current = null;
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
};

export default LevelEditor;
