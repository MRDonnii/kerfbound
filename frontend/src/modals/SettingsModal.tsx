import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { DEFAULT_MACHINES, MACHINE_CATALOG } from '../machines';
import { chooseFiles, download } from '../state/files';
import { loadLibrary, machine, readLaser, selectMachine, useMachine } from '../state/machine';
import { confirmDialog, notify, notifyError, setTheme, ThemeChoice, useUi } from '../state/ui';
import {
  AiConfig,
  AiModelsResponse,
  AiProvider,
  JobHistoryEntry,
  MachineMode,
  MachineProfile,
  NotifyConfig,
} from '../types';
import {
  Button,
  Empty,
  Field,
  Modal,
  Notice,
  NumberField,
  Section,
  Segmented,
  Select,
  Switch,
  Tabs,
  TextInput,
  formatDate,
  formatDuration,
  formatNumber,
} from '../ui';

type SettingsTab = 'machines' | 'equipment' | 'ai' | 'access' | 'history' | 'data';

const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'machines', label: 'Maskiner' },
  { id: 'equipment', label: 'Udstyr & udseende' },
  { id: 'ai', label: 'AI-hjælper' },
  { id: 'access', label: 'Adgangskode' },
  { id: 'history', label: 'Historik' },
  { id: 'data', label: 'Sikkerhedskopi & opdatering' },
];

function initialTab(detail?: string): SettingsTab {
  if (
    detail === 'machines' ||
    detail === 'equipment' ||
    detail === 'ai' ||
    detail === 'access' ||
    detail === 'history' ||
    detail === 'data'
  ) {
    return detail;
  }
  if (detail === 'laser' || detail === 'vinyl') return 'machines';
  return 'machines';
}

const KNOWN_CATALOG: MachineProfile[] = (() => {
  const seen = new Set<string>();
  const out: MachineProfile[] = [];
  for (const m of [...DEFAULT_MACHINES, ...MACHINE_CATALOG]) {
    if (seen.has(m.name)) continue;
    seen.add(m.name);
    out.push(m);
  }
  return out;
})();

const GRBL_LABELS: Record<string, string> = {
  '30': 'Højeste laserstyrke (S-værdi)',
  '31': 'Laveste laserstyrke',
  '32': 'Lasertilstand (1 = til)',
  '100': 'X trin pr. mm',
  '101': 'Y trin pr. mm',
  '110': 'X højeste fart (mm/min)',
  '111': 'Y højeste fart (mm/min)',
  '120': 'X acceleration (mm/s²)',
  '121': 'Y acceleration (mm/s²)',
  '130': 'Bordbredde X (mm)',
  '131': 'Borddybde Y (mm)',
};

const SOUND_KEY = 'kerfbound.soundDone';

function readSoundPref(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === '1';
  } catch {
    return false;
  }
}

function playPreviewSound() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    window.setTimeout(() => void ctx.close(), 500);
  } catch {
    notify('Browseren kunne ikke afspille lyden her.', 'warn');
  }
}

interface RelayForm {
  via: '' | 'shelly' | 'home_assistant' | 'remove';
  url: string;
  channel: number;
  entity: string;
}

interface UpdateCheckResponse {
  current?: string;
  latest?: string | null;
  available?: boolean;
  notes?: string;
  last?: {
    status?: string;
    version?: string | null;
    message?: string;
    time?: number;
  } | null;
}

const HISTORY_STATUS_TEXT: Record<JobHistoryEntry['status'], string> = {
  done: 'Færdig',
  stopped: 'Stoppet',
  queued: 'I kø',
  error: 'Fejl',
};

const HISTORY_STATUS_DOT: Record<JobHistoryEntry['status'], string> = {
  done: 'dot dot-ok',
  stopped: 'dot dot-warn',
  queued: 'dot',
  error: 'dot dot-error',
};

const PROVIDER_OPTIONS: readonly { value: AiProvider; label: string }[] = [
  { value: 'ollama', label: 'Ollama på lokal server' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'openai', label: 'OpenAI (ChatGPT)' },
  { value: 'custom', label: 'Anden kompatibel server' },
];

const DEFAULT_GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
const DEFAULT_OPENAI_MODELS = ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'];

const STATUS_FROM_UPDATE: Record<string, 'ok' | 'warn' | 'error' | 'info'> = {
  ok: 'ok',
  rolled_back: 'warn',
  failed: 'error',
};

const ModelField: React.FC<{
  label: string;
  value: string;
  options: string[];
  placeholder?: string;
  onChange: (value: string) => void;
}> = ({ label, value, options, placeholder, onChange }) => {
  const [manual, setManual] = useState(false);
  const uniqueOptions = useMemo(() => {
    const list = Array.from(new Set([...(value ? [value] : []), ...options].filter(Boolean)));
    return list.map((m) => ({ value: m, label: m }));
  }, [options, value]);

  const useDropdown = !manual && options.length > 0 && uniqueOptions.length > 0;

  return (
    <Field
      label={
        <span className="row spread">
          <span>{label}</span>
          {options.length > 0 && (
            <Button size="sm" variant="quiet" onClick={() => setManual((v) => !v)}>
              {useDropdown ? 'Skriv selv' : 'Vælg fra liste'}
            </Button>
          )}
        </span>
      }
    >
      {({ id }) =>
        useDropdown ? (
          <Select id={id} value={value || uniqueOptions[0].value} options={uniqueOptions} onChange={onChange} />
        ) : (
          <TextInput id={id} value={value} placeholder={placeholder} onChange={onChange} />
        )
      }
    </Field>
  );
};

