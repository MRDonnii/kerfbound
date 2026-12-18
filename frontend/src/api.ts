import { JobHistoryEntry, LaserView, MachineProfile, MaterialPreset, NetworkInfo, NotifyConfig, ParkedVinylJob, SystemStatus, ToolsStatus } from './types';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Megacut': '1',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch {
      const txt = await res.text();
      if (txt) msg = txt;
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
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
  realtimeLaser: (action: 'pause' | 'resume' | 'reset') =>
    apiJson<LaserView>('/api/laser/realtime', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  runLaserGcode: (gcode: string) =>
    apiJson<{ stopped: boolean; laser: LaserView }>('/api/laser/run-gcode', {
      method: 'POST',
      body: JSON.stringify({ gcode }),
    }),
  stopLaserFrame: () => apiJson<void>('/api/laser/frame/stop', { method: 'POST' }),
  getLaserFrameStatus: () => apiJson<Record<string, unknown>>('/api/laser/frame'),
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
    const res = await fetch('/api/fonts', {
      method: 'POST',
      headers: {
        'X-Megacut': '1',
        'Content-Type': 'application/octet-stream',
      },
      body: await file.arrayBuffer(),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body?.error) msg = body.error;
      } catch {
        const txt = await res.text();
        if (txt) msg = txt;
      }
      throw new Error(msg);
    }
    return res.json() as Promise<string[]>;
  },
  textToPaths: (text: string, family: string, bold = false, italic = false) =>
    apiJson<{ paths: [number, number][][]; width: number; height: number }>('/api/design', {
      method: 'POST',
      body: JSON.stringify({ format: 'text', text, family, bold, italic }),
    }),
  importDesign: (svg: string) =>
    apiJson<{ paths: [number, number][][]; width: number; height: number }>('/api/design', {
      method: 'POST',
      body: JSON.stringify({ format: 'svg', source: svg }),
    }),
  addVinylJob: (payload: Record<string, unknown>) =>
    apiJson<Record<string, unknown>>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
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
  listProjects: () => apiJson<import('./types').PiProjectSummary[]>('/api/projects'),
  saveProjectToPi: (proj: import('./types').KerfboundProject & { id?: string }) =>
    apiJson<import('./types').PiProjectSummary>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(proj),
    }),
  getProjectFromPi: (id: string) =>
    apiJson<import('./types').KerfboundProject & { id?: string }>(`/api/projects/${encodeURIComponent(id)}`),
  deleteProjectFromPi: (id: string) =>
    apiJson<void>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
