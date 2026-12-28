import { DEFAULT_LASER_OPTIONS, DEFAULT_VINYL_CONFIG, createDefaultLayers } from '../layers';
import { CadShape, KerfboundProject, LaserJobOptions, LayerConfig, MachineMode, VinylConfig } from '../types';
import { draft } from './persist';
import { createStore, useStore } from './store';
import { zoomFit } from './ui';

/** Det, der kan fortrydes. */
export interface Content {
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  /** Lag, der vises på listen, også når de er tomme. */
  pinnedLayers: number[];
  vinyl: VinylConfig;
  laserOptions: LaserJobOptions;
}

/** Laser og vinyl har hver sin arbejdsplads med egen tegning og egen fortryd-historik. */
export interface Workspace extends Content {
  projectId: string | null;
  /** Serverens tidsstempel for den udgave, vi har. Bruges til at opdage ændringer fra en anden enhed. */
  baseVersion: number | null;
  name: string;
  notes: string;
  activeLayer: number;
  selected: string[];
  past: Content[];
  future: Content[];
  /** Der er ændringer, som ikke er gemt som projekt. */
  dirty: boolean;
}

interface DocState {
  mode: MachineMode;
  laser: Workspace;
  vinyl: Workspace;
  ready: boolean;
  /** Sat, når kladden ikke kunne gemmes i browseren. */
  draftError: boolean;
}

export const UNTITLED = 'Uden navn';
const HISTORY = 100;

const blank = (): Workspace => ({
  projectId: null,
  baseVersion: null,
  name: UNTITLED,
  notes: '',
  shapes: [],
  layers: createDefaultLayers(),
  pinnedLayers: [1, 0],
  activeLayer: 0,
  vinyl: DEFAULT_VINYL_CONFIG,
  laserOptions: DEFAULT_LASER_OPTIONS,
  selected: [],
  past: [],
  future: [],
  dirty: false,
});

const startMode = (() => {
  try { return localStorage.getItem('kerfbound.mode') === 'vinyl' ? 'vinyl' : 'laser'; } catch { return 'laser'; }
})();

export const doc = createStore<DocState>({
  mode: startMode, laser: blank(), vinyl: blank(), ready: false, draftError: false,
});

export const work = (): Workspace => doc.get()[doc.get().mode];
export const useMode = () => useStore(doc, (s) => s.mode);
/** Læser fra den arbejdsplads, der vises. */
export const useWork = <S,>(select: (w: Workspace) => S) => useStore(doc, (s) => select(s[s.mode]));

const patchWork = (patch: Partial<Workspace>) => {
  const { mode } = doc.get();
  doc.set((s) => ({ [mode]: { ...s[mode], ...patch } }) as Partial<DocState>);
};

const contentOf = (w: Workspace): Content => ({
  shapes: w.shapes, layers: w.layers, pinnedLayers: w.pinnedLayers, vinyl: w.vinyl, laserOptions: w.laserOptions,
});

let lastEdit: { key: string; at: number; mode: MachineMode } | null = null;

/**
 * Ændrer tegningen som ét trin, der kan fortrydes. Gentagne ændringer med samme `key` inden for
 * kort tid (fx en skyder, der trækkes) samles til ét trin.
 */
export function edit(patch: Partial<Content>, opts: { select?: string[]; key?: string } = {}) {
  const w = work();
  const { mode } = doc.get();
  const now = Date.now();
  const merge = opts.key !== undefined && lastEdit?.key === opts.key && lastEdit.mode === mode && now - lastEdit.at < 900;
  lastEdit = opts.key === undefined ? null : { key: opts.key, at: now, mode };
  patchWork({
    ...patch,
    ...(opts.select ? { selected: opts.select } : {}),
    past: merge ? w.past : [...w.past.slice(1 - HISTORY), contentOf(w)],
    future: [],
    dirty: true,
  });
}

export const editShapes = (shapes: CadShape[], opts?: { select?: string[]; key?: string }) => edit({ shapes }, opts);

function step(from: 'past' | 'future', to: 'past' | 'future') {
  const w = work();
  const list = w[from];
  if (list.length === 0) return;
  const target = from === 'past' ? list[list.length - 1] : list[0];
  const rest = from === 'past' ? list.slice(0, -1) : list.slice(1);
  const here = contentOf(w);
  const ids = new Set(target.shapes.map((s) => s.id));
  lastEdit = null;
  patchWork({
    ...target,
    [from]: rest,
    [to]: to === 'past' ? [...w.past, here] : [here, ...w.future],
    selected: w.selected.filter((id) => ids.has(id)),
    dirty: true,
  });
}
export const undo = () => step('past', 'future');
export const redo = () => step('future', 'past');

export const select = (ids: string[]) => patchWork({ selected: ids });
export const setActiveLayer = (activeLayer: number) => patchWork({ activeLayer });
export const setNotes = (notes: string) => patchWork({ notes, dirty: true });
export const setProjectName = (name: string) => patchWork({ name: name.trim() || UNTITLED, dirty: true });

export function setMode(mode: MachineMode) {
  if (mode === doc.get().mode) return;
  lastEdit = null;
  doc.set({ mode });
  try { localStorage.setItem('kerfbound.mode', mode); } catch { /* privat vindue */ }
  zoomFit();
}

