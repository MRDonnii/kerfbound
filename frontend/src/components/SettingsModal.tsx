import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Camera,
  Cpu,
  Download,
  Flame,
  History,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  Usb,
  X,
} from 'lucide-react';
import { api } from '../api';
import {
  AiConfig,
  AiModelsResponse,
  AiProvider,
  JobHistoryEntry,
  LaserView,
  MachineMode,
  MachineProfile,
  NotifyConfig,
} from '../types';
import { MACHINE_CATALOG } from '../machines';
import { InfoButton } from './HelpModal';

interface Props {
  laser: LaserView | null;
  machines: MachineProfile[];
  activeMachineId: string;
  version: string;
  onRefresh: () => void;
  onMachinesUpdated: (next: MachineProfile[]) => void;
  onSelectMachine: (machine: MachineProfile) => void;
  onFontsUpdated: (families: string[]) => void;
  onUploadFont: (file: File) => Promise<void>;
  onOpenHelp: (topicId: string) => void;
  onClose: () => void;
}

const GRBL_LABELS: Record<string, string> = {
  '30': 'Max laser-effekt (S-værdi)',
  '31': 'Min laser-effekt',
  '32': 'Laser-tilstand (1 = Til)',
  '100': 'X steps/mm',
  '101': 'Y steps/mm',
  '110': 'X max hastighed (mm/min)',
  '111': 'Y max hastighed (mm/min)',
  '120': 'X acceleration (mm/s²)',
  '121': 'Y acceleration (mm/s²)',
  '130': 'Arbejdsbredde X (mm)',
  '131': 'Arbejdsdybde Y (mm)',
};

interface RelayForm {
  via: '' | 'shelly' | 'home_assistant' | 'remove';
  url: string;
  channel: string;
  entity: string;
}

