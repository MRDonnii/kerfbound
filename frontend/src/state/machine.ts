import { ApiError, api, setReachabilityListener } from '../api';
import { DEFAULT_MACHINES, matchLaserProfile } from '../machines';
import {
  LaserJobOptions, LaserView, MachineMode, MachineProfile, MaterialPreset, NetworkInfo, ParkedVinylJob, SystemStatus, ToolsStatus, VinylJob,
} from '../types';
import { DEFAULT_MATERIALS } from '../layers';
import { doc, work } from './doc';
import { createStore, useStore } from './store';
import { confirmDialog, notify, notifyError, openModal, remember } from './ui';

interface MachineState {
  /** Pi'en svarer. null, før vi har spurgt første gang. */
  reachable: boolean | null;
  laser: LaserView | null;
  vinyl: SystemStatus | null;
  tools: ToolsStatus | null;
  network: NetworkInfo | null;
  version: string;
  fonts: string[];
  materials: MaterialPreset[];
  machines: MachineProfile[];
  activeMachine: { laser: string; vinyl: string };
  parked: ParkedVinylJob[];
  /** En handling venter på svar. Værdien siger hvilken, så netop den knap kan vise det. */
  busy: string | null;
  /** Stop er trykket, men laseren har ikke bekræftet det endnu. */
  stopping: boolean;
}

const saved = (key: string, fallback: string) => {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};
const firstOf = (kind: MachineMode) => DEFAULT_MACHINES.find((m) => m.kind === kind)!.id;

export const machine = createStore<MachineState>({
  reachable: null, laser: null, vinyl: null, tools: null, network: null, version: '', fonts: [],
  materials: DEFAULT_MATERIALS, machines: DEFAULT_MACHINES,
  activeMachine: {
    laser: saved('kerfbound.lastMachine.laser', firstOf('laser')),
    vinyl: saved('kerfbound.lastMachine.vinyl', firstOf('vinyl')),
  },
  parked: [], busy: null, stopping: false,
});
export const useMachine = <S,>(select: (s: MachineState) => S) => useStore(machine, select);

export const activeProfile = (s = machine.get(), mode = doc.get().mode): MachineProfile =>
  s.machines.find((m) => m.id === s.activeMachine[mode] && m.kind === mode) ??
  s.machines.find((m) => m.kind === mode) ??
  DEFAULT_MACHINES.find((m) => m.kind === mode)!;

/** Bordets mål og fulde effekt: det, laseren selv oplyser, går forud for den valgte profil. */
export function laserSetup(s = machine.get()): Pick<LaserJobOptions, 'bedWidth' | 'bedHeight' | 'maxS' | 'useM4'> & { known: boolean } {
  const own = s.laser?.profile?.settings;
  const p = activeProfile(s, 'laser');
  return {
    bedWidth: own?.['130'] || p.widthMm,
    bedHeight: own?.['131'] || p.heightMm,
    maxS: own?.['30'] || p.maxS || 1000,
    useM4: p.useM4 ?? true,
    known: Boolean(own?.['30']),
  };
}
export const laserJobOptions = (): LaserJobOptions => {
  const { known: _known, ...bed } = laserSetup();
  return { ...work().laserOptions, ...bed };
};

/** Arbejdsfladens mål i den viste tilstand. */
export const bedSize = (): { width: number; height: number } => {
  if (doc.get().mode === 'laser') {
    const { bedWidth, bedHeight } = laserSetup();
    return { width: bedWidth, height: bedHeight };
  }
  const { areaX, areaY } = work().vinyl;
  return { width: areaX, height: areaY };
};

/* ---------- Hvad laver maskinerne lige nu? ---------- */

export type LaserPhase =
  | 'offline' | 'unread' | 'unhomed' | 'ready' | 'running' | 'paused' | 'stopping' | 'homing' | 'alarm' | 'busy';

export function laserPhase(s: Pick<MachineState, 'laser' | 'reachable' | 'stopping'>): LaserPhase {
  const l = s.laser;
  if (s.reachable === false || !l?.connected) return 'offline';
  if (s.stopping || l.job?.stopping) return 'stopping';
  if (l.job?.active) return l.job.kind === 'homing' ? 'homing' : l.job.paused ? 'paused' : 'running';
  const state = l.position?.state ?? '';
  if (state.startsWith('Alarm')) return l.homed ? 'alarm' : l.profile ? 'unhomed' : 'unread';
  if (!l.profile) return 'unread';
  if (state && !state.startsWith('Idle')) return 'busy';
  return l.homed || l.profile.settings['22'] === 0 ? 'ready' : 'unhomed';
}

