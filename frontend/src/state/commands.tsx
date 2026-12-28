import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter,
  AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, BookOpen, Boxes, BringToFront, Calculator,
  Clipboard, Copy, CopyPlus, Crop, Crosshair, Download, FilePlus2, FileUp, FlipHorizontal2, FlipVertical2,
  FolderOpen, Focus, Grid3x3, Group, Home, Image, Keyboard, LayoutTemplate, Lock, Magnet, Maximize, MousePointer2,
  MoveRight, PackageOpen, PenTool, Play, QrCode, Redo2, RotateCw, Ruler, Save, Scissors, Search, SendToBack, Settings,
  Slash, Spline, Square, SquareDashed, StopCircle, Sun, Trash2, Type,
  Undo2, Ungroup, Wifi, Circle, Hexagon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { ACCEPT } from '../fileImport';
import type { ToolId } from '../types';
import type { MenuItem } from '../ui';
import { ExcludeIcon, IntersectIcon, SubtractIcon, UnionIcon } from '../ui/icons';
import * as a from './actions';
import { doc, redo, select, undo, work } from './doc';
import { chooseFiles, downloadProject, exportDrawing, openFiles, rename, save, startNew } from './files';
import { downloadGcode, frameLaser } from './jobs';
import { homeLaser, laserPhase, machine, stopAll } from './machine';
import { openHelp, openModal, remember, setTheme, setTool, ui, zoomFit } from './ui';

/**
 * Alle kommandoer ét sted. Menuer, værktøjslinje, søgning, højreklik, tastatur og genvejslisten
 * læser herfra, så de altid hedder det samme og virker ens.
 */
export interface Command {
  label: string;
  group: 'Fil' | 'Redigér' | 'Placér' | 'Form' | 'Indsæt' | 'Værktøj' | 'Vis' | 'Maskine' | 'Hjælp';
  icon: ReactNode;
  run: () => unknown;
  /** Fx »mod+shift+z«. »mod« er ⌘ på Mac og Ctrl ellers. Flere adskilles med mellemrum. */
  keys?: string;
  /** Ekstra ord, som søgningen også finder den på. */
  words?: string;
  /** Må den bruges nu? Ellers en kort grund. */
  enabled?: () => true | string;
  mode?: 'laser' | 'vinyl';
}

const when = (ok: boolean, why: string): true | string => ok || why;
const drawn = () => when(work().shapes.length > 0, 'tegn noget først');
const picked = () => when(work().selected.length > 0, 'marker noget først');
const several = () => when(a.selectedShapes().length > 1, 'marker mindst to figurer');
const image = () => when(a.selectedShapes().some((s) => s.kind === 'image'), 'marker et billede først');
const size = 16;

const tool = (id: ToolId, label: string, icon: ReactNode, keys: string, extra: Partial<Command> = {}): Command => ({
  label, group: 'Værktøj', icon, keys, run: () => setTool(id), ...extra,
});

