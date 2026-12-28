import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FolderOpen, Save, Trash2 } from 'lucide-react';
import { api } from '../api';
import { loadProject, toProject, useMode, useWork, work } from '../state/doc';
import { chooseFiles, downloadProject, mayDiscard, openFiles, openSaved, save } from '../state/files';
import { confirmDialog, notify, notifyError, promptDialog } from '../state/ui';
import { KerfboundProject, PiProjectSummary } from '../types';
import {
  Button, Empty, formatDate, formatNumber, IconButton, Modal, Notice, Section, Segmented, TextInput,
} from '../ui';
import './modals-cam.css';

type FilterMode = 'all' | 'laser' | 'vinyl';
type Snapshot = { ts: number; label: string; project: KerfboundProject };

const SNAPSHOT_KEY = 'kerfbound.checkpoints';
const MAX_SNAPSHOTS = 5;

const toMs = (t: number) => (t > 1e12 ? t : t * 1000);

function readSnapshots(): Snapshot[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((s) => s && typeof s.ts === 'number' && s.project) : [];
  } catch {
    return [];
  }
}

function writeSnapshots(list: Snapshot[]) {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(list));
  } catch {
    notify('Browseren havde ikke plads til den hurtige udgave.', 'warn');
  }
}

export const ProjectsModal: React.FC<{ detail?: string; onClose: () => void }> = ({ onClose }) => {
  const mode = useMode();
  const shapeCount = useWork((w) => w.shapes.length);
  const projectName = useWork((w) => w.name);

  const [items, setItems] = useState<PiProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingPi, setSavingPi] = useState(false);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [snapshots, setSnapshots] = useState<Snapshot[]>(readSnapshots);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await api.listProjects();
      setItems(list.slice().sort((a, b) => b.updated_at - a.updated_at));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Kunne ikke hente projekter fra Pi’en.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== 'all' && item.mode !== filter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q)
        || item.notes.toLowerCase().includes(q)
        || (item.mode === 'laser' ? 'laser' : 'vinyl').includes(q)
      );
    });
  }, [items, filter, query]);

  const handleSave = async () => {
    setSavingPi(true);
    try {
      const ok = await save();
      if (ok) await refresh();
    } finally {
      setSavingPi(false);
    }
  };

  const handleOpen = async (item: PiProjectSummary) => {
    setBusyId(item.id);
    try {
      await openSaved(item.id);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: PiProjectSummary) => {
    const ok = await confirmDialog({
      title: `Slet »${item.name}«?`,
      body: 'Projektet fjernes fra Pi’en og kan ikke hentes tilbage.',
      confirm: 'Slet projekt',
      danger: true,
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      await api.deleteProjectFromPi(item.id);
      notify(`»${item.name}« er slettet.`);
      await refresh();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSnapshot = async () => {
    const w = work();
    if (!w.shapes.length) return;
    const label = await promptDialog({
      title: 'Gem hurtig udgave i browseren',
      confirm: 'Gem udgave',
      input: {
        label: 'Beskrivelse',
        value: `${w.name} (${formatNumber(w.shapes.length, 0)} figurer)`,
        placeholder: 'Fx før tilpasning af mål',
      },
    });
    if (!label?.trim()) return;
    const next: Snapshot[] = [
      { ts: Date.now(), label: label.trim(), project: toProject(w, mode) },
      ...snapshots,
    ].slice(0, MAX_SNAPSHOTS);
    setSnapshots(next);
    writeSnapshots(next);
    notify(`Gemte »${label.trim()}« i browseren.`);
  };

  const handleRestoreSnapshot = async (cp: Snapshot) => {
    if (!(await mayDiscard(cp.project.mode))) return;
    loadProject(cp.project, true);
    notify(`Gendannede »${cp.label}«.`);
    onClose();
  };

  const handleRemoveSnapshot = (ts: number) => {
    const next = snapshots.filter((s) => s.ts !== ts);
    setSnapshots(next);
    writeSnapshots(next);
  };

  return (
    <Modal
      title="Projekter"
      size="lg"
      steady
      onClose={onClose}
      footer={(
        <>
          <Button
            className="push"
            icon={<FolderOpen size={14} />}
            onClick={() => chooseFiles('.kerfbound,.json', (f) => void openFiles(f), false)}
          >
            Åbn projektfil fra enhed …
          </Button>
          <Button icon={<Download size={14} />} disabled={!shapeCount} onClick={downloadProject}>
            Hent som projektfil
          </Button>
          <Button onClick={onClose}>Luk</Button>
          <Button variant="primary" icon={<Save size={14} />} busy={savingPi} onClick={() => void handleSave()}>
            Gem nuværende på Pi’en
          </Button>
        </>
      )}
    >
      <div className="stack">
        <div className="cam-filter-row">
          <TextInput
            className="cam-search"
            autoFocus
            value={query}
            onChange={setQuery}
            placeholder="Søg efter navn eller note …"
            aria-label="Søg projekter"
          />
          <Segmented
            className="cam-mode-seg"
            label="Filtrer efter maskine"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: 'Alle' },
              { value: 'laser', label: 'Laser' },
              { value: 'vinyl', label: 'Vinyl' },
            ]}
          />
        </div>

        {loadError && (
          <Notice tone="warn" action={<Button size="sm" onClick={() => void refresh()}>Prøv igen</Button>}>
            {loadError} Du kan stadig åbne og gemme lokale projektfiler nederst.
          </Notice>
        )}

        {loading && !loadError ? (
          <p className="muted">Henter projekter fra Pi’en …</p>
        ) : filtered.length === 0 ? (
          <Empty
            title={items.length === 0 ? 'Ingen gemte projekter på Pi’en endnu' : 'Ingen projekter passer til søgningen'}
            action={items.length > 0 ? (
              <Button size="sm" onClick={() => { setQuery(''); setFilter('all'); }}>Vis alle</Button>
            ) : undefined}
          >
            {items.length === 0
              ? `Gem »${projectName}« på Pi’en, så det kan åbnes fra både computer og iPad i værkstedet.`
              : 'Prøv et andet søgeord eller skift filter.'}
          </Empty>
        ) : (
          <ul className="list cam-scroll-list">
            {filtered.map((item) => (
              <li key={item.id} className="list-row">
                <button
                  type="button"
                  className="list-main"
                  disabled={busyId !== null}
                  onClick={() => void handleOpen(item)}
                >
                  <span className="ellipsis">{item.name}</span>
                  <small>
                    {item.mode === 'laser' ? 'Laser' : 'Vinyl'} · {formatNumber(item.shape_count, 0)} figurer · {formatDate(toMs(item.updated_at))}
                    {item.notes ? ` · ${item.notes}` : ''}
                  </small>
                </button>
                <Button size="sm" busy={busyId === item.id} disabled={busyId !== null && busyId !== item.id} onClick={() => void handleOpen(item)}>
                  Åbn
                </Button>
                <IconButton
                  size="sm"
                  variant="danger"
                  label={`Slet ${item.name}`}
                  disabled={busyId !== null}
                  onClick={() => void handleDelete(item)}
                >
                  <Trash2 size={14} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}

        <Section
          title={`Hurtige udgaver i browseren (${formatNumber(snapshots.length, 0)}/${MAX_SNAPSHOTS})`}
          foldKey="projects-snapshots"
          defaultOpen={false}
          className="cam-section-flush"
          actions={(
            <Button size="sm" disabled={!shapeCount} onClick={() => void handleSaveSnapshot()}>
              Gem hurtig udgave
            </Button>
          )}
        >
          {snapshots.length === 0 ? (
            <p className="muted">
              Gem op til {MAX_SNAPSHOTS} mellemudgaver direkte i browseren, hvis du vil afprøve en ændring og hurtigt vende tilbage.
            </p>
          ) : (
            <ul className="list">
              {snapshots.map((cp) => (
                <li key={cp.ts} className="list-row">
                  <div className="list-main">
                    <span className="ellipsis">{cp.label}</span>
                    <small>
                      {cp.project.mode === 'laser' ? 'Laser' : 'Vinyl'} · {formatNumber(cp.project.shapes.length, 0)} figurer · {formatDate(cp.ts)}
                    </small>
                  </div>
                  <Button size="sm" onClick={() => void handleRestoreSnapshot(cp)}>Gendan</Button>
                  <IconButton
                    size="sm"
                    variant="danger"
                    label={`Fjern udgave ${cp.label}`}
                    onClick={() => handleRemoveSnapshot(cp.ts)}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </Modal>
  );
};
