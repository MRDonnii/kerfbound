import { BooleanOp } from '../boolean';
import { getShapeBounds, shapeToPolylines } from '../geometry';
import {
  addHangingHole, AlignDir, alignSelection, booleanSelection, centerOnBed, convertSelectionToPath, copyShapes,
  deleteSelection, distributeSelection, duplicateSelection, Edit, expandSelection, groupSelection, mirrorSelection,
  moveSelection, offsetSelection, pasteShapes, removeDuplicateLines, reorderSelection, resizeSelection,
  rotateSelection, selectionBox, selectionRotation, ungroupSelection,
} from '../geometry/edit';
import { autoNestShapes } from '../geometry/nest';
import type { GenResult } from '../generators';
import { maskImageWithPolylines } from '../imaging';
import { ensureTextOutlines } from '../textOutline';
import { CadShape, ImageShape } from '../types';
import { formatNumber } from '../ui/number';
import { doc, edit, editShapes, select, setActiveLayer, setMode, useWork, work } from './doc';
import { bedSize } from './machine';
import { notify, notifyError, setTool, ui } from './ui';

/** Alt, hvad der kan gøres ved det markerede. Bruges af menuer, knapper, tastatur og højreklik. */

export const selectedShapes = (): CadShape[] => {
  const { shapes, selected } = work();
  const ids = new Set(expandSelection(shapes, selected));
  return shapes.filter((s) => ids.has(s.id));
};
export const useHasSelection = () => useWork((w) => w.selected.length > 0);

/** Retter det markerede og beholder markeringen. `key` samler hurtige ændringer til ét fortryd-trin. */
function change(fn: (shapes: CadShape[], ids: string[]) => CadShape[], key?: string) {
  const { shapes, selected } = work();
  if (!selected.length) return;
  const next = fn(shapes, selected);
  if (next !== shapes) editShapes(next, { select: selected, key });
}

export const nudge = (dx: number, dy: number) => change((s, ids) => moveSelection(s, ids, dx, dy), 'nudge');
export const resize = (to: { x?: number; y?: number; w?: number; h?: number }) =>
  change((s, ids) => resizeSelection(s, ids, to, ui.get().lockAspect));
export const rotateBy = (deg: number) => change((s, ids) => rotateSelection(s, ids, deg));
export const rotateTo = (to: number) => change((s, ids) => rotateSelection(s, ids, { to }));
export const mirror = (axis: 'h' | 'v') => change((s, ids) => mirrorSelection(s, ids, axis));
export const center = () => change((s, ids) => centerOnBed(s, ids, bedSize()));
export const align = (dir: AlignDir) => change((s, ids) => alignSelection(s, ids, dir, bedSize()));
export const distribute = (axis: 'h' | 'v') => change((s, ids) => distributeSelection(s, ids, axis));
export const reorder = (to: 'front' | 'back') => change((s, ids) => reorderSelection(s, ids, to));

export const toggleLock = () => change((shapes, ids) => {
  const set = new Set(expandSelection(shapes, ids));
  const lock = shapes.some((s) => set.has(s.id) && !s.locked);
  return shapes.map((s) => (set.has(s.id) ? { ...s, locked: lock } : s));
});

export const updateSelected = (patch: (s: CadShape) => CadShape, key?: string) => change((shapes, ids) => {
  const set = new Set(expandSelection(shapes, ids));
  return shapes.map((s) => (set.has(s.id) && !s.locked ? patch(s) : s));
}, key);

export function selectAll() {
  const { shapes, layers } = work();
  select(shapes.filter((s) => layers[s.layerId]?.show !== false).map((s) => s.id));
  setTool('select');
}

export function remove() {
  const { shapes, selected } = work();
  const next = deleteSelection(shapes, selected);
  if (next.length === shapes.length) {
    if (selected.length) notify('Det markerede er låst. Lås det op for at slette det.', 'info');
    return;
  }
  editShapes(next, { select: [] });
}

/** Bruger resultatet af en redigering, der selv bestemmer, hvad der er markeret bagefter. */
const commit = ({ shapes, ids }: Edit) => editShapes(shapes, { select: ids });

export function duplicate() {
  const { shapes, selected } = work();
  if (selected.length) commit(duplicateSelection(shapes, selected));
}

/** Udklipsholderen deles mellem laser og vinyl, så en figur kan flyttes mellem dem. */
let clipboard: CadShape[] = [];
let pasteCount = 0;
export const canPaste = () => clipboard.length > 0;
export function copy() {
  const { shapes, selected } = work();
  if (!selected.length) return;
  clipboard = copyShapes(shapes, selected);
  pasteCount = 0;
}
export function cut() {
  copy();
  remove();
}
/** Med `at` lægges midten af det kopierede der (højreklik). Ellers lidt forskudt for hver gang. */
export function paste(at?: { x: number; y: number }) {
  if (!clipboard.length) return;
  pasteCount += 1;
  let [dx, dy] = [10 * pasteCount, 10 * pasteCount];
  const box = at && selectionBox(clipboard, clipboard.map((s) => s.id));
  if (at && box) [dx, dy] = [at.x - (box.minX + box.maxX) / 2, at.y - (box.minY + box.maxY) / 2];
  commit(pasteShapes(work().shapes, clipboard, dx, dy));
}

export const group = () => commit(groupSelection(work().shapes, work().selected));
export const ungroup = () => commit(ungroupSelection(work().shapes, work().selected));