export const commands = {
  new: { label: 'Nyt projekt', group: 'Fil', icon: <FilePlus2 size={size} />, run: startNew, words: 'tom start forfra' },
  open: { label: 'Åbn projekt …', group: 'Fil', icon: <FolderOpen size={size} />, run: () => openModal('projects'), keys: 'mod+o', words: 'hent gemte' },
  save: { label: 'Gem', group: 'Fil', icon: <Save size={size} />, run: () => save(), keys: 'mod+s', enabled: drawn },
  saveCopy: { label: 'Gem en kopi …', group: 'Fil', icon: <CopyPlus size={size} />, run: () => save({ asCopy: true }), keys: 'mod+shift+s', enabled: drawn, words: 'gem som' },
  rename: { label: 'Omdøb …', group: 'Fil', icon: <Type size={size} />, run: rename, words: 'navn' },
  downloadProject: { label: 'Hent projektfil', group: 'Fil', icon: <Download size={size} />, run: downloadProject, enabled: drawn, words: 'kerfbound download' },
  exportSvg: { label: 'Hent som SVG', group: 'Fil', icon: <Download size={size} />, run: () => exportDrawing('svg'), enabled: drawn, words: 'eksport' },
  exportDxf: { label: 'Hent som DXF', group: 'Fil', icon: <Download size={size} />, run: () => exportDrawing('dxf'), enabled: drawn, words: 'eksport cad' },
  exportGcode: { label: 'Hent G-kode til andre programmer', group: 'Fil', icon: <Download size={size} />, run: downloadGcode, enabled: drawn, mode: 'laser', words: 'gcode nc lasergrbl eksport' },
  pricing: { label: 'Beregn pris …', group: 'Fil', icon: <Calculator size={size} />, run: () => openModal('pricing'), enabled: drawn, words: 'tilbud kroner' },

  import: { label: 'Importér fil …', group: 'Indsæt', icon: <FileUp size={size} />, run: () => chooseFiles(ACCEPT, openFiles), keys: 'mod+i', words: 'svg dxf lightburn plt png jpg billede' },
  image: { label: 'Billede …', group: 'Indsæt', icon: <Image size={size} />, run: () => chooseFiles('image/*', openFiles), words: 'foto png jpg' },
  templates: { label: 'Skabeloner …', group: 'Indsæt', icon: <LayoutTemplate size={size} />, run: () => openModal('templates'), words: 'skilt bordskåner' },
  generators: { label: 'QR, kasser og prøver …', group: 'Indsæt', icon: <QrCode size={size} />, run: () => openModal('generators'), words: 'generator stregkode materialetest navneskilt buet tekst' },

  undo: { label: 'Fortryd', group: 'Redigér', icon: <Undo2 size={size} />, run: undo, keys: 'mod+z', enabled: () => when(work().past.length > 0, 'der er intet at fortryde') },
  redo: { label: 'Gentag', group: 'Redigér', icon: <Redo2 size={size} />, run: redo, keys: 'mod+shift+z mod+y', enabled: () => when(work().future.length > 0, 'der er intet at gentage') },
  cut: { label: 'Klip', group: 'Redigér', icon: <Scissors size={size} />, run: a.cut, keys: 'mod+x', enabled: picked },
  copy: { label: 'Kopiér', group: 'Redigér', icon: <Copy size={size} />, run: a.copy, keys: 'mod+c', enabled: picked },
  paste: { label: 'Sæt ind', group: 'Redigér', icon: <Clipboard size={size} />, run: () => a.paste(), keys: 'mod+v', enabled: () => when(a.canPaste(), 'kopiér noget først') },
  duplicate: { label: 'Lav en kopi', group: 'Redigér', icon: <CopyPlus size={size} />, run: a.duplicate, keys: 'mod+d', enabled: picked, words: 'duplikér dupliker' },
  selectAll: { label: 'Markér alt', group: 'Redigér', icon: <MousePointer2 size={size} />, run: a.selectAll, keys: 'mod+a', enabled: drawn },
  delete: { label: 'Slet', group: 'Redigér', icon: <Trash2 size={size} />, run: a.remove, keys: 'delete backspace', enabled: picked },
  group: { label: 'Gruppér', group: 'Redigér', icon: <Group size={size} />, run: a.group, keys: 'mod+g', enabled: several },
  ungroup: { label: 'Opdel gruppe', group: 'Redigér', icon: <Ungroup size={size} />, run: a.ungroup, keys: 'mod+shift+g', enabled: () => when(a.selectedShapes().some((s) => s.groupId), 'marker en gruppe først') },
  lock: { label: 'Lås eller lås op', group: 'Redigér', icon: <Lock size={size} />, run: a.toggleLock, keys: 'mod+l', enabled: picked },
  otherMode: { label: 'Kopiér til den anden maskine', group: 'Redigér', icon: <MoveRight size={size} />, run: a.sendToOtherMode, enabled: picked, words: 'laser vinyl send' },

  center: { label: 'Midt på bordet', group: 'Placér', icon: <Crosshair size={size} />, run: a.center, keys: 'p', enabled: picked, words: 'centrér' },
  alignLeft: { label: 'Venstre kanter på linje', group: 'Placér', icon: <AlignStartVertical size={size} />, run: () => a.align('left'), enabled: picked, words: 'justér' },
  alignCenter: { label: 'Midter på linje, vandret', group: 'Placér', icon: <AlignCenterVertical size={size} />, run: () => a.align('cx'), enabled: picked, words: 'justér' },
  alignRight: { label: 'Højre kanter på linje', group: 'Placér', icon: <AlignEndVertical size={size} />, run: () => a.align('right'), enabled: picked, words: 'justér' },
  alignTop: { label: 'Øverste kanter på linje', group: 'Placér', icon: <AlignStartHorizontal size={size} />, run: () => a.align('top'), enabled: picked, words: 'justér' },
  alignMiddle: { label: 'Midter på linje, lodret', group: 'Placér', icon: <AlignCenterHorizontal size={size} />, run: () => a.align('cy'), enabled: picked, words: 'justér' },
  alignBottom: { label: 'Nederste kanter på linje', group: 'Placér', icon: <AlignEndHorizontal size={size} />, run: () => a.align('bottom'), enabled: picked, words: 'justér' },
  spreadH: { label: 'Fordel vandret', group: 'Placér', icon: <AlignHorizontalDistributeCenter size={size} />, run: () => a.distribute('h'), enabled: several, words: 'mellemrum' },
  spreadV: { label: 'Fordel lodret', group: 'Placér', icon: <AlignVerticalDistributeCenter size={size} />, run: () => a.distribute('v'), enabled: several, words: 'mellemrum' },
  mirrorH: { label: 'Spejl vandret', group: 'Placér', icon: <FlipHorizontal2 size={size} />, run: () => a.mirror('h'), keys: 'shift+h', enabled: picked, words: 'vend' },
  mirrorV: { label: 'Spejl lodret', group: 'Placér', icon: <FlipVertical2 size={size} />, run: () => a.mirror('v'), keys: 'shift+v', enabled: picked, words: 'vend' },
  rotate90: { label: 'Drej 90°', group: 'Placér', icon: <RotateCw size={size} />, run: () => a.rotateBy(90), keys: 'shift+r', enabled: picked, words: 'rotér' },
  front: { label: 'Læg øverst', group: 'Placér', icon: <BringToFront size={size} />, run: () => a.reorder('front'), enabled: picked },
  back: { label: 'Læg nederst', group: 'Placér', icon: <SendToBack size={size} />, run: () => a.reorder('back'), enabled: picked },
  nest: { label: 'Pak tæt på bordet', group: 'Placér', icon: <Boxes size={size} />, run: a.nest, enabled: drawn, words: 'nesting spar materiale' },

  union: { label: 'Smelt sammen', group: 'Form', icon: <UnionIcon size={size} />, run: () => a.combine('union'), enabled: several, words: 'union svejs weld' },
  subtract: { label: 'Skær den øverste ud', group: 'Form', icon: <SubtractIcon size={size} />, run: () => a.combine('subtract'), enabled: several, words: 'træk fra subtract' },
  intersect: { label: 'Behold kun overlap', group: 'Form', icon: <IntersectIcon size={size} />, run: () => a.combine('intersect'), enabled: several, words: 'fælles' },
  exclude: { label: 'Fjern overlap', group: 'Form', icon: <ExcludeIcon size={size} />, run: () => a.combine('xor'), enabled: several },
  offset: { label: 'Gør større eller mindre hele vejen rundt …', group: 'Form', icon: <SquareDashed size={size} />, run: () => openModal('offset'), enabled: picked, words: 'offset kant ramme' },
  toPath: { label: 'Lav om til streger', group: 'Form', icon: <Spline size={size} />, run: a.toPath, enabled: picked, words: 'konvertér kurver sti path' },
  trace: { label: 'Lav billede om til streger …', group: 'Form', icon: <PenTool size={size} />, run: () => openModal('trace'), enabled: image, words: 'spor trace vektor' },
  mask: { label: 'Klip billedet efter figuren', group: 'Form', icon: <Crop size={size} />, run: a.maskImage, enabled: () => (several() === true ? image() : 'marker et billede og en figur'), words: 'maske beskær' },
  hole: { label: 'Lav et hul til ophæng', group: 'Form', icon: <Circle size={size} />, run: a.hangingHole, enabled: picked, words: 'ophængningshul snor' },
  dedupe: { label: 'Fjern dobbelte streger', group: 'Form', icon: <Copy size={size} />, run: a.removeDuplicates, enabled: drawn },

  select: tool('select', 'Markér og flyt', <MousePointer2 size={size} />, 'v'),
  node: tool('node', 'Ret punkter', <Spline size={size} />, 'n', { words: 'node' }),
  rect: tool('rect', 'Rektangel', <Square size={size} />, 'r', { words: 'firkant kvadrat' }),
  ellipse: tool('ellipse', 'Cirkel og oval', <Circle size={size} />, 'e', { words: 'ellipse' }),
  polygon: tool('polygon', 'Mangekant og stjerne', <Hexagon size={size} />, 'g', { words: 'polygon trekant' }),
  line: tool('line', 'Streg', <Slash size={size} />, 'l', { words: 'linje' }),
  pen: tool('pen', 'Tegn fri figur', <PenTool size={size} />, 'b', { words: 'pen' }),
  text: tool('text', 'Tekst', <Type size={size} />, 't', { words: 'skrift bogstaver' }),
  measure: tool('measure', 'Mål afstand', <Ruler size={size} />, 'm'),
  moveLaser: tool('move-laser', 'Flyt laserhovedet hertil', <Focus size={size} />, 'j', { mode: 'laser', words: 'position' }),

  fit: { label: 'Vis hele bordet', group: 'Vis', icon: <Maximize size={size} />, run: zoomFit, keys: 'f', words: 'zoom' },
  snap: {
    label: 'Fang gitter og hjørner', group: 'Vis', icon: <Magnet size={size} />, keys: 's', words: 'snap',
    run: () => { const on = !ui.get().snapGrid; ui.set({ snapGrid: on }); remember('kerfbound.snap', on ? '1' : '0'); },
  },
  panel: { label: 'Vis eller skjul panelet', group: 'Vis', icon: <Grid3x3 size={size} />, run: () => ui.set((s) => ({ panelOpen: !s.panelOpen })), keys: 'mod+b' },
  theme: { label: 'Skift mellem lyst og mørkt', group: 'Vis', icon: <Sun size={size} />, run: () => setTheme(ui.get().shownTheme === 'dark' ? 'light' : 'dark'), words: 'tema' },

  preview: { label: 'Forhåndsvis og start …', group: 'Maskine', icon: <Play size={size} />, run: () => openModal('preview'), keys: 'mod+enter', enabled: drawn, words: 'kør skær simulering tjek' },
  frame: { label: 'Kør rundt om motivet', group: 'Maskine', icon: <Square size={size} />, run: () => frameLaser(), mode: 'laser', enabled: () => (drawn() === true ? when(laserPhase(machine.get()) === 'ready', 'laseren er ikke klar') : drawn()), words: 'ramme frame' },
  home: { label: 'Kør laseren hjem', group: 'Maskine', icon: <Home size={size} />, run: homeLaser, mode: 'laser', enabled: () => when(['unread', 'unhomed', 'ready', 'alarm'].includes(laserPhase(machine.get())), 'laseren er ikke klar'), words: 'homing nulpunkt' },
  stop: { label: 'Stop maskinen', group: 'Maskine', icon: <StopCircle size={size} />, run: stopAll, keys: 'mod+.', words: 'nødstop afbryd' },
  network: { label: 'Netværk …', group: 'Maskine', icon: <Wifi size={size} />, run: () => openModal('network'), words: 'wifi ip' },
  settings: { label: 'Indstillinger …', group: 'Maskine', icon: <Settings size={size} />, run: () => openModal('settings'), keys: 'mod+,', words: 'opsætning maskine backup' },
  backup: { label: 'Sikkerhedskopi …', group: 'Maskine', icon: <PackageOpen size={size} />, run: () => openModal('settings', 'data'), words: 'backup gendan' },

  search: { label: 'Søg efter en funktion …', group: 'Hjælp', icon: <Search size={size} />, run: () => openModal('command'), keys: 'mod+k' },
  help: { label: 'Hjælp', group: 'Hjælp', icon: <BookOpen size={size} />, run: () => openHelp(), keys: 'f1' },
  shortcuts: { label: 'Genvejstaster', group: 'Hjælp', icon: <Keyboard size={size} />, run: () => openModal('shortcuts'), keys: '?' },
} satisfies Record<string, Command>;