export const SettingsModal: React.FC<Props> = ({
  laser,
  machines,
  activeMachineId,
  version,
  onRefresh,
  onMachinesUpdated,
  onSelectMachine,
  onUploadFont,
  onOpenHelp,
  onClose,
}) => {
  const [tab, setTab] = useState<'machines' | 'ai' | 'grbl' | 'equipment' | 'usb' | 'history' | 'system'>('machines');
  const [aiCfg, setAiCfg] = useState<AiConfig | null>(null);
  const [aiModels, setAiModels] = useState<AiModelsResponse | null>(null);
  const [aiKeys, setAiKeys] = useState({ gemini: '', openai: '', custom: '' });
  const [aiTestMsg, setAiTestMsg] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [newMachine, setNewMachine] = useState({
    name: '',
    kind: 'laser' as MachineMode,
    widthMm: 400,
    heightMm: 400,
    maxS: 1000,
    maxSpeedMmMin: 10000,
  });
  const [ports, setPorts] = useState<{ path: string; target: string | null }[]>([]);
  const [history, setHistory] = useState<JobHistoryEntry[]>([]);
  const [notifyCfg, setNotifyCfg] = useState<NotifyConfig>({ enabled: false, webhook_url: '' });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Equipment & Camera setup (/api/laser/setup)
  const [setupKey, setSetupKey] = useState('');
  const [haToken, setHaToken] = useState('');
  const [cameraUrl, setCameraUrl] = useState('');
  const [removeCamera, setRemoveCamera] = useState(false);
  const [exhaust, setExhaust] = useState<RelayForm>({ via: '', url: '', channel: '0', entity: '' });
  const [air, setAir] = useState<RelayForm>({ via: '', url: '', channel: '0', entity: '' });

  // Update check state
  const [updateInfo, setUpdateInfo] = useState<{
    checked: boolean;
    available: boolean;
    latest: string | null;
    text: string;
  }>({ checked: false, available: false, latest: null, text: '' });

  const fontInputRef = useRef<HTMLInputElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const loadPorts = () => {
    api.getSerialPorts().then(setPorts).catch(() => {});
  };

  useEffect(() => {
    loadPorts();
    api.getJobHistory().then((h) => Array.isArray(h) && setHistory(h)).catch(() => {});
    api.getNotifyConfig().then(setNotifyCfg).catch(() => {});
    if (laser?.profile?.settings) {
      const init: Record<string, string> = {};
      for (const k of Object.keys(GRBL_LABELS)) {
        if (laser.profile.settings[k] !== undefined) {
          init[k] = String(laser.profile.settings[k]);
        }
      }
      setEdits(init);
    }
  }, [laser]);

  const handleWriteGrbl = async (key: string) => {
    const val = edits[key];
    if (val === undefined || val === '') return;
    setBusy(true);
    setMsg(null);
    try {
      await api.consoleLaser(`$${key}=${val}`);
      await api.readLaserProfile();
      onRefresh();
      setMsg(`Gemte $${key}=${val} i GRBL-controlleren.`);
    } catch (e) {
      setMsg(`Fejl: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEquipment = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const toPayload = (r: RelayForm) => ({
        via: r.via,
        url: r.url.trim(),
        channel: r.via === 'shelly' ? Math.max(0, Math.min(15, Number(r.channel) || 0)) : null,
        entity: r.entity.trim(),
      });
      await api.saveLaserSetup({
        key: setupKey,
        token: haToken.trim(),
        camera: cameraUrl.trim(),
        remove_camera: removeCamera,
        exhaust: toPayload(exhaust),
        air: toPayload(air),
      });
      setHaToken('');
      setRemoveCamera(false);
      setExhaust((e) => ({ ...e, via: '' }));
      setAir((a) => ({ ...a, via: '' }));
      onRefresh();
      setMsg('Udstyrs- og kameraopsætning gemt på Pi.');
    } catch (e) {
      setMsg(`Fejl: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCheckUpdate = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.checkUpdate();
      const latest = (res.latest as string | null | undefined) ?? null;
      const available = Boolean(res.available || latest);
      setUpdateInfo({
        checked: true,
        available,
        latest,
        text: available
          ? `Ny version klar: ${latest || 'opdatering fundet'}`
          : `Du kører allerede nyeste version (v${version}).`,
      });
    } catch (e) {
      setUpdateInfo({
        checked: true,
        available: false,
        latest: null,
        text: `Kunne ikke tjekke opdatering: ${(e as Error).message}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!window.confirm('Vil du installere opdateringen nu? Kerfbound genstarter kortvarigt.')) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.startUpdate();
      setMsg('Opdatering sat i gang! Vent ca. 15–20 sekunder og genindlæs siden.');
    } catch (e) {
      setMsg(`Fejl: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const [materials, parkedVinylJobs, jobHistory] = await Promise.all([
        api.getMaterials().catch(() => []),
        api.getVinylArchive().catch(() => []),
        api.getJobHistory().catch(() => []),
      ]);
      const safeJson = (k: string) => {
        try {
          const raw = localStorage.getItem(k);
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      };
      const backup = {
        format: 'kerfbound-backup-v1',
        exportedAt: new Date().toISOString(),
        version,
        materials: Array.isArray(materials) ? materials : [],
        parkedVinylJobs: Array.isArray(parkedVinylJobs) ? parkedVinylJobs : [],
        jobHistory: Array.isArray(jobHistory) ? jobHistory : [],
        cameraCalibration: safeJson('kerfbound-cam-cal'),
        savedPositions: safeJson('kerfbound-saved-pos'),
      };
      const dateStr = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `kerfbound-backup-${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setMsg(`Downloadede fuld backup (kerfbound-backup-${dateStr}.json).`);
    } catch (e) {
      setMsg(`Backup fejlede: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBackup = async (file: File) => {
    setBusy(true);
    setMsg(null);
    try {
      const data = JSON.parse(await file.text()) as {
        format?: string;
        materials?: unknown[];
        parkedVinylJobs?: unknown[];
        cameraCalibration?: unknown;
        savedPositions?: unknown;
      };
      if (data.format !== 'kerfbound-backup-v1') {
        throw new Error('Ugyldig backup-fil (forventede kerfbound-backup-v1).');
      }
      if (Array.isArray(data.materials)) {
        await api.saveMaterials(data.materials as Parameters<typeof api.saveMaterials>[0]);
      }
      if (Array.isArray(data.parkedVinylJobs)) {
        for (const job of data.parkedVinylJobs) {
          if (job && typeof job === 'object' && 'id' in job) {
            await api.saveVinylArchive(job as Parameters<typeof api.saveVinylArchive>[0]);
          }
        }
      }
      if (data.cameraCalibration) {
        try {
          localStorage.setItem('kerfbound-cam-cal', JSON.stringify(data.cameraCalibration));
        } catch {
          // ignore
        }
      }
      if (data.savedPositions) {
        try {
          localStorage.setItem('kerfbound-saved-pos', JSON.stringify(data.savedPositions));
        } catch {
          // ignore
        }
      }
      onRefresh();
      setMsg('Backup gendannet! Genindlæs siden hvis kamera-/positions-data er ændret.');
    } catch (e) {
      setMsg(`Gendan fejlede: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const renderRelayEditor = (
    title: string,
    state: RelayForm,
    setState: React.Dispatch<React.SetStateAction<RelayForm>>
  ) => (
    <div className="card">
      <div className="card-title">
        <span>{title}</span>
      </div>
      <div className="form-grid">
        <div className="field">
          <label>Handling / Type</label>
          <select
            value={state.via}
            onChange={(e) => setState({ ...state, via: e.target.value as RelayForm['via'] })}
          >
            <option value="">Uændret</option>
            <option value="shelly">Shelly (lokal IP)</option>
            <option value="home_assistant">Home Assistant (switch)</option>
            <option value="remove">Fjern tilbehør</option>
          </select>
        </div>
        {state.via === 'shelly' && (
          <>
            <div className="field">
              <label>Shelly lokal IPv4</label>
              <input
                type="text"
                placeholder="10.0.0.xx"
                value={state.url}
                onChange={(e) => setState({ ...state, url: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Kanal (0–15)</label>
              <input
                type="number"
                min={0}
                max={15}
                value={state.channel}
                onChange={(e) => setState({ ...state, channel: e.target.value })}
              />
            </div>
          </>
        )}
        {state.via === 'home_assistant' && (
          <>
            <div className="field">
              <label>Home Assistant URL</label>
              <input
                type="url"
                placeholder="http://10.0.0.xx:8123"
                value={state.url}
                onChange={(e) => setState({ ...state, url: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Switch-entitet</label>
              <input
                type="text"
                placeholder="switch.udsugning"
                value={state.entity}
                onChange={(e) => setState({ ...state, entity: e.target.value })}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(720px, 96vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Settings size={16} color="var(--accent)" />
            Maskin- &amp; Systemindstillinger
            <InfoButton topicId="grbl-console" onOpenHelp={onOpenHelp} />
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="dock-tabs">
          <button className={`dock-tab ${tab === 'machines' ? 'active' : ''}`} onClick={() => setTab('machines')}>
            <Plus size={13} /> Maskiner ({machines.length})
          </button>
          <button
            className={`dock-tab ${tab === 'ai' ? 'active' : ''}`}
            onClick={() => {
              setTab('ai');
              api.getAiConfig().then(setAiCfg).catch(() => {});
              api.getAiModels().then(setAiModels).catch(() => {});
            }}
          >
            <Sparkles size={13} /> AI
          </button>
          <button className={`dock-tab ${tab === 'grbl' ? 'active' : ''}`} onClick={() => setTab('grbl')}>
            <Cpu size={13} /> GRBL
          </button>
          <button className={`dock-tab ${tab === 'equipment' ? 'active' : ''}`} onClick={() => setTab('equipment')}>
            <Camera size={13} /> Udstyr &amp; Kamera
          </button>
          <button className={`dock-tab ${tab === 'usb' ? 'active' : ''}`} onClick={() => setTab('usb')}>
            <Usb size={13} /> USB
          </button>
          <button className={`dock-tab ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
            <History size={13} /> Historik
          </button>
          <button className={`dock-tab ${tab === 'system' ? 'active' : ''}`} onClick={() => setTab('system')}>
            <Settings size={13} /> System &amp; Backup
          </button>
        </div>

        <div className="modal-body">
          {tab === 'ai' && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>AI-udbyder (Ollama / Google Gemini / ChatGPT / Custom)</span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ fontSize: 11, padding: '3px 7px' }}
                    onClick={() => {
                      api.getAiModels().then(setAiModels).catch(() => {});
                      api.getAiConfig().then(setAiCfg).catch(() => {});
                    }}
                  >
                    <RefreshCw size={12} /> Opdatér modeller
                  </button>
                </div>
                {aiCfg ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={aiCfg.enabled}
                        onChange={(e) => setAiCfg({ ...aiCfg, enabled: e.target.checked })}
                      />
                      Aktivér AI Værksteds-hjælper i sidepanelet
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>Aktiv AI-udbyder</span>
                      <select
                        value={aiCfg.provider}
                        onChange={(e) => setAiCfg({ ...aiCfg, provider: e.target.value as AiProvider })}
                      >
                        <option value="ollama">Ollama (lokal server — ingen nøgle)</option>
                        <option value="gemini">Google Gemini (API-nøgle)</option>
                        <option value="openai">OpenAI / ChatGPT (API-nøgle)</option>
                        <option value="custom">Custom OpenAI-kompatibel (Groq / OpenRouter / LM Studio)</option>
                      </select>
                    </label>

                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontWeight: 600 }}>
                        Ollama {aiModels?.ollama_reachable ? '🟢 Online' : '⚪ Offline / tjek URL'}
                      </div>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>Server-URL</span>
                        <input
                          type="text"
                          value={aiCfg.ollama_url}
                          onChange={(e) => setAiCfg({ ...aiCfg, ollama_url: e.target.value })}
                          placeholder="http://10.0.0.10:11434"
                        />
                      </label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Tekstmodel</span>
                          {aiModels?.ollama_models?.length ? (
                            <select
                              value={aiCfg.ollama_model}
                              onChange={(e) => setAiCfg({ ...aiCfg, ollama_model: e.target.value })}
                            >
                              {!aiModels.ollama_models.includes(aiCfg.ollama_model) && (
                                <option value={aiCfg.ollama_model}>{aiCfg.ollama_model}</option>
                              )}
                              {aiModels.ollama_models.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={aiCfg.ollama_model}
                              onChange={(e) => setAiCfg({ ...aiCfg, ollama_model: e.target.value })}
                            />
                          )}
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Vision-model (billeder)</span>
                          {aiModels?.ollama_models?.length ? (
                            <select
                              value={aiCfg.ollama_vision_model}
                              onChange={(e) => setAiCfg({ ...aiCfg, ollama_vision_model: e.target.value })}
                            >
                              {!aiModels.ollama_models.includes(aiCfg.ollama_vision_model) && (
                                <option value={aiCfg.ollama_vision_model}>{aiCfg.ollama_vision_model}</option>
                              )}
                              {aiModels.ollama_models.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={aiCfg.ollama_vision_model}
                              onChange={(e) => setAiCfg({ ...aiCfg, ollama_vision_model: e.target.value })}
                            />
                          )}
                        </label>
                      </div>
                    </div>

                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontWeight: 600 }}>
                        Google Gemini {aiCfg.has_gemini_key ? '🔐 Nøgle gemt' : '⚪ Ingen nøgle'}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Gemini API-nøgle</span>
                          <input
                            type="password"
                            value={aiKeys.gemini}
                            onChange={(e) => setAiKeys({ ...aiKeys, gemini: e.target.value })}
                            placeholder={aiCfg.has_gemini_key ? '•••••••• (gemt)' : 'AIza...'}
                          />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Model</span>
                          <select
                            value={aiCfg.gemini_model}
                            onChange={(e) => setAiCfg({ ...aiCfg, gemini_model: e.target.value })}
                          >
                            <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                            <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                            <option value="gemini-2.0-flash">gemini-2.0-flash</option>
                          </select>
                        </label>
                      </div>
                      {aiCfg.has_gemini_key && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ alignSelf: 'flex-start', fontSize: 11, padding: '3px 7px' }}
                          onClick={async () => {
                            const updated = await api.saveAiConfig({ clear_gemini_key: true });
                            setAiCfg(updated);
                            setAiTestMsg('Gemini API-nøgle slettet.');
                          }}
                        >
                          Slet gemt Gemini-nøgle
                        </button>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontWeight: 600 }}>
                        OpenAI / ChatGPT {aiCfg.has_openai_key ? '🔐 Nøgle gemt' : '⚪ Ingen nøgle'}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>OpenAI API-nøgle</span>
                          <input
                            type="password"
                            value={aiKeys.openai}
                            onChange={(e) => setAiKeys({ ...aiKeys, openai: e.target.value })}
                            placeholder={aiCfg.has_openai_key ? '•••••••• (gemt)' : 'sk-...'}
                          />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Model</span>
                          <select
                            value={aiCfg.openai_model}
                            onChange={(e) => setAiCfg({ ...aiCfg, openai_model: e.target.value })}
                          >
                            <option value="gpt-4o-mini">gpt-4o-mini</option>
                            <option value="gpt-4o">gpt-4o</option>
                            <option value="gpt-4.1-mini">gpt-4.1-mini</option>
                          </select>
                        </label>
                      </div>
                      {aiCfg.has_openai_key && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ alignSelf: 'flex-start', fontSize: 11, padding: '3px 7px' }}
                          onClick={async () => {
                            const updated = await api.saveAiConfig({ clear_openai_key: true });
                            setAiCfg(updated);
                            setAiTestMsg('OpenAI API-nøgle slettet.');
                          }}
                        >
                          Slet gemt OpenAI-nøgle
                        </button>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontWeight: 600 }}>
                        Custom OpenAI-kompatibel {aiCfg.has_custom_key ? '🔐 Nøgle gemt' : ''}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Base-URL</span>
                          <input
                            type="text"
                            value={aiCfg.custom_url}
                            onChange={(e) => setAiCfg({ ...aiCfg, custom_url: e.target.value })}
                            placeholder="https://api.groq.com/openai/v1"
                          />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>Model</span>
                          <input
                            type="text"
                            value={aiCfg.custom_model}
                            onChange={(e) => setAiCfg({ ...aiCfg, custom_model: e.target.value })}
                            placeholder="llama-3.3-70b-versatile"
                          />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>API-nøgle (valgfri)</span>
                          <input
                            type="password"
                            value={aiKeys.custom}
                            onChange={(e) => setAiKeys({ ...aiKeys, custom: e.target.value })}
                            placeholder={aiCfg.has_custom_key ? '•••••••• (gemt)' : 'valgfri'}
                          />
                        </label>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={aiBusy}
                        onClick={async () => {
                          setAiBusy(true);
                          setAiTestMsg(null);
                          try {
                            const updated = await api.saveAiConfig({
                              enabled: aiCfg.enabled,
                              provider: aiCfg.provider,
                              ollama_url: aiCfg.ollama_url,
                              ollama_model: aiCfg.ollama_model,
                              ollama_vision_model: aiCfg.ollama_vision_model,
                              gemini_model: aiCfg.gemini_model,
                              gemini_key: aiKeys.gemini || undefined,
                              openai_model: aiCfg.openai_model,
                              openai_key: aiKeys.openai || undefined,
                              custom_url: aiCfg.custom_url,
                              custom_model: aiCfg.custom_model,
                              custom_key: aiKeys.custom || undefined,
                            });
                            setAiCfg(updated);
                            setAiKeys({ gemini: '', openai: '', custom: '' });
                            setAiTestMsg('AI-indstillinger gemt på Pi.');
                            api.getAiModels().then(setAiModels).catch(() => {});
                          } catch (err) {
                            setAiTestMsg(`Fejl: ${(err as Error).message}`);
                          } finally {
                            setAiBusy(false);
                          }
                        }}
                      >
                        <Save size={13} /> Gem AI-opsætning
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={aiBusy}
                        onClick={async () => {
                          setAiBusy(true);
                          setAiTestMsg('Tester forbindelse...');
                          const t0 = performance.now();
                          try {
                            const resp = await api.aiChat({
                              prompt: 'Svar med én kort sætning på dansk: AI-forbindelsen til Kerfbound virker!',
                            });
                            const ms = Math.round(performance.now() - t0);
                            setAiTestMsg(`✅ ${resp.provider} · ${resp.model} (${ms} ms): ${resp.reply}`);
                          } catch (err) {
                            setAiTestMsg(`❌ ${(err as Error).message}`);
                          } finally {
                            setAiBusy(false);
                          }
                        }}
                      >
                        <Send size={13} /> Test forbindelse
                      </button>
                    </div>
                    {aiTestMsg && (
                      <div style={{ fontSize: 11.5, padding: '7px 9px', borderRadius: 6, background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border)' }}>
                        {aiTestMsg}
                      </div>
                    )}
                    <div style={{ fontSize: 11, opacity: 0.7 }}>
                      API-nøgler gemmes kun lokalt på Pi&apos;en (<code>~/.local/share/megacut/ai.json</code>, chmod 600) og vises aldrig i browseren bagefter.
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, opacity: 0.7 }}>Indlæser AI-opsætning...</div>
                )}
              </div>
            </>
          )}

          {tab === 'machines' && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>Dine aktive maskiner ({machines.length})</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {machines.map((m) => (
                    <div
                      key={m.id}
                      className="row-between"
                      style={{
                        background: 'var(--bg-input)',
                        border: `1px solid ${m.id === activeMachineId ? 'var(--accent)' : 'var(--border)'}`,
                        borderRadius: 6,
                        padding: '7px 10px',
                      }}
                    >
                      <div className="row" style={{ gap: 8 }}>
                        {m.kind === 'laser' ? (
                          <Flame size={14} color="#f97316" />
                        ) : (
                          <Scissors size={14} color="#06b6d4" />
                        )}
                        <div style={{ fontSize: 12 }}>
                          <strong>{m.name}</strong>
                          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            {m.kind === 'laser'
                              ? `${m.widthMm}×${m.heightMm} mm · S${m.maxS ?? 1000} · ${m.protocol}`
                              : `${m.widthMm} mm bredde · ${m.protocol}`}
                          </div>
                        </div>
                      </div>
                      <div className="row">
                        {m.id !== activeMachineId && (
                          <button
                            className="btn"
                            style={{ padding: '3px 8px', fontSize: 11 }}
                            onClick={() => onSelectMachine(m)}
                          >
                            Brug
                          </button>
                        )}
                        <button
                          className="btn btn-icon btn-ghost"
                          style={{ width: 22, height: 22, color: '#f87171' }}
                          disabled={machines.length <= 1}
                          title="Fjern maskine"
                          onClick={async () => {
                            const next = machines.filter((x) => x.id !== m.id);
                            onMachinesUpdated(next);
                            await api.saveMachines(next).catch(() => {});
                            setMsg(`Fjernede "${m.name}".`);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Tilføj fra maskin-katalog (GRBL Laser &amp; HPGL Vinyl)</span>
                </div>
                <div className="form-grid">
                  {MACHINE_CATALOG.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn"
                      style={{ justifyContent: 'space-between', padding: '6px 9px', fontSize: 11.5 }}
                      onClick={async () => {
                        const created: MachineProfile = {
                          ...preset,
                          id: `${preset.id}-${Date.now().toString(36)}`,
                        };
                        const next = [...machines, created];
                        onMachinesUpdated(next);
                        await api.saveMachines(next).catch(() => {});
                        setMsg(`Tilføjede "${created.name}" til dine maskiner.`);
                      }}
                    >
                      <span className="row" style={{ gap: 6, overflow: 'hidden' }}>
                        {preset.kind === 'laser' ? (
                          <Flame size={12} color="#f97316" />
                        ) : (
                          <Scissors size={12} color="#06b6d4" />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {preset.name}
                        </span>
                      </span>
                      <span style={{ color: 'var(--text-dim)', fontFamily: 'var(--font-mono)', fontSize: 10 }}>
                        {preset.kind === 'laser' ? `${preset.widthMm}×${preset.heightMm}` : `${preset.widthMm}mm`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Opret egen maskine</span>
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Navn</label>
                    <input
                      type="text"
                      placeholder="Fx Garage-laser 600×400"
                      value={newMachine.name}
                      onChange={(e) => setNewMachine({ ...newMachine, name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Type</label>
                    <select
                      value={newMachine.kind}
                      onChange={(e) => setNewMachine({ ...newMachine, kind: e.target.value as MachineMode })}
                    >
                      <option value="laser">GRBL Laser</option>
                      <option value="vinyl">HPGL/DMPL Vinylplotter</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Bredde (mm)</label>
                    <input
                      type="number"
                      min={50}
                      max={3000}
                      value={newMachine.widthMm}
                      onChange={(e) => setNewMachine({ ...newMachine, widthMm: Number(e.target.value) || 400 })}
                    />
                  </div>
                  {newMachine.kind === 'laser' && (
                    <div className="field">
                      <label>Dybde (mm)</label>
                      <input
                        type="number"
                        min={50}
                        max={3000}
                        value={newMachine.heightMm}
                        onChange={(e) => setNewMachine({ ...newMachine, heightMm: Number(e.target.value) || 400 })}
                      />
                    </div>
                  )}
                </div>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    className="btn btn-primary"
                    disabled={!newMachine.name.trim()}
                    onClick={async () => {
                      const created: MachineProfile = {
                        id: `custom-${Date.now().toString(36)}`,
                        name: newMachine.name.trim(),
                        kind: newMachine.kind,
                        widthMm: newMachine.widthMm,
                        heightMm: newMachine.kind === 'laser' ? newMachine.heightMm : 5000,
                        maxS: newMachine.kind === 'laser' ? newMachine.maxS : undefined,
                        maxSpeedMmMin: newMachine.kind === 'laser' ? newMachine.maxSpeedMmMin : undefined,
                        useM4: newMachine.kind === 'laser' ? true : undefined,
                        protocol: newMachine.kind === 'laser' ? 'GRBL 1.1+' : 'HPGL / DMPL',
                      };
                      const next = [...machines, created];
                      onMachinesUpdated(next);
                      await api.saveMachines(next).catch(() => {});
                      onSelectMachine(created);
                      setNewMachine({ ...newMachine, name: '' });
                      setMsg(`Oprettede og valgte "${created.name}".`);
                    }}
                  >
                    <Plus size={13} /> Opret &amp; brug maskine
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'grbl' && (
            <>
              <div className="row-between">
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Firmware: <strong style={{ color: 'var(--text)' }}>{laser?.profile?.firmware || 'Ikke indlæst'}</strong>
                </span>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api.readLaserProfile();
                      onRefresh();
                      setMsg('GRBL-profil indlæst fra laseren.');
                    } catch (e) {
                      setMsg(`Fejl: ${(e as Error).message}`);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <RefreshCw size={13} /> Læs fra laser
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {Object.entries(GRBL_LABELS).map(([k, label]) => (
                  <div
                    key={k}
                    className="row-between"
                    style={{
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '6px 10px',
                    }}
                  >
                    <div style={{ fontSize: 12 }}>
                      <code style={{ color: 'var(--accent)', marginRight: 8 }}>${k}</code>
                      <span>{label}</span>
                    </div>
                    <div className="row">
                      <input
                        type="text"
                        value={edits[k] ?? ''}
                        onChange={(e) => setEdits({ ...edits, [k]: e.target.value })}
                        style={{
                          width: 82,
                          background: 'var(--bg-panel)',
                          border: '1px solid var(--border)',
                          borderRadius: 5,
                          padding: '4px 6px',
                          color: 'var(--text)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 12,
                          textAlign: 'right',
                        }}
                      />
                      <button
                        className="btn btn-icon"
                        disabled={busy || !laser?.connected}
                        onClick={() => handleWriteGrbl(k)}
                        title={`Skriv $${k} til GRBL`}
                      >
                        <Save size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'equipment' && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>Kamera RTSP-adresse</span>
                </div>
                <div className="field">
                  <label>RTSP / RTSPS URL (efterlad tom for uændret)</label>
                  <input
                    type="text"
                    placeholder="rtsps://..."
                    value={cameraUrl}
                    disabled={removeCamera}
                    onChange={(e) => setCameraUrl(e.target.value)}
                  />
                </div>
                <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={removeCamera}
                    onChange={(e) => setRemoveCamera(e.target.checked)}
                  />
                  Fjern nuværende kamera-URL
                </label>
              </div>

              {renderRelayEditor('Udsugning (Exhaust)', exhaust, setExhaust)}
              {renderRelayEditor('Air Assist (Luft)', air, setAir)}

              {(exhaust.via !== '' || air.via !== '') && (
                <div className="card">
                  <div className="card-title">
                    <span>Sikkerhed &amp; Tokens (påkrævet ved relæ-ændringer)</span>
                  </div>
                  <div className="form-grid">
                    <div className="field">
                      <label>Opsætningsnøgle (KERFBOUND_SETUP_KEY)</label>
                      <input
                        type="password"
                        value={setupKey}
                        onChange={(e) => setSetupKey(e.target.value)}
                        placeholder="Indtast opsætningsnøgle"
                      />
                    </div>
                    {(exhaust.via === 'home_assistant' || air.via === 'home_assistant') && (
                      <div className="field">
                        <label>Home Assistant Token (valgfrit ved opdatering)</label>
                        <input
                          type="password"
                          value={haToken}
                          onChange={(e) => setHaToken(e.target.value)}
                          placeholder="Long-lived access token"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="row-between">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => fontInputRef.current?.click()}
                >
                  <Upload size={13} /> Upload skrifttype (.ttf / .otf)
                </button>
                <input
                  ref={fontInputRef}
                  type="file"
                  accept=".ttf,.otf,.ttc"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    setBusy(true);
                    setMsg(null);
                    try {
                      await onUploadFont(f);
                      setMsg(`Skrifttype "${f.name}" uploadet til Pi’en!`);
                    } catch (err) {
                      setMsg(`Fejl: ${(err as Error).message}`);
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
                <button className="btn btn-primary" disabled={busy} onClick={handleSaveEquipment}>
                  <Save size={13} /> Gem udstyr &amp; kamera
                </button>
              </div>
            </>
          )}

          {tab === 'usb' && (
            <>
              <div className="row-between">
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Fundne serielle USB-enheder på Raspberry Pi’en
                </span>
                <button className="btn" onClick={loadPorts}>
                  <RefreshCw size={13} /> Opdatér
                </button>
              </div>
              {ports.length === 0 ? (
                <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Ingen USB-serielle porte fundet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {ports.map((p) => (
                    <div
                      key={p.path}
                      style={{
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        padding: '8px 10px',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                      }}
                    >
                      <div style={{ color: 'var(--text)' }}>{p.path}</div>
                      {p.target && <div style={{ color: 'var(--text-dim)' }}>→ {p.target}</div>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'history' && (
            <>
              <div className="card">
                <div className="card-title">
                  <span className="row"><Bell size={12} /> Færdig-notifikation (Webhook / Home Assistant)</span>
                </div>
                <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={notifyCfg.enabled}
                    onChange={(e) => setNotifyCfg({ ...notifyCfg, enabled: e.target.checked })}
                  />
                  Send besked når et laser- eller vinyljob afslutter
                </label>
                <div className="field">
                  <label>Webhook URL (fx Home Assistant automation webhook)</label>
                  <input
                    type="url"
                    placeholder="http://din-home-assistant:8123/api/webhook/kerfbound_done"
                    value={notifyCfg.webhook_url}
                    onChange={(e) => setNotifyCfg({ ...notifyCfg, webhook_url: e.target.value })}
                  />
                </div>
                <div className="row">
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.saveNotifyConfig(notifyCfg);
                        setMsg('Notifikationsopsætning gemt på Pi.');
                      } catch (e) {
                        setMsg(`Fejl: ${(e as Error).message}`);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Save size={12} /> Gem opsætning
                  </button>
                  <button
                    className="btn"
                    disabled={busy || !notifyCfg.webhook_url.trim()}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.saveNotifyConfig(notifyCfg);
                        await api.testNotify();
                        setMsg('Test-notifikation sendt!');
                      } catch (e) {
                        setMsg(`Fejl: ${(e as Error).message}`);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Send size={12} /> Send test
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Seneste kørte jobs ({history.length})</span>
                </div>
                {history.length === 0 ? (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Ingen jobs logget endnu.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {history.slice(0, 25).map((h) => (
                      <div
                        key={h.id}
                        className="row-between"
                        style={{
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          padding: '6px 9px',
                          fontSize: 11,
                        }}
                      >
                        <span>
                          <strong style={{ color: h.machine === 'laser' ? '#fdba74' : '#67e8f9', marginRight: 6 }}>
                            {h.machine === 'laser' ? 'LASER' : 'VINYL'}
                          </strong>
                          {h.name}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                          {Math.round(h.durationSec)}s · {new Date(h.timestamp).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'system' && (
            <>
              <div className="card">
                <div className="row-between">
                  <span>Kerfbound Studio version</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>v{version}</strong>
                </div>
                <div className="row-between">
                  <span>Platform</span>
                  <span style={{ color: 'var(--text-muted)' }}>Raspberry Pi · Rust + Embedded React/TS</span>
                </div>
                <div className="row-between">
                  <span>Auto-gem af arbejdsflade</span>
                  <span style={{ color: 'var(--ok)' }}>Aktiv (localStorage)</span>
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Softwareopdatering (GitHub)</span>
                </div>
                <div className="row">
                  <button className="btn" disabled={busy} onClick={handleCheckUpdate}>
                    <RefreshCw size={13} /> Søg efter opdatering
                  </button>
                  {updateInfo.available && (
                    <button className="btn btn-primary" disabled={busy} onClick={handleInstallUpdate}>
                      <Download size={13} /> Installér opdatering
                    </button>
                  )}
                </div>
                {updateInfo.text && (
                  <div style={{ fontSize: 12, color: updateInfo.available ? 'var(--accent)' : 'var(--text-muted)' }}>
                    {updateInfo.text}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Værksteds-backup &amp; Gendan (.json)</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Samler materialeprofiler, parkerede vinyl-opgaver, job-historik, kamera-kalibrering og gemte laser-positioner i én fil.
                </div>
                <div className="row">
                  <button className="btn btn-primary" disabled={busy} onClick={handleDownloadBackup}>
                    <Download size={13} /> Download fuld backup
                  </button>
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => backupInputRef.current?.click()}
                  >
                    <Upload size={13} /> Gendan fra backup…
                  </button>
                  <input
                    ref={backupInputRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handleRestoreBackup(f);
                    }}
                  />
                </div>
              </div>
            </>
          )}

          {msg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{msg}</div>}
        </div>
      </div>
    </div>
  );
};
