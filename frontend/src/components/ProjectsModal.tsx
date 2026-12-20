import React, { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Save, Search, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { KerfboundProject, PiProjectSummary } from '../types';

interface Props {
  currentProject: KerfboundProject;
  onLoadProject: (proj: KerfboundProject) => void;
  onRenameProject: (name: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export const ProjectsModal: React.FC<Props> = ({
  currentProject,
  onLoadProject,
  onRenameProject,
  onNotify,
  onClose,
}) => {
  const [items, setItems] = useState<PiProjectSummary[]>([]);
  const [query, setQuery] = useState('');
  const [saveName, setSaveName] = useState(currentProject.name);
  const [busy, setBusy] = useState(false);
  const ckKey = `kerfbound.checkpoints.${currentProject.name}`;
  const [checkpoints, setCheckpoints] = useState<{ ts: number; label: string; project: KerfboundProject }[]>(() => {
    try { return JSON.parse(localStorage.getItem(ckKey) || '[]'); } catch { return []; }
  });

  const refresh = () => {
    api.listProjects().then(setItems).catch(() => {});
  };

  useEffect(() => {
    refresh();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        i.mode.toLowerCase().includes(q) ||
        i.notes.toLowerCase().includes(q),
    );
  }, [items, query]);

  const handleSave = async () => {
    const cleanName = saveName.trim() || 'Unavngivet projekt';
    setBusy(true);
    try {
      const saved = await api.saveProjectToPi({
        ...currentProject,
        name: cleanName,
      });
      onRenameProject(saved.name);
      onNotify(`Gemte "${saved.name}" på Pi'en`);
      refresh();
    } catch (err) {
      onNotify(`Kunne ikke gemme: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleLoad = async (id: string) => {
    setBusy(true);
    try {
      const proj = await api.getProjectFromPi(id);
      onLoadProject(proj);
      onClose();
    } catch (err) {
      onNotify(`Kunne ikke åbne projekt: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: PiProjectSummary) => {
    if (!window.confirm(`Slet projektet "${item.name}" fra Pi'en?`)) return;
    setBusy(true);
    try {
      await api.deleteProjectFromPi(item.id);
      refresh();
      onNotify(`Slettede "${item.name}"`);
    } catch (err) {
      onNotify(`Sletning fejlede: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="row" style={{ fontWeight: 600 }}>
            <FolderOpen size={16} /> Projekt-bibliotek på Pi&apos;en ({items.length})
          </div>
          <button className="btn btn-icon btn-ghost" onClick={onClose} title="Luk">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card">
            <div className="card-title"><span>Gem nuværende projekt på Pi&apos;en</span></div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="Projektnavn..."
                style={{ flex: 1 }}
              />
              <button className="btn btn-primary" disabled={busy} onClick={handleSave}>
                <Save size={13} /> Gem på Pi
              </button>
            </div>
            <div style={{ fontSize: 11, opacity: 0.72 }}>
              Kan åbnes direkte fra både pc, Mac og iPad ude i værkstedet ({currentProject.shapes.length} objekter).
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <span style={{ fontSize: 11, opacity: 0.78 }}>Lokale snapshots ({checkpoints.length}/5):</span>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() => {
                  const label = window.prompt('Navn på snapshot:', `Før ændring (${currentProject.shapes.length} obj.)`);
                  if (!label?.trim()) return;
                  const next = [{ ts: Date.now(), label: label.trim(), project: currentProject }, ...checkpoints].slice(0, 5);
                  setCheckpoints(next);
                  try { localStorage.setItem(ckKey, JSON.stringify(next)); } catch { /* ignore */ }
                  onNotify(`Gemte snapshot: ${label.trim()}`);
                }}
              >
                + Gem snapshot
              </button>
            </div>
            {checkpoints.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {checkpoints.map((cp) => (
                  <div key={cp.ts} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, opacity: 0.88 }}>
                    <span>• {cp.label} <span style={{ opacity: 0.55 }}>({new Date(cp.ts).toLocaleTimeString('da-DK')})</span></span>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ fontSize: 10.5, padding: '2px 6px' }}
                      onClick={() => {
                        onLoadProject(cp.project);
                        onClose();
                      }}
                    >
                      Gendan
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-title">
              <span>Gemte projekter</span>
              <div style={{ position: 'relative', width: 220 }}>
                <Search size={12} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', opacity: 0.6 }} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Søg navn eller note..."
                  style={{ width: '100%', paddingLeft: 26, fontSize: 12 }}
                />
              </div>
            </div>

            {filtered.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', padding: '8px 0' }}>
                {items.length === 0
                  ? 'Ingen projekter gemt på Pi\'en endnu. Gem dit første projekt ovenfor!'
                  : 'Ingen projekter matchede din søgning.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
                {filtered.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {item.mode === 'laser' ? '⚡ ' : '✂ '}{item.name}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.7 }}>
                        {item.shape_count} obj. · {new Date(item.updated_at * 1000).toLocaleString('da-DK')}
                      </div>
                      {item.notes && (
                        <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          📝 {item.notes}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-primary" disabled={busy} style={{ fontSize: 11, padding: '4px 9px' }} onClick={() => handleLoad(item.id)}>
                        Åbn
                      </button>
                      <button className="btn btn-icon btn-ghost" disabled={busy} style={{ color: '#f87171' }} title="Slet" onClick={() => handleDelete(item)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