/** Lægger nye figurer ind, markerer dem og bruger de lagindstillinger, de har brug for. `removeIds` erstattes af dem. */
export function insert({ shapes: added, layerPatches = {}, removeIds = [], warning }: GenResult) {
  if (!added.length) return;
  const { shapes, layers } = work();
  const nextLayers = { ...layers };
  for (const [id, patch] of Object.entries(layerPatches)) {
    const layer = nextLayers[Number(id)];
    if (layer) nextLayers[Number(id)] = { ...layer, ...patch };
  }
  const gone = new Set(removeIds);
  edit({ shapes: [...shapes.filter((s) => !gone.has(s.id)), ...added], layers: nextLayers }, { select: added.map((s) => s.id) });
  setTool('select');
  if (warning) notify(warning, 'warn');
}
export const addShapes = (shapes: CadShape[], layerPatches?: GenResult['layerPatches']) => insert({ shapes, layerPatches });

/** Flytter det markerede til et lag og bruger laget til det næste, der tegnes. */
export function assignLayer(id: number) {
  setActiveLayer(id);
  if (work().selected.length) updateSelected((s) => ({ ...s, layerId: id }));
}

/* ---------- Form ---------- */

/**
 * Laver om på det markerede. Tekst har først former, når dens omrids er hentet. Kommer der intet ud af det,
 * står tegningen urørt, og `empty` forklarer hvorfor.
 */
async function reshape(make: (shapes: CadShape[], ids: string[]) => Edit & { message?: string }, empty: string): Promise<boolean> {
  try {
    await ensureTextOutlines(selectedShapes());
    const { shapes, selected } = work();
    const made = make(shapes, selected);
    if (!made.ids.length) {
      notify(made.message ?? empty, 'warn');
      return false;
    }
    commit(made);
    if (made.message) notify(made.message, 'info');
    return true;
  } catch (err) {
    notifyError(err);
    return false;
  }
}

export const combine = (op: BooleanOp) =>
  reshape((s, ids) => booleanSelection(s, ids, op), 'Der bliver intet tilbage. Figurerne overlapper ikke på den måde.');

export const toPath = () => reshape((s, ids) => {
  const { skipped, ...made } = convertSelectionToPath(s, ids);
  return { ...made, message: skipped.length ? 'Billeder og tekst uden kendt skrift er ikke ændret.' : undefined };
}, 'Figuren har ingen kanter, der kan laves om.');

export const offset = (distance: number, corners: 'round' | 'sharp', keep: boolean) => reshape((shapes, ids) => {
  const made = offsetSelection(shapes, ids, distance, { corners });
  const gone = new Set(expandSelection(shapes, ids));
  return keep || !made.ids.length ? made : { ...made, shapes: made.shapes.filter((s) => !gone.has(s.id) || s.locked) };
}, `Figuren er for lille til at blive ${formatNumber(Math.abs(distance))} mm mindre hele vejen rundt.`);

export function hangingHole() {
  const { shapes, selected } = work();
  const made = addHangingHole(shapes, selected);
  if (made) commit(made);
  else notify('Der er ikke plads til et hul øverst i emnet.', 'warn');
}

export function removeDuplicates() {
  const { shapes, removed } = removeDuplicateLines(work().shapes);
  if (!removed) return void notify('Der er ingen dobbelte streger.', 'info');
  editShapes(shapes, { select: [] });
  notify(removed === 1 ? '1 dobbelt streg er fjernet.' : `${formatNumber(removed, 0)} dobbelte streger er fjernet.`);
}

/** Pakker alt tæt inden for bordets eller foliens bredde. */
export function nest() {
  const { shapes, moved, tooWide } = autoNestShapes(work().shapes, bedSize().width);
  if (moved) editShapes(shapes, { select: work().selected });
  if (tooWide.length) notify(`For bred til bordet og derfor ikke flyttet: ${tooWide.slice(0, 3).join(', ')}${tooWide.length > 3 ? ' m.fl.' : ''}.`, 'warn');
  else if (!moved) notify('Figurerne ligger allerede tæt.', 'info');
}

export async function maskImage() {
  const picked = selectedShapes();
  const image = picked.find((s): s is ImageShape => s.kind === 'image');
  const masks = picked.filter((s) => s.kind !== 'image');
  if (!image || !masks.length) return void notify('Marker et billede og den figur, det skal klippes efter.', 'info');
  try {
    const dataUrl = await maskImageWithPolylines(image, masks.flatMap(shapeToPolylines));
    editShapes(work().shapes.map((s) => (s.id === image.id ? { ...image, dataUrl } : s)), { select: [image.id] });
  } catch (err) {
    notifyError(err);
  }
}

/** Lægger en kopi af det markerede over i den anden arbejdsplads (laser ↔ vinyl) og skifter dertil. */
export function sendToOtherMode() {
  const target = doc.get().mode === 'laser' ? 'vinyl' : 'laser';
  const picked = selectedShapes().filter((s) => target === 'laser' || s.kind !== 'image');
  if (!picked.length) return void notify('Billeder kan ikke skæres i folie. Lav dem om til streger først.', 'info');
  clipboard = picked;
  pasteCount = -1; // samme sted som originalen
  setMode(target);
  paste();
}

/** Tallene i værktøjslinjen: placering og mål af det markerede. */
export function measures() {
  const { shapes, selected } = work();
  const box = selectionBox(shapes, selected);
  return box && { x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY, rotation: selectionRotation(shapes, selected) };
}
export const boundsOf = getShapeBounds;
