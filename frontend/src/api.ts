import { JobHistoryEntry, LaserView, MachineProfile, MaterialPreset, NetworkInfo, NotifyConfig, ParkedVinylJob, RunGcodeRequest, SystemStatus, ToolsStatus } from './types';

/** Fejl fra serveren, altid med en dansk besked, der kan vises direkte. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Kaldes, når forbindelsen til Pi'en forsvinder eller kommer igen. */
let onReachable: ((ok: boolean) => void) | null = null;
export const setReachabilityListener = (fn: ((ok: boolean) => void) | null) => {
  onReachable = fn;
};

const STATUS_TEXT: Record<number, string> = {
  401: 'Indtast koden til maskinen først.',
  403: 'Adgangen blev afvist. Åbn Kerfbound på Pi’ens egen adresse.',
  404: 'Det findes ikke længere på Pi’en.',
  413: 'Filen er for stor til at sende.',
  422: 'Pi’en kunne ikke forstå oplysningerne.',
};

export async function request(url: string, init: RequestInit = {}, timeoutMs = 20000): Promise<Response> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Megacut': '1', ...(init.headers ?? {}) },
    });
  } catch {
    onReachable?.(false);
    throw new ApiError(
      ctl.signal.aborted ? 'Pi’en svarede ikke i tide.' : 'Der er ingen forbindelse til Pi’en.',
      0
    );
  } finally {
    window.clearTimeout(timer);
  }
  onReachable?.(true);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = '';
    try {
      msg = JSON.parse(text)?.error ?? '';
    } catch {
      // Rå tekst fra serveren er teknisk engelsk og vises ikke.
    }
    throw new ApiError(msg || STATUS_TEXT[res.status] || `Pi’en meldte fejl ${res.status}.`, res.status);
  }
  return res;
}