export const updateLayer = (id: number, patch: Partial<LayerConfig>) => {
  const { layers } = work();
  edit({ layers: { ...layers, [id]: { ...layers[id], ...patch } } }, { key: `lag-${id}-${Object.keys(patch).sort().join()}` });
};
export const updateVinyl = (patch: Partial<VinylConfig>) =>
  edit({ vinyl: { ...work().vinyl, ...patch } }, { key: `vinyl-${Object.keys(patch).sort().join()}` });
export const updateLaserOptions = (patch: Partial<LaserJobOptions>) =>
  edit({ laserOptions: { ...work().laserOptions, ...patch } }, { key: `laser-${Object.keys(patch).sort().join()}` });

/** Skifter til et andet projekt. Fortryd starter forfra, så to projekter aldrig blandes. */
export function loadProject(p: KerfboundProject & { id?: string; updated_at?: number }, dirty = false) {
  const base = blank();
  lastEdit = null;
  const used = new Set(p.shapes.map((s) => s.layerId));
  doc.set({
    mode: p.mode,
    [p.mode]: {
      ...base,
      projectId: p.id ?? null,
      baseVersion: p.updated_at ?? null,
      name: p.name || UNTITLED,
      notes: p.notes ?? '',
      shapes: p.shapes,
      layers: { ...base.layers, ...p.layers },
      pinnedLayers: Array.from(new Set([...base.pinnedLayers, ...used])),
      vinyl: { ...base.vinyl, ...p.vinyl },
      laserOptions: { ...base.laserOptions, ...p.laserOptions },
      dirty,
    },
  } as Partial<DocState>);
  try { localStorage.setItem('kerfbound.mode', p.mode); } catch { /* privat vindue */ }
  zoomFit();
}

export function newProject(shapes: CadShape[] = [], name = UNTITLED, layers?: Record<number, LayerConfig>) {
  const { mode } = doc.get();
  const { vinyl, laserOptions } = work();
  loadProject({ format: 'kerfbound-v2', name, mode, shapes, layers: layers ?? createDefaultLayers(), vinyl, laserOptions }, shapes.length > 0);
}

export const toProject = (w: Workspace = work(), mode = doc.get().mode): KerfboundProject => ({
  format: 'kerfbound-v2', name: w.name, mode, shapes: w.shapes, layers: w.layers, vinyl: w.vinyl,
  laserOptions: w.laserOptions, notes: w.notes || undefined,
});

const CONTENT_KEYS = ['shapes', 'layers', 'vinyl', 'laserOptions'] as const;

/** Er der ændret noget, mens `saved` blev sendt, er projektet stadig ikke gemt. */
export function markSaved(mode: MachineMode, saved: Workspace, id: string, version: number) {
  const now = doc.get()[mode];
  const same = CONTENT_KEYS.every((k) => now[k] === saved[k]) && now.name === saved.name && now.notes === saved.notes;
  doc.set({ [mode]: { ...now, projectId: id, baseVersion: version, dirty: !same } } as Partial<DocState>);
}

/* ---------- Kladde: hele arbejdspladsen overlever genindlæsning ---------- */

type Draft = Omit<Workspace, 'past' | 'future' | 'selected'>;
const modes: MachineMode[] = ['laser', 'vinyl'];

const isDraft = (v: unknown): v is Draft =>
  typeof v === 'object' && v !== null && Array.isArray((v as Draft).shapes) && typeof (v as Draft).layers === 'object';

/** Tegningen fra beta.28 og ældre lå i localStorage uden lagindstillinger. */
function oldDraft(): Partial<Workspace> | null {
  try {
    const shapes = JSON.parse(localStorage.getItem('kerfbound-autosave-v2') ?? 'null');
    if (!Array.isArray(shapes)) return null;
    const real = shapes.filter((s: CadShape) => s.name !== 'Eksempelramme' && s.name !== 'Titeltekst');
    return { shapes: real, notes: localStorage.getItem('kerfbound.notes') ?? '', dirty: real.length > 0 };
  } catch {
    return null;
  }
}

export async function restoreDrafts() {
  const patch: Partial<DocState> = { ready: true };
  try {
    for (const mode of modes) {
      const saved = await draft.get<Draft>(mode);
      if (isDraft(saved)) {
        const base = blank();
        patch[mode] = {
          ...base, ...saved,
          layers: { ...base.layers, ...saved.layers },
          vinyl: { ...base.vinyl, ...saved.vinyl },
          laserOptions: { ...base.laserOptions, ...saved.laserOptions },
        };
      } else if (mode === startMode) {
        const old = oldDraft();
        if (old) patch[mode] = { ...blank(), ...old };
      }
    }
  } catch {
    patch.draftError = true;
  }
  doc.set(patch);
  watchDrafts();
}

function watchDrafts() {
  const written: Partial<Record<MachineMode, Workspace>> = { laser: doc.get().laser, vinyl: doc.get().vinyl };
  let timer = 0;
  const write = async () => {
    window.clearTimeout(timer);
    timer = 0;
    for (const mode of modes) {
      const w = doc.get()[mode];
      if (written[mode] === w) continue;
      written[mode] = w;
      const { past: _p, future: _f, selected: _s, ...rest } = w;
      try {
        await draft.set(mode, rest);
        if (doc.get().draftError) doc.set({ draftError: false });
      } catch {
        written[mode] = undefined;
        doc.set({ draftError: true });
      }
    }
  };
  doc.subscribe(() => {
    if (!timer) timer = window.setTimeout(write, 500);
  });
  document.addEventListener('visibilitychange', () => document.hidden && void write());
  window.addEventListener('pagehide', () => void write());
}
