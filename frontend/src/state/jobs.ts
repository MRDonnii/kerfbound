import { api } from '../api';
import { computeLaserJob } from '../computeLaserJob';
import { generateFrameGcode, jobOrigin, LaserCamOptions, LaserJobResult } from '../geometry/laserCam';
import { ensureTextOutlines } from '../textOutline';
import { expandSelection } from '../geometry/edit';
import type { LaserJobOptions, Point } from '../types';
import { doc, work } from './doc';
import { download, fileName } from './files';
import { act, laserPhase, laserSetup, machine, stopAll, stopMark } from './machine';
import { confirmDialog, notify, notifyError } from './ui';

/** Vejen fra tegning til laser. Det, der vises i forhåndsvisningen, er de samme bytes, som sendes. */

/** Tegningens valg sammen med det, laseren selv har oplyst. */
export function laserCamOptions(): LaserCamOptions {
  const s = machine.get();
  const { known: _known, ...bed } = laserSetup(s);
  const { laserOptions, shapes, selected } = work();
  const own = s.laser?.profile?.settings ?? {};
  return {
    ...laserOptions,
    ...bed,
    selectedIds: expandSelection(shapes, selected),
    originPosition: originPosition(laserOptions.startFrom),
    accelX: own['120'],
    accelY: own['121'],
    rapidMmMin: own['110'],
  };
}

/** Hvor jobbets (0,0) ligger på bordet, hvis det vides. Så kan bordkanten tjekkes, før noget sendes. */
function originPosition(from: LaserJobOptions['startFrom']): Point | undefined {
  const l = machine.get().laser;
  if (!l?.homed) return undefined;
  const at = from === 'user-origin' ? l.work_offset : from === 'current' ? l.position?.machine : undefined;
  return at ? { x: at[0], y: at[1] } : undefined;
}

export interface LaserPlan {
  result: LaserJobResult;
  options: LaserCamOptions;
  name: string;
}

export async function planLaserJob(signal?: AbortSignal): Promise<LaserPlan> {
  const { shapes, layers, name } = work();
  const options = laserCamOptions();
  return { result: await computeLaserJob({ shapes, layers, options }, signal), options, name };
}

/** Laseren uden endestop kan ikke vide, hvor hovedet er. Det kan kun den, der står ved maskinen. */
async function positionConfirmed(): Promise<boolean | null> {
  const l = machine.get().laser;
  if (l?.homed) return false;
  const ok = await confirmDialog({
    title: 'Står laserhovedet i nulpunktet?',
    body: 'Laseren har ingen endestop og kan ikke selv finde sin plads. Står hovedet forkert, kører den ind i kanten eller brænder et forkert sted.',
    confirm: 'Ja, det står rigtigt',
  });
  return ok ? true : null;
}

const NOT_READY: Partial<Record<ReturnType<typeof laserPhase>, string>> = {
  offline: 'Laseren er ikke tilsluttet.',
  unread: 'Kør laseren hjem først.',
  unhomed: 'Kør laseren hjem først.',
  alarm: 'Laseren står i alarm. Lås den op, og kør den hjem først.',
  running: 'Laseren er allerede i gang.',
  paused: 'Laseren er på pause med et andet job.',
};

/** Hvorfor kan laseren ikke gå i gang lige nu? null, når den er klar. */
export const notReadyReason = (s = machine.get()): string | null => {
  const phase = laserPhase(s);
  return phase === 'ready' ? null : NOT_READY[phase] ?? 'Laseren er optaget. Vent et øjeblik.';
};

async function send(action: string, req: Omit<Parameters<typeof api.runLaserGcode>[0], 'unhomed_ok'>): Promise<boolean> {
  const reason = notReadyReason();
  if (reason) {
    notify(reason, 'warn');
    return false;
  }
  const mark = stopMark();
  const unhomed = await positionConfirmed();
  if (unhomed === null) return false;
  const started = await act(action, async () => {
    if (stopMark() !== mark) throw new Error('Der blev trykket Stop, så jobbet er ikke sat i gang.');
    return api.runLaserGcode({ ...req, unhomed_ok: unhomed || undefined });
  });
  // Stop kan være nået frem før selve jobbet. Så skal det stoppes igen.
  if (started && stopMark() !== mark) {
    await stopAll();
    return false;
  }
  return started;
}

export async function startLaserJob({ result, options, name }: LaserPlan): Promise<boolean> {
  if (result.blocked || !result.gcode) return false;
  const now = laserSetup();
  if (!now.known || now.maxS !== options.maxS || now.bedWidth !== options.bedWidth || now.bedHeight !== options.bedHeight) {
    notify('Laserens opsætning er ændret, siden jobbet blev regnet ud. Åbn forhåndsvisningen igen.', 'warn');
    return false;
  }
  return send('start', {
    gcode: result.gcode, name, kind: 'job', origin: jobOrigin(options.startFrom), estimate_s: result.estimatedSeconds,
  });
}

/** Kører hovedet rundt om motivet. `lightPercent` over 0 tænder en svag stråle, så man kan se den. */
export async function frameLaser(lightPercent = 0): Promise<boolean> {
  const { shapes, layers, name } = work();
  const options = laserCamOptions();
  try {
    const { failed } = await ensureTextOutlines(shapes);
    if (failed.length) throw new Error('Skriften til en af teksterne kunne ikke hentes. Vælg en anden skrift.');
    const { gcode, warnings, blocked } = generateFrameGcode(shapes, layers, options, lightPercent);
    if (blocked) {
      notify(warnings[0] ?? 'Der er intet at køre rundt om.', 'warn');
      return false;
    }
    return await send('frame', { gcode, name: `Rundt om ${name}`, kind: 'frame', origin: jobOrigin(options.startFrom) });
  } catch (err) {
    notifyError(err);
    return false;
  }
}

/** En fil til andre programmer, fx LaserGRBL. */
export async function downloadGcode() {
  if (doc.get().mode !== 'laser') return;
  const { shapes, layers } = work();
  try {
    const result = await computeLaserJob({ shapes, layers, options: laserCamOptions(), forExport: true });
    if (result.blocked) notify(result.warnings[0] ?? 'Der er intet at skære.', 'warn');
    else download(fileName('gcode'), result.gcode, 'text/plain');
  } catch (err) {
    notifyError(err);
  }
}
