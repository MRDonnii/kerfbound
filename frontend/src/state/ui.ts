import { ReactNode } from 'react';
import { ToolId } from '../types';
import { createStore, useStore } from './store';

export type ThemeChoice = 'auto' | 'dark' | 'light';
export type PanelTab = 'layers' | 'laser' | 'library' | 'camera' | 'console' | 'ai' | 'foil' | 'queue';

/** Vinduer, der åbnes oven på arbejdsfladen. `detail` er fx en hjælpeside, en fane eller et objekt-id. */
export type ModalId =
  | 'preview' | 'projects' | 'templates' | 'generators' | 'trace' | 'settings'
  | 'network' | 'pricing' | 'shortcuts' | 'help' | 'command' | 'pin' | 'offset';

export interface Toast {
  id: number;
  tone: 'ok' | 'info' | 'warn' | 'error';
  text: string;
  action?: { label: string; run: () => void };
}

export interface DialogRequest {
  title: string;
  body?: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  /** Udfyldt, når der skal skrives noget. */
  input?: { label: string; value: string; placeholder?: string; kind?: 'text' | 'number' | 'password'; unit?: string };
  resolve: (value: string | null) => void;
}

interface UiState {
  theme: ThemeChoice;
  /** Det tema, der faktisk vises. */
  shownTheme: 'dark' | 'light';
  tool: ToolId;
  panelTab: { laser: PanelTab; vinyl: PanelTab };
  panelOpen: boolean;
  modal: { id: ModalId; detail?: string } | null;
  toasts: Toast[];
  dialog: DialogRequest | null;
  snapGrid: boolean;
  lockAspect: boolean;
  /** Tælles op, når hele arbejdsfladen skal passes ind på skærmen. */
  fitNonce: number;
  remote: boolean;
  cameraOverlay: boolean;
  cameraNonce: number;
  /** Laserlag eller farve, som nye figurer lægges på. null: vælg efter figurens art. */
}

const read = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
export const remember = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* privat vindue eller fuldt lager */ }
};

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const savedTheme = read('kerfbound.theme') as ThemeChoice | null;
const theme: ThemeChoice = savedTheme && ['auto', 'dark', 'light'].includes(savedTheme) ? savedTheme : 'auto';
const resolveTheme = (t: ThemeChoice): 'dark' | 'light' => (t === 'auto' ? (systemDark.matches ? 'dark' : 'light') : t);

export const ui = createStore<UiState>({
  theme,
  shownTheme: resolveTheme(theme),
  tool: 'select',
  panelTab: { laser: 'layers', vinyl: 'foil' },
  panelOpen: window.innerWidth >= 1100,
  modal: null,
  toasts: [],
  dialog: null,
  snapGrid: read('kerfbound.snap') !== '0',
  lockAspect: true,
  fitNonce: 0,
  remote: window.innerWidth < 700,
  cameraOverlay: false,
  cameraNonce: 0,
});

export const useUi = <S,>(select: (s: UiState) => S) => useStore(ui, select);

const applyTheme = () => {
  const shown = resolveTheme(ui.get().theme);
  document.documentElement.dataset.theme = shown;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', shown === 'dark' ? '#1c1f1d' : '#f5f6f3');
  ui.set({ shownTheme: shown });
};
applyTheme();
systemDark.addEventListener('change', applyTheme);

export function setTheme(next: ThemeChoice) {
  remember('kerfbound.theme', next);
  ui.set({ theme: next });
  applyTheme();
}

export const setTool = (tool: ToolId) => ui.set({ tool });
export const openModal = (id: ModalId, detail?: string) => ui.set({ modal: { id, detail } });
export const closeModal = () => ui.set({ modal: null });
export const openHelp = (topic?: string) => openModal('help', topic);
export const zoomFit = () => ui.set((s) => ({ fitNonce: s.fitNonce + 1 }));

export function showPanel(mode: 'laser' | 'vinyl', tab: PanelTab) {
  ui.set((s) => ({ panelTab: { ...s.panelTab, [mode]: tab }, panelOpen: true }));
}

let toastSeq = 0;
/** Kort besked. Fejl bliver stående, til de lukkes; resten forsvinder selv. */
export function notify(text: string, tone: Toast['tone'] = 'ok', action?: Toast['action']): number {
  const id = ++toastSeq;
  ui.set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text), { id, tone, text, action }].slice(-4) }));
  if (tone !== 'error') {
    window.setTimeout(() => dismissToast(id), Math.max(action ? 8000 : 4000, text.length * 70));
  }
  return id;
}
export const dismissToast = (id: number) => ui.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

export const notifyError = (err: unknown) =>
  notify(err instanceof Error && err.message ? err.message : 'Noget gik galt. Prøv igen.', 'error');

const ask = (req: Omit<DialogRequest, 'resolve'>) =>
  new Promise<string | null>((resolve) => {
    ui.get().dialog?.resolve(null);
    ui.set({ dialog: { ...req, resolve: (v) => { ui.set({ dialog: null }); resolve(v); } } });
  });

/** Spørger før noget, der ikke kan fortrydes, eller som får en maskine til at bevæge sig. */
export const confirmDialog = async (req: { title: string; body?: ReactNode; confirm: string; cancel?: string; danger?: boolean }) =>
  (await ask(req)) !== null;

/** Beder om en tekst eller et tal. null, hvis der fortrydes. */
export const promptDialog = (req: {
  title: string; body?: ReactNode; confirm: string; input: NonNullable<DialogRequest['input']>;
}) => ask(req);
