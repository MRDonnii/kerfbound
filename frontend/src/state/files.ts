import { api, ApiError } from '../api';
import { importFiles as readFiles } from '../fileImport';
import { exportShapesToDxf, exportShapesToSvg } from '../geometry';
import { readProject, sanitizeProject, writeProject } from '../projectFile';
import { addShapes, selectedShapes } from './actions';
import { loadProject, markSaved, setProjectName, toProject, UNTITLED, work, doc, newProject } from './doc';
import { bedSize } from './machine';
import { MachineMode } from '../types';
import { closeModal, confirmDialog, notify, notifyError, promptDialog } from './ui';

/** Åbn, gem, hent og del. */

export function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const NOT_IN_FILENAMES = /[\\/:*?"<>|\u0000-\u001f]/g;
export const fileName = (ending: string) => `${work().name.replace(NOT_IN_FILENAMES, '-').trim() || UNTITLED}.${ending}`;

/** Spørger, før noget ikke-gemt forsvinder. */
export async function mayDiscard(mode: MachineMode = doc.get().mode): Promise<boolean> {
  const w = doc.get()[mode];
  if (!w.dirty || !w.shapes.length) return true;
  return confirmDialog({
    title: `Gå videre uden at gemme »${w.name}«?`,
    body: 'Ændringerne siden sidst, du gemte, går tabt.',
    confirm: 'Gå videre uden at gemme',
    danger: true,
  });
}

export async function startNew() {
  if (await mayDiscard()) newProject();
}

export async function rename() {
  const name = await promptDialog({ title: 'Omdøb projektet', confirm: 'Omdøb', input: { label: 'Navn', value: work().name } });
  if (name?.trim()) setProjectName(name);
}

let saving = false;
/** Gemmer på Pi'en. Et projekt uden navn får et først. */
export async function save({ asCopy = false } = {}): Promise<boolean> {
  if (saving) return false;
  const w = work();
  if (!w.shapes.length) {
    notify('Der er ikke tegnet noget at gemme endnu.', 'info');
    return false;
  }
  if (asCopy || w.name === UNTITLED) {
    const name = await promptDialog({
      title: asCopy ? 'Gem en kopi' : 'Gem projektet', confirm: 'Gem',
      input: { label: 'Navn', value: asCopy ? `${w.name} (kopi)` : '', placeholder: 'Fx Skilt til porten' },
    });
    if (!name?.trim()) return false;
    setProjectName(name);
  }
  saving = true;
  try {
    return await put(asCopy ? undefined : work().projectId ?? undefined, false);
  } catch (err) {
    notifyError(err);
    return false;
  } finally {
    saving = false;
  }
}

async function put(id: string | undefined, force: boolean): Promise<boolean> {
  const { mode } = doc.get();
  const w = work();
  try {
    const saved = await api.saveProjectToPi({
      ...toProject(), id, updated_at: id && !force ? w.baseVersion ?? undefined : undefined, force: force || undefined,
    });
    markSaved(mode, w, saved.id, saved.updated_at);
    notify(`»${w.name}« er gemt.`);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const overwrite = await confirmDialog({
        title: 'Projektet er ændret på en anden enhed',
        body: 'Hvis du overskriver, forsvinder ændringerne derfra. Du kan også gemme din udgave som en kopi.',
        confirm: 'Overskriv', cancel: 'Behold begge', danger: true,
      });
      if (overwrite) return put(id, true);
      setProjectName(`${w.name} (kopi)`);
      return put(undefined, false);
    }
    if (err instanceof ApiError && err.status === 404 && id) return put(undefined, false);
    throw err;
  }
}

export async function openSaved(id: string) {
  try {
    const raw = await api.getProjectFromPi(id);
    const { project, messages } = sanitizeProject(raw);
    if (!(await mayDiscard(project.mode))) return;
    loadProject({ ...project, id: raw.id ?? id, updated_at: raw.updated_at });
    closeModal();
    messages.forEach((m) => notify(m, 'warn'));
  } catch (err) {
    notifyError(err);
  }
}

export const downloadProject = () => download(fileName('kerfbound'), writeProject(toProject()), 'application/json');

const shapesToExport = () => {
  const picked = selectedShapes();
  return picked.length ? picked : work().shapes;
};
export function exportDrawing(kind: 'svg' | 'dxf') {
  const shapes = shapesToExport();
  if (!shapes.length) return void notify('Der er ikke tegnet noget endnu.', 'info');
  const { layers } = work();
  if (kind === 'svg') download(fileName('svg'), exportShapesToSvg(shapes, false, false, false, layers), 'image/svg+xml');
  else download(fileName('dxf'), exportShapesToDxf(shapes, layers), 'application/dxf');
}

const isProject = async (f: File) =>
  /\.(kerfbound|json)$/i.test(f.name) || (await f.slice(0, 200).text()).includes('"kerfbound-v');

/** Åbner det, der er valgt eller sluppet på skærmen: et projekt eller tegninger, der lægges ind. */
export async function openFiles(files: File[]) {
  try {
    for (const f of files) {
      if (!(await isProject(f))) continue;
      const { project, messages } = readProject(await f.text());
      if (!(await mayDiscard(project.mode))) return;
      loadProject({ ...project, name: project.name || f.name.replace(/\.[^.]+$/, '') }, true);
      messages.forEach((m) => notify(m, 'warn'));
      closeModal();
      return;
    }
    const { width, height } = bedSize();
    const { shapes, layers, activeLayer } = work();
    const result = await readFiles(files, { layers, activeLayerId: activeLayer, bedWidth: width, bedHeight: height, existing: shapes });
    addShapes(result.shapes, result.layerPatches);
    result.messages.forEach((m) => notify(m, 'info'));
    result.errors.forEach((m) => notify(m, 'error'));
  } catch (err) {
    notifyError(err);
  }
}

/** Åbner filvælgeren. Skal kaldes direkte fra et tryk, ellers afviser Safari den. */
export function chooseFiles(accept: string, use: (files: File[]) => void, multiple = true) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.multiple = multiple;
  input.onchange = () => input.files?.length && use(Array.from(input.files));
  input.click();
}
