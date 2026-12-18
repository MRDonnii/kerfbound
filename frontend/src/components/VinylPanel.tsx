import React from 'react';
import { FlipHorizontal2, Play, Scissors, Square, Trash2 } from 'lucide-react';
import { SystemStatus, VinylConfig } from '../types';

interface Props {
  config: VinylConfig;
  status: SystemStatus | null;
  busy: boolean;
  onUpdate: (patch: Partial<VinylConfig>) => void;
  onSendToQueue: () => void;
  onStartJob: (id: string) => void;
  onStopJob: (id: string) => void;
  onRemoveJob: (id: string) => void;
}

const FOIL_PRESETS = ['305', '381', '500', '610', '762', '1000', '1220', '1350'];

export const VinylPanel: React.FC<Props> = ({
  config,
  status,
  busy,
  onUpdate,
  onSendToQueue,
  onStartJob,
  onStopJob,
  onRemoveJob,
}) => {
  return (
    <>
      <div className="card">
        <div className="card-title">
          <span>Megacut · Folie &amp; Skæreopsætning</span>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Foliebredde-forvalg</label>
            <select
              value={config.foilPreset}
              onChange={(e) => {
                const v = e.target.value;
                onUpdate({ foilPreset: v, ...(v ? { areaX: Number(v) } : {}) });
              }}
            >
              <option value="">Eget mål</option>
              {FOIL_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {p} mm
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Foliebredde (mm)</label>
            <input
              type="number"
              min={10}
              max={config.machineWidth}
              value={config.areaX}
              onChange={(e) => onUpdate({ areaX: Number(e.target.value) || 305, foilPreset: '' })}
            />
          </div>
          <div className="field">
            <label>Folielængde (mm)</label>
            <input
              type="number"
              min={10}
              max={10000}
              value={config.areaY}
              onChange={(e) => onUpdate({ areaY: Number(e.target.value) || 1000 })}
            />
          </div>
          <div className="field">
            <label>Kopier / Kolonner</label>
            <div className="row">
              <input
                type="number"
                min={1}
                max={100}
                value={config.copies}
                onChange={(e) => onUpdate({ copies: Math.max(1, Number(e.target.value) || 1) })}
              />
              <input
                type="number"
                min={1}
                max={20}
                value={config.columns}
                onChange={(e) => onUpdate({ columns: Math.max(1, Number(e.target.value) || 1) })}
              />
            </div>
          </div>
          <div className="field">
            <label>Afpilningsramme (mm)</label>
            <input
              type="number"
              min={0}
              max={25}
              step={0.5}
              value={config.weed}
              onChange={(e) => onUpdate({ weed: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>
          <div className="field">
            <label>Overskæring (mm)</label>
            <input
              type="number"
              min={0}
              max={2}
              step={0.05}
              value={config.overcut}
              onChange={(e) => onUpdate({ overcut: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={config.mirrorX}
              onChange={(e) => onUpdate({ mirrorX: e.target.checked })}
            />
            <FlipHorizontal2 size={13} /> Spejlvend (til tekstilfolie / HTV)
          </label>
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={config.insideFirst}
              onChange={(e) => onUpdate({ insideFirst: e.target.checked })}
            />
            Skær små indvendige konturer først
          </label>
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={config.returnToOrigin}
              onChange={(e) => onUpdate({ returnToOrigin: e.target.checked })}
            />
            Returnér til nulpunkt efter skæring
          </label>
        </div>

        <button className="btn btn-primary" disabled={busy} onClick={onSendToQueue} style={{ marginTop: 4 }}>
          <Scissors size={14} /> Læg i skærekø
        </button>
      </div>

      <div className="card">
        <div className="card-title">
          <span>Jobkø · Megacut</span>
          <span>{status?.jobs?.length ?? 0} jobs</span>
        </div>

        {!status?.jobs?.length ? (
          <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Ingen skærejobs i køen.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {status.jobs.map((job) => (
              <div
                key={job.id}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div className="row-between">
                  <strong style={{ fontSize: 12 }}>{job.name}</strong>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {job.stage} ({job.progress}/{job.total})
                  </span>
                </div>
                {job.note && <div style={{ fontSize: 11, color: '#fca5a5' }}>{job.note}</div>}
                <div className="row">
                  <button className="btn btn-primary" style={{ flex: 1 }} onClick={() => onStartJob(job.id)}>
                    <Play size={12} /> Start
                  </button>
                  <button className="btn btn-danger" onClick={() => onStopJob(job.id)}>
                    <Square size={12} />
                  </button>
                  <button className="btn btn-ghost" onClick={() => onRemoveJob(job.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