export const LASER_PHASE_TEXT: Record<LaserPhase, string> = {
  offline: 'Ikke tilsluttet',
  unread: 'Tilsluttet, ikke læst',
  unhomed: 'Skal køres hjem',
  ready: 'Klar',
  running: 'Kører',
  paused: 'På pause',
  stopping: 'Stopper …',
  homing: 'Kører hjem',
  alarm: 'Alarm',
  busy: 'Optaget',
};

export const activeVinylJob = (s = machine.get()): VinylJob | undefined => s.vinyl?.jobs?.find((j) => j.stage === 'sending');

/* ---------- Løbende aflæsning ---------- */

let seenJob: number | null = null;
let seenVinyl = new Map<string, string>();
let toolsAt = 0;

function announce(laser: LaserView) {
  const last = laser.job?.last;
  if (!last) {
    seenJob ??= 0;
    return;
  }
  if (seenJob !== null && last.seq > seenJob && last.kind !== 'fire' && last.kind !== 'homing') {
    if (last.status === 'done') notify(last.message || `${last.name || 'Jobbet'} er færdigt.`);
    else if (last.status === 'stopped') notify(last.message || 'Laseren er stoppet.', 'info');
    else notify(last.message || 'Jobbet blev afbrudt af en fejl.', 'error');
  }
  seenJob = last.seq;
}

function announceVinyl(st: SystemStatus) {
  for (const job of st.jobs) {
    if (seenVinyl.get(job.id) === 'sending' && job.stage !== 'sending') {
      if (job.stage === 'sent') notify(`»${job.name}« er skåret.`);
      if (job.stage === 'failed') notify(job.note || `»${job.name}« blev ikke skåret færdig.`, 'error');
    }
  }
  seenVinyl = new Map(st.jobs.map((j) => [j.id, j.stage]));
}

export async function refresh() {
  const active = machine.get().laser?.job?.active || Boolean(activeVinylJob());
  const wantTools = !active && Date.now() - toolsAt > 15000;
  const [laser, vinyl, tools] = await Promise.all([
    (active ? api.getLaser() : api.getLaserStatus()).catch(() => null),
    api.getStatus().catch(() => null),
    wantTools ? api.getTools().catch(() => null) : null,
  ]);
  if (laser) {
    announce(laser);
    machine.set({ laser });
    adoptConnectedLaser(laser);
  }
  if (vinyl) {
    announceVinyl(vinyl);
    machine.set({ vinyl });
  }
  if (tools) {
    toolsAt = Date.now();
    machine.set({ tools });
  }
}

let loopTimer = 0;
async function loop() {
  await refresh();
  const active = machine.get().laser?.job?.active || Boolean(activeVinylJob());
  // Skjulte faner holder pause; en synlig fane med et job følger det tæt.
  const wait = document.hidden ? (active ? 5000 : 30000) : active ? 500 : 3000;
  loopTimer = window.setTimeout(loop, wait);
}

export function pokeRefresh() {
  window.clearTimeout(loopTimer);
  void loop();
}

export function startMachine() {
  let lost = 0;
  setReachabilityListener((ok) => {
    if (ok) {
      window.clearTimeout(lost);
      lost = 0;
      if (machine.get().reachable !== true) machine.set({ reachable: true });
    } else if (!lost && machine.get().reachable !== false) {
      // Ét tabt kald er ikke nok til at melde forbindelsen væk.
      lost = window.setTimeout(() => machine.set({ reachable: false }), 1500);
    }
  });
  document.addEventListener('visibilitychange', () => !document.hidden && pokeRefresh());
  void loop();
  void loadLibrary();
}

export async function loadLibrary() {
  const [version, network, fonts, parked, materials, machines] = await Promise.all([
    api.getVersion().catch(() => null),
    api.getNetwork().catch(() => null),
    api.getFonts().catch(() => null),
    api.getVinylArchive().catch(() => null),
    api.getMaterials().catch(() => null),
    api.getMachines().catch(() => null),
  ]);
  machine.set({
    ...(version ? { version: version.version } : {}),
    ...(network ? { network } : {}),
    ...(fonts ? { fonts: Array.isArray(fonts) ? fonts : fonts.families ?? [] } : {}),
    ...(Array.isArray(parked) ? { parked } : {}),
    ...(Array.isArray(materials) && materials.length ? { materials } : {}),
    ...(Array.isArray(machines) && machines.length ? { machines } : {}),
  });
}

export function selectMachine(m: MachineProfile) {
  machine.set((s) => ({ activeMachine: { ...s.activeMachine, [m.kind]: m.id } }));
  remember(`kerfbound.lastMachine.${m.kind}`, m.id);
}