async function apiJson<T>(url: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  const res = await request(url, init, timeoutMs);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface TextOutlineRequest {
  text: string; // flere linjer adskilt af \n
  family: string; // navn fra /api/fonts eller sans-serif | serif | monospace
  size: number; // skriftstørrelse (em) i mm
  bold: boolean;
  italic: boolean;
  letter_spacing: number; // mm
  line_height: number; // faktor
  align: 'left' | 'center' | 'right';
}

export interface TextOutlineResponse {
  /** Lukkede konturer. Huller er egne konturer (lige/ulige-reglen gælder). */
  contours: [number, number][][];
  width: number; // tekstboksens bredde (fremløb)
  height: number; // antal linjer * linjehøjde
  baseline: number; // første linjes grundlinje målt fra toppen
  family_used: string;
  missing: string[]; // tegn, skriften ikke har
}

export const api = {
  getVersion: () => apiJson<{ version: string }>('/api/version'),
  getStatus: () => apiJson<SystemStatus>('/api/status'),
  getSerialPorts: () => apiJson<{ path: string; target: string | null }[]>('/api/serial-ports'),
  checkUpdate: () =>
    apiJson<{ current?: string; latest?: string | null; available?: boolean }>('/api/update'),
  startUpdate: () => apiJson<Record<string, unknown>>('/api/update', { method: 'POST' }),
  saveLaserSetup: (payload: Record<string, unknown>) =>
    apiJson<Record<string, unknown>>('/api/laser/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getNetwork: () => apiJson<NetworkInfo>('/api/network'),
  setNetwork: (payload: {
    method: 'auto' | 'manual';
    ip?: string;
    prefix?: number;
    gateway?: string;
    dns?: string[];
  }) =>
    apiJson<{ ok: boolean; method: string; target_url: string | null; fallback_url: string }>(
      '/api/network',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Laser
  getLaser: () => apiJson<LaserView>('/api/laser'),
  getLaserStatus: () => apiJson<LaserView>('/api/laser/status'),
  readLaserProfile: () => apiJson<LaserView>('/api/laser/read', { method: 'POST' }),
  homeLaser: () => apiJson<LaserView>('/api/laser/home', { method: 'POST' }),
  jogLaser: (x: number, y: number, step: number) =>
    apiJson<LaserView>('/api/laser/jog', {
      method: 'POST',
      body: JSON.stringify({ x, y, step }),
    }),
  consoleLaser: (command: string) =>
    apiJson<{ lines: string[]; laser: LaserView }>('/api/laser/console', {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),
  fireLaser: (on: boolean, power: number) =>
    apiJson<LaserView>('/api/laser/fire', {
      method: 'POST',
      body: JSON.stringify({ on, power }),
    }),
  /** Virker altid, også midt i job og homing. Lykkes først, når laseren har bekræftet, at den er slukket. */
  stopLaser: () => apiJson<{ confirmed: boolean }>('/api/laser/stop', { method: 'POST' }, 6000),
  pauseLaser: () => apiJson<void>('/api/laser/pause', { method: 'POST' }, 6000),
  resumeLaser: () => apiJson<void>('/api/laser/resume', { method: 'POST' }, 6000),
  /** Svarer straks, når jobbet er godkendt og startet. Følg det i LaserView.job. */
  runLaserGcode: (req: RunGcodeRequest) =>
    apiJson<{ started: boolean }>('/api/laser/run-gcode', { method: 'POST', body: JSON.stringify(req) }, 60000),
  /** Bruger hovedets nuværende sted som nulpunkt, eller fjerner nulpunktet igen. */
  setLaserOrigin: (action: 'set' | 'clear') =>
    apiJson<LaserView>('/api/laser/origin', { method: 'POST', body: JSON.stringify({ action }) }),
  /** Kører hovedet til et punkt i bordets mm (y opad som på maskinen). Laseren er slukket imens. */
  moveLaserTo: (x: number, y: number) =>
    apiJson<LaserView>('/api/laser/move', { method: 'POST', body: JSON.stringify({ x, y }) }, 60000),
  runPowerTest: (feed: number) =>
    apiJson<{ stopped: boolean; laser: LaserView }>('/api/laser/power-test', {
      method: 'POST',
      body: JSON.stringify({ feed }),
    }),

  // Tools & Camera
  getTools: () => apiJson<ToolsStatus>('/api/laser/tools'),
  setTool: (name: 'exhaust' | 'air', on: boolean) =>
    apiJson<ToolsStatus>(`/api/laser/tools/${name}`, {
      method: 'POST',
      body: JSON.stringify({ on }),
    }),

  // Materials
  getMaterials: () => apiJson<MaterialPreset[]>('/api/materials'),
  saveMaterials: (materials: MaterialPreset[]) =>
    apiJson<void>('/api/materials', {
      method: 'POST',
      body: JSON.stringify(materials),
    }),

  // Machine profiles (multi-machine library)
  getMachines: () => apiJson<MachineProfile[]>('/api/machines'),
  saveMachines: (machines: MachineProfile[]) =>
    apiJson<void>('/api/machines', {
      method: 'POST',
      body: JSON.stringify(machines),
    }),

  // Fonts & TrueType vector text + Vinyl Design
  getFonts: () => apiJson<string[] | { families?: string[] }>('/api/fonts'),
  uploadFont: async (file: File): Promise<string[]> => {
    const res = await request(
      '/api/fonts',
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() },
      60000
    );
    return res.json() as Promise<string[]>;
  },
  /** Bogstavernes rigtige omrids i mm, y nedad som på tegnefladen, (0,0) = tekstboksens øverste venstre hjørne. */
  textOutlines: (req: TextOutlineRequest) =>
    apiJson<TextOutlineResponse>('/api/text', { method: 'POST', body: JSON.stringify(req) }),
  importDesign: (svg: string) =>
    apiJson<{ paths: [number, number][][]; width: number; height: number }>('/api/design', {
      method: 'POST',
      body: JSON.stringify({ format: 'svg', source: svg }),
    }),
  addVinylJob: (payload: Record<string, unknown>) =>
    apiJson<{ id: string }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  previewVinylJob: (payload: Record<string, unknown>) =>
    apiJson<{ hpgl: string; seconds: number; travel_mm: number; cut_mm: number }>('/api/jobs/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  downloadBackup: async (includeSecrets = false): Promise<string> => {
    const res = await request(includeSecrets ? '/api/backup?secrets=1' : '/api/backup', {}, 60000);
    return res.text();
  },
  restoreBackup: (backupJson: string) =>
    apiJson<{ projects: number; materials: number; machines: number; archive: number; history: number; fonts: number; settings: number }>(
      '/api/backup',
      { method: 'POST', body: backupJson },
      60000
    ),
  startVinylJob: (id: string) => apiJson<void>(`/api/jobs/${id}/start`, { method: 'POST' }),
  stopVinylJob: (id: string) => apiJson<void>(`/api/jobs/${id}/stop`, { method: 'POST' }),
  removeVinylJob: (id: string) => apiJson<void>(`/api/jobs/${id}/remove`, { method: 'POST' }),
  getVinylArchive: () => apiJson<ParkedVinylJob[]>('/api/vinyl/archive'),
  saveVinylArchive: (item: ParkedVinylJob) =>
    apiJson<ParkedVinylJob[]>('/api/vinyl/archive', {
      method: 'POST',
      body: JSON.stringify(item),
    }),
  deleteVinylArchive: (id: string) =>
    apiJson<ParkedVinylJob[]>(`/api/vinyl/archive/${encodeURIComponent(id)}`, {
      method: 'POST',
    }),
  getJobHistory: () => apiJson<JobHistoryEntry[]>('/api/history'),
  addJobHistory: (entry: JobHistoryEntry) =>
    apiJson<JobHistoryEntry[]>('/api/history', {
      method: 'POST',
      body: JSON.stringify(entry),
    }),
  getNotifyConfig: () => apiJson<NotifyConfig>('/api/notify'),
  saveNotifyConfig: (cfg: NotifyConfig) =>
    apiJson<void>('/api/notify', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),
  testNotify: () => apiJson<void>('/api/notify/test', { method: 'POST' }),
  getAiConfig: () => apiJson<import('./types').AiConfig>('/api/ai/config'),
  saveAiConfig: (upd: import('./types').AiConfigUpdate) =>
    apiJson<import('./types').AiConfig>('/api/ai/config', {
      method: 'POST',
      body: JSON.stringify(upd),
    }),
  getAiModels: () => apiJson<import('./types').AiModelsResponse>('/api/ai/models'),
  aiChat: (req: {
    prompt: string;
    system?: string;
    context?: string;
    image_base64?: string;
    image_mime?: string;
    provider_override?: string;
  }) =>
    apiJson<import('./types').AiChatResponse>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  getAccess: () => apiJson<{ enabled: boolean; ok: boolean }>('/api/access'),
  unlockAccess: (pin: string) =>
    apiJson<{ enabled: boolean; ok: boolean }>('/api/access', { method: 'POST', body: JSON.stringify({ pin }) }),
  setupAccess: (payload: { enabled: boolean; pin?: string; current_pin?: string }) =>
    apiJson<{ enabled: boolean; ok: boolean }>('/api/access/setup', { method: 'POST', body: JSON.stringify(payload) }),
  listProjects: () => apiJson<import('./types').PiProjectSummary[]>('/api/projects'),
  /** Uden `id` oprettes et nyt. `updated_at` er den udgave, der er rettet i; er den for gammel, svares 409. */
  saveProjectToPi: (proj: import('./types').KerfboundProject & { id?: string; updated_at?: number; force?: boolean }) =>
    apiJson<import('./types').PiProjectSummary>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(proj),
    }),
  getProjectFromPi: (id: string) =>
    apiJson<import('./types').KerfboundProject & { id?: string; updated_at?: number }>(`/api/projects/${encodeURIComponent(id)}`),
  deleteProjectFromPi: (id: string) =>
    apiJson<void>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