export const SettingsModal: React.FC<{ detail?: string; onClose: () => void }> = ({ detail, onClose }) => {
  const [tab, setTab] = useState<SettingsTab>(() => initialTab(detail));

  const machines = useMachine((s) => s.machines);
  const activeMachine = useMachine((s) => s.activeMachine);
  const laser = useMachine((s) => s.laser);
  const tools = useMachine((s) => s.tools);
  const fonts = useMachine((s) => s.fonts);
  const version = useMachine((s) => s.version);
  const theme = useUi((s) => s.theme);

  const [busy, setBusy] = useState<string | null>(null);
  const [ports, setPorts] = useState<{ path: string; target: string | null }[]>([]);

  // Maskine-redigering og oprettelse
  const [editing, setEditing] = useState<MachineProfile | null>(null);
  const [newMachine, setNewMachine] = useState<{
    name: string;
    kind: MachineMode;
    widthMm: number;
    heightMm: number;
    maxS: number;
    maxSpeedMmMin: number;
    useM4: boolean;
    port: string;
  }>({
    name: '',
    kind: 'laser',
    widthMm: 400,
    heightMm: 400,
    maxS: 1000,
    maxSpeedMmMin: 10000,
    useM4: true,
    port: '',
  });
  const [grblEdits, setGrblEdits] = useState<Record<string, string>>({});

  // Udstyr & udseende
  const [soundDone, setSoundDone] = useState<boolean>(readSoundPref);
  const [cameraUrl, setCameraUrl] = useState('');
  const [removeCamera, setRemoveCamera] = useState(false);
  const [exhaust, setExhaust] = useState<RelayForm>({ via: '', url: '', channel: 0, entity: '' });
  const [air, setAir] = useState<RelayForm>({ via: '', url: '', channel: 0, entity: '' });
  const [setupKey, setSetupKey] = useState('');
  const [haToken, setHaToken] = useState('');
  const [notifyCfg, setNotifyCfg] = useState<NotifyConfig>({ enabled: false, webhook_url: '' });
  const [notifyLoaded, setNotifyLoaded] = useState(false);

  // AI-hjælper
  const [aiCfg, setAiCfg] = useState<AiConfig | null>(null);
  const [aiModels, setAiModels] = useState<AiModelsResponse | null>(null);
  const [aiKeys, setAiKeys] = useState({ gemini: '', openai: '', custom: '' });
  const [aiTestResult, setAiTestResult] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  // Adgangskode
  const [accessState, setAccessState] = useState<{ enabled: boolean; ok: boolean } | null>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [repeatPin, setRepeatPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  // Historik
  const [history, setHistory] = useState<JobHistoryEntry[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | MachineMode>('all');
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // Sikkerhedskopi & opdatering
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [restoreSummary, setRestoreSummary] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [updateStarted, setUpdateStarted] = useState(false);

  const loadPorts = () => {
    api.getSerialPorts().then((list) => Array.isArray(list) && setPorts(list)).catch(() => {});
  };

  const loadHistory = async () => {
    try {
      const list = await api.getJobHistory();
      if (Array.isArray(list)) setHistory(list);
      setHistoryLoaded(true);
    } catch (err) {
      notifyError(err);
    }
  };

  const loadAi = async () => {
    const [cfg, models] = await Promise.all([
      api.getAiConfig().catch((err) => {
        notifyError(err);
        return null;
      }),
      api.getAiModels().catch(() => null),
    ]);
    if (cfg) setAiCfg(cfg);
    if (models) setAiModels(models);
  };

  const loadAccess = async () => {
    try {
      const state = await api.getAccess();
      setAccessState(state);
    } catch (err) {
      notifyError(err);
    }
  };

  useEffect(() => {
    loadPorts();
  }, []);

  useEffect(() => {
    if (!laser?.profile?.settings) return;
    const next: Record<string, string> = {};
    for (const k of Object.keys(GRBL_LABELS)) {
      if (laser.profile.settings[k] !== undefined) next[k] = String(laser.profile.settings[k]);
    }
    setGrblEdits(next);
  }, [laser?.profile?.settings]);

  useEffect(() => {
    if (tab === 'equipment' && !notifyLoaded) {
      api
        .getNotifyConfig()
        .then((cfg) => {
          setNotifyCfg(cfg);
          setNotifyLoaded(true);
        })
        .catch(() => {});
    }
    if (tab === 'ai' && !aiCfg) {
      void loadAi();
    }
    if (tab === 'access' && !accessState) {
      void loadAccess();
    }
    if (tab === 'history' && !historyLoaded) {
      void loadHistory();
    }
  }, [tab, notifyLoaded, aiCfg, accessState, historyLoaded]);

  const persistMachines = async (next: MachineProfile[], actionKey: string, doneMessage: string) => {
    setBusy(actionKey);
    try {
      await api.saveMachines(next);
      machine.set({ machines: next });
      notify(doneMessage);
      return true;
    } catch (err) {
      notifyError(err);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing || !editing.name.trim()) return;
    const cleaned: MachineProfile = {
      ...editing,
      name: editing.name.trim(),
      widthMm: Math.max(50, editing.widthMm),
      heightMm: editing.kind === 'laser' ? Math.max(50, editing.heightMm) : 5000,
      maxS: editing.kind === 'laser' ? Math.max(1, editing.maxS ?? 1000) : undefined,
      maxSpeedMmMin: editing.kind === 'laser' ? Math.max(100, editing.maxSpeedMmMin ?? 10000) : undefined,
      useM4: editing.kind === 'laser' ? Boolean(editing.useM4 ?? true) : undefined,
      port: editing.port?.trim() || undefined,
    };
    const next = machines.map((m) => (m.id === cleaned.id ? cleaned : m));
    const ok = await persistMachines(next, 'save-machine', `»${cleaned.name}« er gemt.`);
    if (ok) setEditing(null);
  };

  const handleRemoveMachine = async (m: MachineProfile) => {
    const sameKind = machines.filter((x) => x.kind === m.kind);
    if (sameKind.length <= 1) {
      notify('Der skal være mindst én maskine af hver type.', 'warn');
      return;
    }
    const ok = await confirmDialog({
      title: `Fjern »${m.name}«?`,
      body: 'Maskinen slettes fra listen over dine maskiner på Pi’en.',
      confirm: 'Fjern maskine',
      danger: true,
    });
    if (!ok) return;
    const next = machines.filter((x) => x.id !== m.id);
    const saved = await persistMachines(next, `del-${m.id}`, `»${m.name}« er fjernet.`);
    if (saved && activeMachine[m.kind] === m.id) {
      const replacement = next.find((x) => x.kind === m.kind);
      if (replacement) selectMachine(replacement);
    }
    if (saved && editing?.id === m.id) setEditing(null);
  };

  const handleAddFromCatalog = async (preset: MachineProfile) => {
    const created: MachineProfile = {
      ...preset,
      id: `${preset.id}-${Date.now().toString(36)}`,
    };
    const next = [...machines, created];
    await persistMachines(next, `add-${preset.id}`, `»${created.name}« er tilføjet.`);
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMachine.name.trim()) return;
    const created: MachineProfile = {
      id: `custom-${Date.now().toString(36)}`,
      name: newMachine.name.trim(),
      kind: newMachine.kind,
      widthMm: Math.max(50, newMachine.widthMm),
      heightMm: newMachine.kind === 'laser' ? Math.max(50, newMachine.heightMm) : 5000,
      maxS: newMachine.kind === 'laser' ? Math.max(1, newMachine.maxS) : undefined,
      maxSpeedMmMin: newMachine.kind === 'laser' ? Math.max(100, newMachine.maxSpeedMmMin) : undefined,
      useM4: newMachine.kind === 'laser' ? newMachine.useM4 : undefined,
      protocol: newMachine.kind === 'laser' ? 'GRBL 1.1+' : 'HPGL / DMPL',
      port: newMachine.port.trim() || undefined,
    };
    const next = [...machines, created];
    const ok = await persistMachines(next, 'create-machine', `»${created.name}« er oprettet og valgt.`);
    if (ok) {
      selectMachine(created);
      setNewMachine((prev) => ({ ...prev, name: '', port: '' }));
    }
  };

  const handleWriteGrbl = async (key: string) => {
    const val = grblEdits[key]?.trim();
    if (!val) return;
    setBusy(`grbl-${key}`);
    try {
      await api.consoleLaser(`$${key}=${val}`);
      await readLaser();
      notify(`Gemte $${key}=${val} i laseren.`);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveEquipment = async () => {
    setBusy('save-equipment');
    try {
      const toPayload = (r: RelayForm) => ({
        via: r.via,
        url: r.url.trim(),
        channel: r.via === 'shelly' ? Math.max(0, Math.min(15, Math.round(r.channel))) : null,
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
      setSetupKey('');
      setCameraUrl('');
      setRemoveCamera(false);
      setExhaust((r) => ({ ...r, via: '' }));
      setAir((r) => ({ ...r, via: '' }));
      const nextTools = await api.getTools().catch(() => null);
      if (nextTools) machine.set({ tools: nextTools });
      notify('Kamera og udstyr er gemt på Pi’en.');
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleUploadFont = (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBusy('font');
    api
      .uploadFont(file)
      .then(async () => {
        await loadLibrary();
        notify(`Skrifttypen »${file.name}« er tilføjet på Pi’en.`);
      })
      .catch(notifyError)
      .finally(() => setBusy(null));
  };

  const handleSaveNotify = async () => {
    setBusy('notify-save');
    try {
      await api.saveNotifyConfig(notifyCfg);
      notify('Besked-opsætningen er gemt på Pi’en.');
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleTestNotify = async () => {
    setBusy('notify-test');
    try {
      await api.saveNotifyConfig(notifyCfg);
      await api.testNotify();
      notify('Prøvebesked er sendt.');
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveAi = async () => {
    if (!aiCfg) return;
    setBusy('ai-save');
    setAiTestResult(null);
    try {
      const updated = await api.saveAiConfig({
        enabled: aiCfg.enabled,
        provider: aiCfg.provider,
        ollama_url: aiCfg.ollama_url.trim(),
        ollama_model: aiCfg.ollama_model.trim(),
        ollama_vision_model: aiCfg.ollama_vision_model.trim(),
        gemini_model: aiCfg.gemini_model.trim(),
        gemini_key: aiKeys.gemini.trim() || undefined,
        openai_model: aiCfg.openai_model.trim(),
        openai_key: aiKeys.openai.trim() || undefined,
        custom_url: aiCfg.custom_url.trim(),
        custom_model: aiCfg.custom_model.trim(),
        custom_key: aiKeys.custom.trim() || undefined,
      });
      setAiCfg(updated);
      setAiKeys({ gemini: '', openai: '', custom: '' });
      notify('AI-indstillingerne er gemt på Pi’en.');
      api.getAiModels().then(setAiModels).catch(() => {});
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleClearAiKey = async (provider: 'gemini' | 'openai' | 'custom', label: string) => {
    const ok = await confirmDialog({
      title: `Slet gemt ${label}-nøgle?`,
      body: 'Nøglen slettes fra Pi’en. Du skal indtaste en ny, hvis du vil bruge udbyderen igen.',
      confirm: 'Slet nøgle',
      danger: true,
    });
    if (!ok) return;
    setBusy(`clear-${provider}`);
    try {
      const payload =
        provider === 'gemini'
          ? { clear_gemini_key: true }
          : provider === 'openai'
            ? { clear_openai_key: true }
            : { clear_custom_key: true };
      const updated = await api.saveAiConfig(payload);
      setAiCfg(updated);
      notify(`${label}-nøglen er slettet.`);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleTestAi = async () => {
    setBusy('ai-test');
    setAiTestResult(null);
    const start = performance.now();
    try {
      const resp = await api.aiChat({
        prompt: 'Svar med én kort sætning på dansk: Forbindelsen til Kerfbound virker.',
      });
      const ms = Math.round(performance.now() - start);
      setAiTestResult({
        tone: 'ok',
        text: `${resp.provider} · ${resp.model} svarede på ${formatNumber(ms, 0)} ms: ${resp.reply}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kunne ikke kontakte AI-serveren.';
      setAiTestResult({ tone: 'error', text: msg });
    } finally {
      setBusy(null);
    }
  };

  const handleEnableOrChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (accessState?.enabled && !currentPin.trim()) {
      setPinError('Skriv den nuværende adgangskode først.');
      return;
    }
    const trimmed = newPin.trim();
    if (trimmed.length < 4 || trimmed.length > 32) {
      setPinError('Koden skal være på mindst 4 og højst 32 tegn.');
      return;
    }
    if (trimmed !== repeatPin.trim()) {
      setPinError('De to nye koder er ikke ens.');
      return;
    }
    setBusy('pin-save');
    try {
      const res = await api.setupAccess({
        enabled: true,
        pin: trimmed,
        current_pin: accessState?.enabled ? currentPin.trim() : undefined,
      });
      setAccessState(res);
      setCurrentPin('');
      setNewPin('');
      setRepeatPin('');
      notify(accessState?.enabled ? 'Adgangskoden er ændret.' : 'Adgangskoden er slået til.');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Kunne ikke gemme adgangskoden.');
    } finally {
      setBusy(null);
    }
  };

  const handleDisablePin = async () => {
    setPinError(null);
    if (!currentPin.trim()) {
      setPinError('Skriv den nuværende adgangskode for at slå den fra.');
      return;
    }
    const ok = await confirmDialog({
      title: 'Slå adgangskoden fra?',
      body: 'Alle på det lokale netværk kan herefter styre maskinerne uden kode.',
      confirm: 'Slå fra',
      danger: true,
    });
    if (!ok) return;
    setBusy('pin-off');
    try {
      const res = await api.setupAccess({ enabled: false, current_pin: currentPin.trim() });
      setAccessState(res);
      setCurrentPin('');
      setNewPin('');
      setRepeatPin('');
      notify('Adgangskoden er slået fra.', 'info');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Kunne ikke slå adgangskoden fra.');
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadBackup = async () => {
    setBusy('backup-dl');
    try {
      const text = await api.downloadBackup(includeSecrets);
      const dateStr = new Date().toISOString().slice(0, 10);
      download(`kerfbound-sikkerhedskopi-${dateStr}.json`, text, 'application/json');
      notify('Sikkerhedskopien er hentet.');
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreBackup = (files: File[]) => {
    const file = files[0];
    if (!file) return;
    void (async () => {
      try {
        const text = await file.text();
        const ok = await confirmDialog({
          title: `Gendan fra »${file.name}«?`,
          body: 'Pi’ens gemte projekter, materialer, maskiner, parkerede vinylopgaver, historik og opsætning erstattes af indholdet i filen.',
          confirm: 'Gendan sikkerhedskopi',
          danger: true,
        });
        if (!ok) return;
        setBusy('backup-restore');
        setRestoreSummary(null);
        const res = await api.restoreBackup(text);
        await loadLibrary();
        const parts = [
          `${res.projects} projekter`,
          `${res.materials} materialer`,
          `${res.machines} maskiner`,
          `${res.archive} parkerede opgaver`,
          `${res.history} historikposter`,
          `${res.fonts} skrifttyper`,
          `${res.settings} opsætningsdele`,
        ];
        const summary = `Gendannet: ${parts.join(', ')}.`;
        setRestoreSummary(summary);
        notify('Sikkerhedskopien er gendannet.');
      } catch (err) {
        notifyError(err);
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleCheckUpdate = async () => {
    setBusy('update-check');
    setUpdateStarted(false);
    try {
      const res = (await api.checkUpdate()) as UpdateCheckResponse;
      setUpdateInfo(res);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleStartUpdate = async () => {
    const ok = await confirmDialog({
      title: `Opdatér Kerfbound til ${updateInfo?.latest ?? 'nyeste version'}?`,
      body: 'Programmet genstarter i et halvt minuts tid. Hvis den nye version ikke starter rigtigt, sættes den gamle automatisk tilbage.',
      confirm: 'Opdatér Kerfbound nu',
    });
    if (!ok) return;
    setBusy('update-install');
    try {
      await api.startUpdate();
      setUpdateStarted(true);
      notify('Opdateringen er sat i gang. Genindlæs siden om cirka 20 sekunder.', 'info');
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const historyStats = useMemo(() => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayMs = startOfDay.getTime();
    let todayCount = 0;
    let totalSeconds = 0;
    for (const h of history) {
      if (h.timestamp >= todayMs) todayCount += 1;
      if (Number.isFinite(h.durationSec)) totalSeconds += h.durationSec;
    }
    return { todayCount, totalCount: history.length, totalSeconds };
  }, [history]);

  const filteredHistory = useMemo(
    () => (historyFilter === 'all' ? history : history.filter((h) => h.machine === historyFilter)),
    [history, historyFilter]
  );

  const portOptions = useMemo(
    () => [
      { value: '', label: 'Find automatisk' },
      ...ports.map((p) => ({ value: p.path, label: p.target ? `${p.path} (${p.target})` : p.path })),
    ],
    [ports]
  );

  const renderRelayFields = (
    title: string,
    configured: boolean | undefined,
    state: RelayForm,
    setState: React.Dispatch<React.SetStateAction<RelayForm>>
  ) => (
    <Section
      title={title}
      actions={
        <span className="row">
          <span className={configured ? 'dot dot-ok' : 'dot'} />
          <small>{configured ? 'Opsat' : 'Ikke opsat'}</small>
        </span>
      }
    >
      <div className="grid-2">
        <Field label="Styretype">
          {({ id }) => (
            <Select
              id={id}
              value={state.via}
              onChange={(via) => setState((prev) => ({ ...prev, via }))}
              options={[
                { value: '', label: 'Behold som nu' },
                { value: 'shelly', label: 'Shelly (lokal IP)' },
                { value: 'home_assistant', label: 'Home Assistant (switch)' },
                { value: 'remove', label: 'Fjern styring' },
              ]}
            />
          )}
        </Field>
        {state.via === 'shelly' && (
          <>
            <Field label="Shelly IP-adresse">
              {({ id }) => (
                <TextInput
                  id={id}
                  placeholder="10.0.0.xx"
                  value={state.url}
                  onChange={(url) => setState((prev) => ({ ...prev, url }))}
                />
              )}
            </Field>
            <NumberField
              label="Kanal"
              min={0}
              max={15}
              step={1}
              digits={0}
              value={state.channel}
              onChange={(channel) => setState((prev) => ({ ...prev, channel }))}
            />
          </>
        )}
        {state.via === 'home_assistant' && (
          <>
            <Field label="Home Assistant-adresse">
              {({ id }) => (
                <TextInput
                  id={id}
                  placeholder="http://10.0.0.xx:8123"
                  value={state.url}
                  onChange={(url) => setState((prev) => ({ ...prev, url }))}
                />
              )}
            </Field>
            <Field label="Switch-navn">
              {({ id }) => (
                <TextInput
                  id={id}
                  placeholder="switch.udsugning"
                  value={state.entity}
                  onChange={(entity) => setState((prev) => ({ ...prev, entity }))}
                />
              )}
            </Field>
          </>
        )}
      </div>
    </Section>
  );

  const needsRelayKey = exhaust.via !== '' || air.via !== '';
  const needsHaToken = exhaust.via === 'home_assistant' || air.via === 'home_assistant';

  return (
    <Modal
      title="Indstillinger"
      size="lg"
      steady
      onClose={onClose}
      toolbar={<Tabs value={tab} tabs={SETTINGS_TABS} onChange={setTab} label="Indstillingsfaner" />}
      footer={<Button onClick={onClose}>Luk</Button>}
    >
      {tab === 'machines' && (
        <div className="stack">
          <Section title={`Dine maskiner (${machines.length})`}>
            <ul className="list">
              {machines.map((m) => {
                const isActive = activeMachine[m.kind] === m.id;
                const specs =
                  m.kind === 'laser'
                    ? `Laser · ${formatNumber(m.widthMm, 0)} × ${formatNumber(m.heightMm, 0)} mm · S ${formatNumber(m.maxS ?? 1000, 0)} · ${m.useM4 === false ? 'M3' : 'M4'}${m.port ? ` · ${m.port}` : ''}`
                    : `Vinylskærer · ${formatNumber(m.widthMm, 0)} mm bredde · ${m.protocol}${m.port ? ` · ${m.port}` : ''}`;
                return (
                  <li key={m.id} className={`list-row${isActive ? ' is-selected' : ''}`}>
                    <span className={isActive ? 'dot dot-ok' : 'dot'} />
                    <div className="list-main">
                      <strong>{m.name}</strong>
                      <small className="num-text">{specs}</small>
                    </div>
                    {isActive ? (
                      <span className="badge">Aktiv</span>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => {
                          selectMachine(m);
                          notify(`»${m.name}« er valgt som aktiv ${m.kind === 'laser' ? 'laser' : 'vinylskærer'}.`);
                        }}
                      >
                        Brug
                      </Button>
                    )}
                    <Button size="sm" variant="quiet" onClick={() => setEditing({ ...m })}>
                      Redigér
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      busy={busy === `del-${m.id}`}
                      disabled={machines.filter((x) => x.kind === m.kind).length <= 1}
                      onClick={() => void handleRemoveMachine(m)}
                    >
                      Fjern
                    </Button>
                  </li>
                );
              })}
            </ul>
          </Section>

          {editing && (
            <Section
              title={`Redigér »${editing.name}«`}
              actions={
                <Button size="sm" variant="quiet" onClick={() => setEditing(null)}>
                  Annuller
                </Button>
              }
            >
              <div className="grid-2">
                <Field label="Navn" className="span-all">
                  {({ id }) => (
                    <TextInput id={id} value={editing.name} onChange={(name) => setEditing({ ...editing, name })} />
                  )}
                </Field>
                <NumberField
                  label={editing.kind === 'laser' ? 'Bordbredde' : 'Skærebredde'}
                  unit="mm"
                  min={50}
                  max={5000}
                  digits={0}
                  value={editing.widthMm}
                  onChange={(widthMm) => setEditing({ ...editing, widthMm })}
                />
                {editing.kind === 'laser' && (
                  <>
                    <NumberField
                      label="Borddybde"
                      unit="mm"
                      min={50}
                      max={5000}
                      digits={0}
                      value={editing.heightMm}
                      onChange={(heightMm) => setEditing({ ...editing, heightMm })}
                    />
                    <NumberField
                      label="Højeste styrke (maxS)"
                      min={1}
                      max={10000}
                      digits={0}
                      value={editing.maxS ?? 1000}
                      onChange={(maxS) => setEditing({ ...editing, maxS })}
                    />
                    <NumberField
                      label="Højeste fart"
                      unit="mm/min"
                      min={100}
                      max={60000}
                      step={500}
                      digits={0}
                      value={editing.maxSpeedMmMin ?? 10000}
                      onChange={(maxSpeedMmMin) => setEditing({ ...editing, maxSpeedMmMin })}
                    />
                  </>
                )}
                <Field label="USB-port">
                  {({ id }) =>
                    ports.length > 0 ? (
                      <Select
                        id={id}
                        value={editing.port ?? ''}
                        options={
                          editing.port && !ports.some((p) => p.path === editing.port)
                            ? [{ value: editing.port, label: editing.port }, ...portOptions]
                            : portOptions
                        }
                        onChange={(port) => setEditing({ ...editing, port })}
                      />
                    ) : (
                      <TextInput
                        id={id}
                        placeholder="Fx /dev/ttyUSB0"
                        value={editing.port ?? ''}
                        onChange={(port) => setEditing({ ...editing, port })}
                      />
                    )
                  }
                </Field>
                {editing.kind === 'laser' && (
                  <div className="span-all">
                    <Switch
                      label="Brug dynamisk laserstyrke (M4)"
                      hint="Anbefales til GRBL 1.1+ så hjørner ikke brændes for dybt."
                      checked={editing.useM4 ?? true}
                      onChange={(useM4) => setEditing({ ...editing, useM4 })}
                    />
                  </div>
                )}
              </div>
              <div className="row row-end">
                <Button onClick={() => setEditing(null)}>Annuller</Button>
                <Button
                  variant="primary"
                  busy={busy === 'save-machine'}
                  disabled={!editing.name.trim()}
                  onClick={() => void handleSaveEdit()}
                >
                  Gem maskine
                </Button>
              </div>
            </Section>
          )}

          <Section
            title={`Tilføj fra katalog (${KNOWN_CATALOG.length} kendte maskiner)`}
            foldKey="settings-catalog"
            defaultOpen={false}
          >
            <ul className="list">
              {KNOWN_CATALOG.map((preset) => (
                <li key={preset.id} className="list-row">
                  <div className="list-main">
                    <strong>{preset.name}</strong>
                    <small className="num-text">
                      {preset.kind === 'laser'
                        ? `Laser · ${formatNumber(preset.widthMm, 0)} × ${formatNumber(preset.heightMm, 0)} mm · ${preset.protocol}`
                        : `Vinylskærer · ${formatNumber(preset.widthMm, 0)} mm · ${preset.protocol}`}
                    </small>
                  </div>
                  <Button size="sm" busy={busy === `add-${preset.id}`} onClick={() => void handleAddFromCatalog(preset)}>
                    Tilføj
                  </Button>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Opret din egen maskine" foldKey="settings-custom-machine" defaultOpen={false}>
            <form className="stack" onSubmit={(e) => void handleCreateCustom(e)}>
              <Segmented
                label="Maskintype"
                value={newMachine.kind}
                onChange={(kind) => setNewMachine((prev) => ({ ...prev, kind }))}
                options={[
                  { value: 'laser', label: 'Laser (GRBL)' },
                  { value: 'vinyl', label: 'Vinylskærer (HPGL)' },
                ]}
              />
              <div className="grid-2">
                <Field label="Navn" className="span-all">
                  {({ id }) => (
                    <TextInput
                      id={id}
                      placeholder="Fx Værkstedslaser 600×400"
                      value={newMachine.name}
                      onChange={(name) => setNewMachine((prev) => ({ ...prev, name }))}
                    />
                  )}
                </Field>
                <NumberField
                  label={newMachine.kind === 'laser' ? 'Bordbredde' : 'Skærebredde'}
                  unit="mm"
                  min={50}
                  max={5000}
                  digits={0}
                  value={newMachine.widthMm}
                  onChange={(widthMm) => setNewMachine((prev) => ({ ...prev, widthMm }))}
                />
                {newMachine.kind === 'laser' && (
                  <>
                    <NumberField
                      label="Borddybde"
                      unit="mm"
                      min={50}
                      max={5000}
                      digits={0}
                      value={newMachine.heightMm}
                      onChange={(heightMm) => setNewMachine((prev) => ({ ...prev, heightMm }))}
                    />
                    <NumberField
                      label="Højeste styrke (maxS)"
                      min={1}
                      max={10000}
                      digits={0}
                      value={newMachine.maxS}
                      onChange={(maxS) => setNewMachine((prev) => ({ ...prev, maxS }))}
                    />
                    <NumberField
                      label="Højeste fart"
                      unit="mm/min"
                      min={100}
                      max={60000}
                      step={500}
                      digits={0}
                      value={newMachine.maxSpeedMmMin}
                      onChange={(maxSpeedMmMin) => setNewMachine((prev) => ({ ...prev, maxSpeedMmMin }))}
                    />
                  </>
                )}
                <Field label="USB-port (valgfri)">
                  {({ id }) =>
                    ports.length > 0 ? (
                      <Select
                        id={id}
                        value={newMachine.port}
                        options={portOptions}
                        onChange={(port) => setNewMachine((prev) => ({ ...prev, port }))}
                      />
                    ) : (
                      <TextInput
                        id={id}
                        placeholder="Find automatisk"
                        value={newMachine.port}
                        onChange={(port) => setNewMachine((prev) => ({ ...prev, port }))}
                      />
                    )
                  }
                </Field>
              </div>
              {newMachine.kind === 'laser' && (
                <Switch
                  label="Brug dynamisk laserstyrke (M4)"
                  checked={newMachine.useM4}
                  onChange={(useM4) => setNewMachine((prev) => ({ ...prev, useM4 }))}
                />
              )}
              <div className="row row-end">
                <Button
                  type="submit"
                  variant={editing ? 'default' : 'primary'}
                  busy={busy === 'create-machine'}
                  disabled={!newMachine.name.trim()}
                >
                  Opret og brug maskine
                </Button>
              </div>
            </form>
          </Section>

          <Section
            title="Tilsluttede USB-porte"
            foldKey="settings-usb"
            defaultOpen={false}
            actions={
              <Button size="sm" variant="quiet" onClick={loadPorts}>
                Opdatér
              </Button>
            }
          >
            {ports.length === 0 ? (
              <p className="muted">Ingen serielle USB-enheder fundet på Pi’en lige nu.</p>
            ) : (
              <ul className="list">
                {ports.map((p) => (
                  <li key={p.path} className="list-row">
                    <div className="list-main">
                      <strong className="mono">{p.path}</strong>
                      {p.target && <small className="mono">{p.target}</small>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            title="Laserens firmware-tal (GRBL)"
            foldKey="settings-grbl"
            defaultOpen={false}
            actions={
              <Button size="sm" variant="quiet" busy={busy === 'read-grbl'} disabled={!laser?.connected} onClick={() => void readLaser()}>
                Læs fra laser
              </Button>
            }
          >
            {!laser?.connected ? (
              <p className="muted">Tilslut laseren for at læse og rette dens interne tal.</p>
            ) : (
              <>
                <p className="muted">Firmware: {laser.profile?.firmware || 'Ikke læst endnu'}</p>
                <ul className="list">
                  {Object.entries(GRBL_LABELS).map(([k, label]) => (
                    <li key={k} className="list-row">
                      <div className="list-main">
                        <strong>
                          <span className="mono">${k}</span> {label}
                        </strong>
                      </div>
                      <TextInput
                        aria-label={label}
                        className="mono"
                        value={grblEdits[k] ?? ''}
                        onChange={(v) => setGrblEdits((prev) => ({ ...prev, [k]: v }))}
                      />
                      <Button
                        size="sm"
                        busy={busy === `grbl-${k}`}
                        disabled={!laser.connected || !grblEdits[k]?.trim()}
                        onClick={() => void handleWriteGrbl(k)}
                      >
                        Gem
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>
        </div>
      )}

      {tab === 'equipment' && (
        <div className="stack">
          <Section title="Udseende og lyd">
            <div className="stack">
              <Segmented<ThemeChoice>
                label="Tema"
                value={theme}
                onChange={setTheme}
                options={[
                  { value: 'auto', label: 'Automatisk' },
                  { value: 'dark', label: 'Mørkt' },
                  { value: 'light', label: 'Lyst' },
                ]}
              />
              <div className="row spread">
                <div className="grow">
                  <Switch
                    label="Spil lyd når et job er færdigt"
                    hint="Gemmes kun i denne browser."
                    checked={soundDone}
                    onChange={(checked) => {
                      setSoundDone(checked);
                      try {
                        localStorage.setItem(SOUND_KEY, checked ? '1' : '0');
                      } catch {
                        // privat vindue
                      }
                    }}
                  />
                </div>
                <Button size="sm" onClick={playPreviewSound}>
                  Afprøv lyd
                </Button>
              </div>
            </div>
          </Section>

          <Section
            title="Kamera"
            actions={
              <span className="row">
                <span className={tools?.camera?.configured ? 'dot dot-ok' : 'dot'} />
                <small>{tools?.camera?.configured ? 'Opsat' : 'Ikke opsat'}</small>
              </span>
            }
          >
            <Field
              label="Kameraadresse (RTSP eller RTSPS)"
              hint="Efterlad tom for at beholde den nuværende adresse på Pi’en."
            >
              {({ id, describedBy }) => (
                <TextInput
                  id={id}
                  aria-describedby={describedBy}
                  placeholder="rtsp://10.0.0.xx:554/stream"
                  disabled={removeCamera}
                  value={cameraUrl}
                  onChange={setCameraUrl}
                />
              )}
            </Field>
            <Switch
              label="Fjern nuværende kameraadresse"
              checked={removeCamera}
              onChange={setRemoveCamera}
            />
          </Section>

          {renderRelayFields('Udsugning', tools?.exhaust?.configured, exhaust, setExhaust)}
          {renderRelayFields('Luft (Air Assist)', tools?.air?.configured, air, setAir)}

          {needsRelayKey && (
            <Section title="Nøgler til relæstyring">
              <div className="grid-2">
                <Field
                  label="Opsætningsnøgle"
                  hint="Nøglen fra Pi’ens miljøvariabel KERFBOUND_SETUP_KEY."
                >
                  {({ id, describedBy }) => (
                    <TextInput
                      id={id}
                      aria-describedby={describedBy}
                      type="password"
                      value={setupKey}
                      onChange={setSetupKey}
                    />
                  )}
                </Field>
                {needsHaToken && (
                  <Field
                    label="Home Assistant-adgangsnøgle"
                    hint="Valgfri, hvis nøglen allerede er gemt til samme switch."
                  >
                    {({ id, describedBy }) => (
                      <TextInput
                        id={id}
                        aria-describedby={describedBy}
                        type="password"
                        value={haToken}
                        onChange={setHaToken}
                      />
                    )}
                  </Field>
                )}
              </div>
            </Section>
          )}

          <Section title="Gem kamera og relæer">
            <div className="row row-end">
              <Button variant="primary" busy={busy === 'save-equipment'} onClick={() => void handleSaveEquipment()}>
                Gem udstyr og kamera
              </Button>
            </div>
          </Section>

          <Section
            title={`USB-porte (${ports.length})`}
            actions={
              <Button size="sm" variant="quiet" onClick={loadPorts}>
                Opdatér
              </Button>
            }
          >
            {ports.length === 0 ? (
              <p className="muted">Ingen serielle USB-enheder fundet på Pi’en.</p>
            ) : (
              <ul className="list">
                {ports.map((p) => (
                  <li key={p.path} className="list-row">
                    <div className="list-main">
                      <strong className="mono">{p.path}</strong>
                      {p.target && <small className="mono">{p.target}</small>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            title={`Egne skrifttyper på Pi’en (${fonts.length})`}
            actions={
              <Button
                size="sm"
                busy={busy === 'font'}
                onClick={() => chooseFiles('.ttf,.otf,.ttc', handleUploadFont, false)}
              >
                Tilføj skrifttype
              </Button>
            }
          >
            {fonts.length === 0 ? (
              <p className="muted">Der er endnu ikke lagt egne skrifttyper på Pi’en. Tilføj en .ttf-, .otf- eller .ttc-fil.</p>
            ) : (
              <p className="muted">{fonts.join(', ')}</p>
            )}
          </Section>

          <Section title="Besked når et job er færdigt">
            <Switch
              label="Send webhook-besked ved afslutning"
              hint="Pi’en sender beskeden, også hvis browseren er lukket."
              checked={notifyCfg.enabled}
              onChange={(enabled) => setNotifyCfg((prev) => ({ ...prev, enabled }))}
            />
            <Field label="Webhook-adresse">
              {({ id }) => (
                <TextInput
                  id={id}
                  type="url"
                  placeholder="http://10.0.0.xx:8123/api/webhook/kerfbound_done"
                  value={notifyCfg.webhook_url}
                  onChange={(webhook_url) => setNotifyCfg((prev) => ({ ...prev, webhook_url }))}
                />
              )}
            </Field>
            <div className="row row-wrap row-end">
              <Button
                busy={busy === 'notify-test'}
                disabled={!notifyCfg.webhook_url.trim()}
                onClick={() => void handleTestNotify()}
              >
                Send prøvebesked
              </Button>
              <Button busy={busy === 'notify-save'} onClick={() => void handleSaveNotify()}>
                Gem besked-opsætning
              </Button>
            </div>
          </Section>
        </div>
      )}

      {tab === 'ai' && (
        <div className="stack">
          {!aiCfg ? (
            <Empty
              title="Henter AI-opsætning …"
              action={<Button onClick={() => void loadAi()}>Prøv igen</Button>}
            />
          ) : (
            <>
              <Section
                title="AI-hjælper"
                actions={
                  <Button size="sm" variant="quiet" onClick={() => void loadAi()}>
                    Hent modeller
                  </Button>
                }
              >
                <Switch
                  label="Aktivér AI-hjælperen i sidepanelet"
                  checked={aiCfg.enabled}
                  onChange={(enabled) => setAiCfg({ ...aiCfg, enabled })}
                />
                <Field label="Udbyder">
                  {({ id }) => (
                    <Select<AiProvider>
                      id={id}
                      value={aiCfg.provider}
                      options={PROVIDER_OPTIONS}
                      onChange={(provider) => setAiCfg({ ...aiCfg, provider })}
                    />
                  )}
                </Field>
              </Section>

              <Section
                title="Ollama på lokal server"
                actions={
                  <span className="row">
                    <span className={aiModels?.ollama_reachable ? 'dot dot-ok' : 'dot'} />
                    <small>{aiModels?.ollama_reachable ? 'Forbundet' : 'Ikke nået'}</small>
                  </span>
                }
              >
                <Field label="Serveradresse">
                  {({ id }) => (
                    <TextInput
                      id={id}
                      placeholder="http://localhost:11434"
                      value={aiCfg.ollama_url}
                      onChange={(ollama_url) => setAiCfg({ ...aiCfg, ollama_url })}
                    />
                  )}
                </Field>
                <div className="grid-2">
                  <ModelField
                    label="Tekstmodel"
                    value={aiCfg.ollama_model}
                    options={aiModels?.ollama_models ?? []}
                    placeholder="Fx qwen2.5:7b"
                    onChange={(ollama_model) => setAiCfg({ ...aiCfg, ollama_model })}
                  />
                  <ModelField
                    label="Billedmodel (vision)"
                    value={aiCfg.ollama_vision_model}
                    options={aiModels?.ollama_models ?? []}
                    placeholder="Fx llava:7b"
                    onChange={(ollama_vision_model) => setAiCfg({ ...aiCfg, ollama_vision_model })}
                  />
                </div>
              </Section>

              <Section
                title="Google Gemini"
                foldKey="settings-ai-gemini"
                defaultOpen={aiCfg.provider === 'gemini'}
                actions={<small>{aiCfg.has_gemini_key ? 'Nøgle gemt' : 'Ingen nøgle'}</small>}
              >
                <div className="grid-2">
                  <Field label="API-nøgle">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="password"
                        placeholder={aiCfg.has_gemini_key ? '•••••••• (gemt)' : 'Indsæt nøgle'}
                        value={aiKeys.gemini}
                        onChange={(gemini) => setAiKeys((prev) => ({ ...prev, gemini }))}
                      />
                    )}
                  </Field>
                  <ModelField
                    label="Model"
                    value={aiCfg.gemini_model}
                    options={aiModels?.gemini_models?.length ? aiModels.gemini_models : DEFAULT_GEMINI_MODELS}
                    placeholder="gemini-2.5-flash"
                    onChange={(gemini_model) => setAiCfg({ ...aiCfg, gemini_model })}
                  />
                </div>
                {aiCfg.has_gemini_key && (
                  <div className="row">
                    <Button
                      size="sm"
                      variant="danger"
                      busy={busy === 'clear-gemini'}
                      onClick={() => void handleClearAiKey('gemini', 'Gemini')}
                    >
                      Slet gemt nøgle
                    </Button>
                  </div>
                )}
              </Section>

              <Section
                title="OpenAI (ChatGPT)"
                foldKey="settings-ai-openai"
                defaultOpen={aiCfg.provider === 'openai'}
                actions={<small>{aiCfg.has_openai_key ? 'Nøgle gemt' : 'Ingen nøgle'}</small>}
              >
                <div className="grid-2">
                  <Field label="API-nøgle">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="password"
                        placeholder={aiCfg.has_openai_key ? '•••••••• (gemt)' : 'Indsæt nøgle'}
                        value={aiKeys.openai}
                        onChange={(openai) => setAiKeys((prev) => ({ ...prev, openai }))}
                      />
                    )}
                  </Field>
                  <ModelField
                    label="Model"
                    value={aiCfg.openai_model}
                    options={aiModels?.openai_models?.length ? aiModels.openai_models : DEFAULT_OPENAI_MODELS}
                    placeholder="gpt-4o-mini"
                    onChange={(openai_model) => setAiCfg({ ...aiCfg, openai_model })}
                  />
                </div>
                {aiCfg.has_openai_key && (
                  <div className="row">
                    <Button
                      size="sm"
                      variant="danger"
                      busy={busy === 'clear-openai'}
                      onClick={() => void handleClearAiKey('openai', 'OpenAI')}
                    >
                      Slet gemt nøgle
                    </Button>
                  </div>
                )}
              </Section>

              <Section
                title="Anden kompatibel server"
                foldKey="settings-ai-custom"
                defaultOpen={aiCfg.provider === 'custom'}
                actions={<small>{aiCfg.has_custom_key ? 'Nøgle gemt' : 'Valgfri nøgle'}</small>}
              >
                <div className="grid-2">
                  <Field label="Serveradresse">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        placeholder="https://api.groq.com/openai/v1"
                        value={aiCfg.custom_url}
                        onChange={(custom_url) => setAiCfg({ ...aiCfg, custom_url })}
                      />
                    )}
                  </Field>
                  <Field label="Modelnavn">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        placeholder="Fx llama-3.3-70b-versatile"
                        value={aiCfg.custom_model}
                        onChange={(custom_model) => setAiCfg({ ...aiCfg, custom_model })}
                      />
                    )}
                  </Field>
                  <Field label="API-nøgle (valgfri)" className="span-all">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="password"
                        placeholder={aiCfg.has_custom_key ? '•••••••• (gemt)' : 'Valgfri nøgle'}
                        value={aiKeys.custom}
                        onChange={(custom) => setAiKeys((prev) => ({ ...prev, custom }))}
                      />
                    )}
                  </Field>
                </div>
                {aiCfg.has_custom_key && (
                  <div className="row">
                    <Button
                      size="sm"
                      variant="danger"
                      busy={busy === 'clear-custom'}
                      onClick={() => void handleClearAiKey('custom', 'server')}
                    >
                      Slet gemt nøgle
                    </Button>
                  </div>
                )}
              </Section>

              <Section title="Gem og afprøv">
                <p className="muted">
                  API-nøgler gemmes kun lokalt på Pi’en og vises aldrig i browseren bagefter.
                </p>
                {aiTestResult && (
                  <Notice tone={aiTestResult.tone}>{aiTestResult.text}</Notice>
                )}
                <div className="row row-wrap row-end">
                  <Button busy={busy === 'ai-test'} onClick={() => void handleTestAi()}>
                    Afprøv forbindelse
                  </Button>
                  <Button variant="primary" busy={busy === 'ai-save'} onClick={() => void handleSaveAi()}>
                    Gem AI-indstillinger
                  </Button>
                </div>
              </Section>
            </>
          )}
        </div>
      )}

      {tab === 'access' && (
        <div className="stack">
          <Section title="Adgangskode på Pi’en">
            <Notice tone="info">
              Stop virker altid uden adgangskode af hensyn til sikkerheden.
            </Notice>
            <div className="row">
              <span className={accessState?.enabled ? 'dot dot-ok' : 'dot'} />
              <strong>
                {accessState === null
                  ? 'Henter status …'
                  : accessState.enabled
                    ? 'Adgangskode er slået til'
                    : 'Adgangskode er slået fra'}
              </strong>
            </div>

            {accessState && (
              <form className="stack" onSubmit={(e) => void handleEnableOrChangePin(e)}>
                {accessState.enabled && (
                  <Field label="Nuværende adgangskode">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="password"
                        inputMode="numeric"
                        autoComplete="current-password"
                        value={currentPin}
                        onChange={(v) => {
                          setCurrentPin(v);
                          setPinError(null);
                        }}
                      />
                    )}
                  </Field>
                )}
                <div className="grid-2">
                  <Field label={accessState.enabled ? 'Ny adgangskode' : 'Vælg adgangskode'} hint="4–32 tegn.">
                    {({ id, describedBy }) => (
                      <TextInput
                        id={id}
                        aria-describedby={describedBy}
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        value={newPin}
                        onChange={(v) => {
                          setNewPin(v);
                          setPinError(null);
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Gentag adgangskode">
                    {({ id }) => (
                      <TextInput
                        id={id}
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        value={repeatPin}
                        onChange={(v) => {
                          setRepeatPin(v);
                          setPinError(null);
                        }}
                      />
                    )}
                  </Field>
                </div>
                {pinError && <Notice tone="error">{pinError}</Notice>}
                <div className="row row-wrap row-end">
                  {accessState.enabled && (
                    <Button
                      variant="danger"
                      busy={busy === 'pin-off'}
                      onClick={() => void handleDisablePin()}
                    >
                      Slå adgangskode fra
                    </Button>
                  )}
                  <Button type="submit" variant="primary" busy={busy === 'pin-save'}>
                    {accessState.enabled ? 'Skift adgangskode' : 'Slå adgangskode til'}
                  </Button>
                </div>
              </form>
            )}
          </Section>
        </div>
      )}

      {tab === 'history' && (
        <div className="stack">
          <Section
            title="Overblik"
            actions={
              <Button size="sm" variant="quiet" onClick={() => void loadHistory()}>
                Opdatér
              </Button>
            }
          >
            <div className="grid-3">
              <div>
                <small>Opgaver i dag</small>
                <div className="num-text"><strong>{formatNumber(historyStats.todayCount, 0)}</strong></div>
              </div>
              <div>
                <small>Opgaver i alt</small>
                <div className="num-text"><strong>{formatNumber(historyStats.totalCount, 0)}</strong></div>
              </div>
              <div>
                <small>Samlet skæretid</small>
                <div className="num-text"><strong>{formatDuration(historyStats.totalSeconds)}</strong></div>
              </div>
            </div>
            <Segmented
              label="Vis opgaver"
              value={historyFilter}
              onChange={setHistoryFilter}
              options={[
                { value: 'all', label: 'Alle' },
                { value: 'laser', label: 'Laser' },
                { value: 'vinyl', label: 'Vinyl' },
              ]}
            />
          </Section>

          <Section title={`Seneste opgaver (${filteredHistory.length})`}>
            {filteredHistory.length === 0 ? (
              <Empty title="Ingen opgaver endnu">
                Når et laser- eller vinyljob er afsluttet, vises det automatisk her.
              </Empty>
            ) : (
              <ul className="list">
                {filteredHistory.slice(0, 100).map((h) => (
                  <li key={h.id} className="list-row">
                    <span className={HISTORY_STATUS_DOT[h.status] ?? 'dot'} />
                    <div className="list-main">
                      <strong>{h.name || 'Uden navn'}</strong>
                      <small>
                        {formatDate(h.timestamp)} · {h.machine === 'laser' ? 'Laser' : 'Vinyl'}
                      </small>
                    </div>
                    <span className="muted">{HISTORY_STATUS_TEXT[h.status] ?? h.status}</span>
                    <span className="num-text mono">{formatDuration(h.durationSec)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}

      {tab === 'data' && (
        <div className="stack">
          <Section title="Sikkerhedskopi af hele Pi’en">
            <p className="muted">
              Samler projekter, materialer, maskiner, parkerede vinylopgaver, historik, skrifttyper og opsætning i én JSON-fil.
            </p>
            <Switch
              label="Medtag nøgler og adgangskoder"
              hint="Tag kun nøgler med, hvis filen opbevares et sikkert sted."
              checked={includeSecrets}
              onChange={setIncludeSecrets}
            />
            {restoreSummary && <Notice tone="ok">{restoreSummary}</Notice>}
            <div className="row row-wrap">
              <Button
                variant="primary"
                busy={busy === 'backup-dl'}
                onClick={() => void handleDownloadBackup()}
              >
                Hent sikkerhedskopi (.json)
              </Button>
              <Button
                busy={busy === 'backup-restore'}
                onClick={() => chooseFiles('.json,application/json', handleRestoreBackup, false)}
              >
                Gendan fra sikkerhedskopi …
              </Button>
            </div>
          </Section>

          <Section title="Programopdatering">
            <dl className="facts">
              <dt>Nuværende version</dt>
              <dd className="mono">{version ? `v${version}` : '–'}</dd>
            </dl>

            {updateInfo?.last && (
              <Notice tone={STATUS_FROM_UPDATE[updateInfo.last.status ?? ''] ?? 'info'}>
                <strong>
                  Seneste opdatering{updateInfo.last.version ? ` (${updateInfo.last.version})` : ''}:
                </strong>{' '}
                {updateInfo.last.message || 'Ingen besked.'}
                {updateInfo.last.time ? ` (${formatDate(updateInfo.last.time * 1000)})` : ''}
              </Notice>
            )}

            {updateInfo && (
              <Notice tone={updateInfo.available ? 'ok' : 'info'}>
                {updateInfo.available
                  ? `Ny version fundet: ${updateInfo.latest ?? 'opdatering klar'}.`
                  : `Du kører allerede nyeste version${version ? ` (v${version})` : ''}.`}
              </Notice>
            )}

            {updateInfo?.available && updateInfo.notes && (
              <div className="stack">
                <small>Nyt i denne version</small>
                <p className="muted">{updateInfo.notes}</p>
              </div>
            )}

            {updateStarted && (
              <Notice tone="info">
                Opdateringen er sat i gang. Vent cirka 20 sekunder, og genindlæs derefter siden.
              </Notice>
            )}

            <div className="row row-wrap">
              <Button busy={busy === 'update-check'} onClick={() => void handleCheckUpdate()}>
                Søg efter ny version
              </Button>
              {updateInfo?.available && (
                <Button
                  busy={busy === 'update-install'}
                  onClick={() => void handleStartUpdate()}
                >
                  Opdatér Kerfbound nu
                </Button>
              )}
            </div>
          </Section>
        </div>
      )}
    </Modal>
  );
};