let adopted = '';
/** Når en laser tilsluttes, vælges den profil, der passer til det, den selv oplyser. */
function adoptConnectedLaser(laser: LaserView) {
  const s = laser.profile?.settings;
  if (!laser.connected || !s) return;
  const mark = `${s['130']}x${s['131']}:${s['30']}:${laser.profile?.firmware}`;
  if (mark === adopted) return;
  adopted = mark;
  const match = matchLaserProfile(machine.get().machines, {
    widthMm: s['130'], heightMm: s['131'], maxS: s['30'], maxSpeedMmMin: s['110'], firmware: laser.profile?.firmware ?? '',
  });
  if (match && match.id !== machine.get().activeMachine.laser) selectMachine(match);
}

/* ---------- Handlinger ---------- */

/** Kører en handling, viser ventetid på den rigtige knap og melder fejl. Returnerer om den lykkedes. */
export async function act(name: string, fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  if (machine.get().busy) return false;
  machine.set({ busy: name });
  try {
    const result = await fn();
    if (isLaserView(result)) machine.set({ laser: result });
    if (done) notify(done);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) openModal('pin');
    else notifyError(err);
    return false;
  } finally {
    machine.set({ busy: null });
    pokeRefresh();
  }
}
const isLaserView = (v: unknown): v is LaserView =>
  typeof v === 'object' && v !== null && 'connected' in v && 'homed' in v && 'job' in v;

/** Tælles op ved hvert stop. Et job, der er ved at blive gjort klar, tjekker den, før det sendes. */
let stopCount = 0;
export const stopMark = () => stopCount;

/**
 * Stopper alt, der bevæger sig. Går altid igennem, også når en anden handling venter.
 * Der står først »stoppet«, når maskinen har bekræftet det.
 */
export async function stopAll() {
  stopCount += 1;
  const vinylJob = activeVinylJob();
  const { laser, reachable } = machine.get();
  const work: Promise<string>[] = [];
  if (vinylJob) work.push(api.stopVinylJob(vinylJob.id).then(() => 'Vinylskæreren er stoppet, og kniven er løftet.'));
  if (!vinylJob || laser?.connected || laser?.job?.active || reachable === false) {
    machine.set({ stopping: true });
    work.push(api.stopLaser().then(() => 'Laseren er stoppet og slukket.'));
  }
  const results = await Promise.allSettled(work);
  machine.set({ stopping: false });
  for (const r of results) {
    if (r.status === 'fulfilled') notify(r.value, 'info');
    else {
      const why = r.reason instanceof ApiError && r.reason.status !== 0 ? r.reason.message : 'Stop nåede ikke frem. Brug afbryderen på maskinen.';
      notify(why, 'error');
    }
  }
  pokeRefresh();
}

export const pauseLaser = () => act('pause', api.pauseLaser);
export const resumeLaser = () => act('resume', api.resumeLaser);
export const readLaser = () => act('read', api.readLaserProfile, 'Laserens opsætning er læst.');
export const homeLaser = () => act('home', async () => {
  if (!machine.get().laser?.profile) await api.readLaserProfile();
  return api.homeLaser();
});
export const jogLaser = (x: number, y: number, step: number) => act('jog', () => api.jogLaser(x, y, step));
export const moveLaserTo = (x: number, y: number) => act('move', () => api.moveLaserTo(x, y));
export const setOrigin = (action: 'set' | 'clear') =>
  act('origin', () => api.setLaserOrigin(action), action === 'set' ? 'Nulpunktet er sat her.' : 'Nulpunktet er fjernet.');
export const unlockLaser = async () => {
  const ok = await confirmDialog({
    title: 'Lås laseren op?',
    body: 'Laseren ved ikke længere, hvor hovedet er. Kør den hjem bagefter, før du starter et job.',
    confirm: 'Lås op',
  });
  if (ok) await act('unlock', () => api.consoleLaser('$X').then((r) => r.laser), 'Laseren er låst op. Kør den hjem, før du starter.');
};
export const setTool = (name: 'exhaust' | 'air', on: boolean) =>
  act(`tool-${name}`, async () => machine.set({ tools: await api.setTool(name, on) }));

/* Fokus-prik: laseren slukker selv, hvis fornyelserne udebliver, fx når fanen lukkes. */
let fireTimer = 0;
let fireRenewal: Promise<unknown> = Promise.resolve();
export async function setFocusDot(on: boolean, power = 1.5) {
  window.clearInterval(fireTimer);
  // En fornyelse undervejs må ikke nå frem efter sluk-kommandoen.
  await fireRenewal;
  if (!on) return act('fire', () => api.fireLaser(false, 0));
  const lit = await act('fire', () => api.fireLaser(true, power));
  if (!lit) return false;
  const mark = stopCount;
  fireTimer = window.setInterval(() => {
    if (document.hidden || stopCount !== mark || machine.get().laser?.job?.fire_off_in_s === null) {
      return window.clearInterval(fireTimer);
    }
    fireRenewal = api.fireLaser(true, power)
      .then((laser) => machine.set({ laser }))
      .catch(() => window.clearInterval(fireTimer));
  }, 2000);
  return true;
}