export type CommandId = keyof typeof commands;
export const command = (id: CommandId): Command => commands[id];

const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform) || (navigator.platform === '' && /Mac/.test(navigator.userAgent));
const KEY_NAMES: Record<string, string> = {
  mod: isMac ? '⌘' : 'Ctrl', shift: isMac ? '⇧' : 'Shift', delete: isMac ? '⌦' : 'Del', backspace: isMac ? '⌫' : 'Backspace',
  enter: isMac ? '↵' : 'Enter',
};
/** Genvejen, som den står på tastaturet. Kun den første, hvis der er flere. */
export function keyLabel(keys?: string): string | undefined {
  if (!keys) return undefined;
  return keys.split(' ')[0].split('+').map((k) => KEY_NAMES[k] ?? k.toUpperCase()).join(isMac ? '' : '+');
}

/** Grunden til, at kommandoen ikke kan bruges lige nu. null, når den kan. */
export const whyNot = (c: Command): string | null => {
  const ok = c.enabled?.() ?? true;
  return ok === true ? null : ok;
};
export const isAvailable = (c: Command) => (!c.mode || c.mode === doc.get().mode) && whyNot(c) === null;

export function run(id: CommandId) {
  const c = command(id);
  if (isAvailable(c)) void c.run();
}

/** Kommandoen som linje i en menu. */
export function item(id: CommandId, overrides: Partial<MenuItem> = {}): MenuItem | false {
  const c = command(id);
  if (c.mode && c.mode !== doc.get().mode) return false;
  return {
    label: c.label, icon: c.icon, shortcut: keyLabel(c.keys), disabled: !isAvailable(c), danger: id === 'delete',
    onSelect: () => void c.run(), ...overrides,
  };
}
export const items = (...ids: (CommandId | 'separator')[]) => ids.map((id) => (id === 'separator' ? id : item(id)));

export const clearSelection = () => select([]);
