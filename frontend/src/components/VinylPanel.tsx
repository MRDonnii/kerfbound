import React, { useState } from 'react';
import {
  Archive,
  Crosshair,
  FlipHorizontal2,
  FolderOpen,
  LayoutGrid,
  Play,
  Scissors,
  Square,
  Trash2,
} from 'lucide-react';
import { CadShape, ParkedVinylJob, SystemStatus, VinylConfig } from '../types';
import { getSelectionBounds } from '../geometry';
import { InfoButton } from './HelpModal';

interface Props {
  config: VinylConfig;
  shapes: CadShape[];
  status: SystemStatus | null;
  parkedJobs: ParkedVinylJob[];
  busy: boolean;
  onUpdate: (patch: Partial<VinylConfig>) => void;
  onAutoNest: () => void;
  onTestCut: () => void;
  onOpenPreview: () => void;
  onAddRegMarks: () => void;
  onAddTileGuides: () => void;
  onParkJob: () => void;
  onLoadParkedJob: (job: ParkedVinylJob) => void;
  onDeleteParkedJob: (id: string) => void;
  onSendToQueue: () => void;
  onStartJob: (id: string) => void;
  onStopJob: (id: string) => void;
  onRemoveJob: (id: string) => void;
  onOpenHelp: (topicId: string) => void;
}

const FOIL_PRESETS = ['305', '381', '500', '610', '762', '1000', '1220', '1350'];

interface FoilMaterialProfile {
  id: string;
  label: string;
  patch: Partial<VinylConfig>;
}

const FOIL_MATERIAL_PROFILES: FoilMaterialProfile[] = [
  {
    id: 'oracal651',
    label: 'Oracal 651 (Mat/Blank)',
    patch: { mirrorX: false, overcut: 0.4, bladeOffset: 0.25, weed: 5, foilPricePerSqm: 65 },
  },
  {
    id: 'htv-flex',
    label: 'HTV Flex (T-shirt · Auto-spejl)',
    patch: { mirrorX: true, overcut: 0.5, bladeOffset: 0.25, weed: 6, foilPricePerSqm: 145 },
  },
  {
    id: 'reflex',
    label: 'Refleksfolie (60° kniv)',
    patch: { mirrorX: false, overcut: 0.6, bladeOffset: 0.3, weed: 6, foilPricePerSqm: 195 },
  },
  {
    id: 'frost',
    label: 'Frostet vinduesfolie',
    patch: { mirrorX: false, overcut: 0.5, bladeOffset: 0.25, weed: 8, foilPricePerSqm: 120 },
  },
  {
    id: 'sticker',
    label: 'Klistermærke-vinyl',
    patch: { mirrorX: false, overcut: 0.35, bladeOffset: 0.25, weed: 4, foilPricePerSqm: 85 },
  },
];

export const VinylPanel: React.FC<Props> = ({
  config,
  shapes,
  status,
  parkedJobs,
  busy,
  onUpdate,
  onAutoNest,
  onTestCut,
  onOpenPreview,
  onAddRegMarks,
  onAddTileGuides,
  onParkJob,
  onLoadParkedJob,
  onDeleteParkedJob,
  onSendToQueue,
  onStartJob,
  onStopJob,
  onRemoveJob,
  onOpenHelp,
}) => {
  const [subTab, setSubTab] = useState<'cut' | 'parked'>('cut');
  const [bladeMeters, setBladeMeters] = useState<number>(() => {
    try { return Number(localStorage.getItem('kerfbound.vinylMeters')) || 0; } catch { return 0; }
  });
  const [foilStock, setFoilStock] = useState<{ id: string; name: string; widthMm: number; meters: number }[]>(() => {
    try { return JSON.parse(localStorage.getItem('kerfbound.foilStock') || '[]'); } catch { return []; }
  });
  const [newStock, setNewStock] = useState({ name: '', widthMm: 610, meters: 2.5 });

  const activeShapes = shapes.filter((s) => !s.hidden && s.kind !== 'image');
  const b = getSelectionBounds(activeShapes);
  const totalW = b
    ? b.width * config.columns + Math.max(0, config.columns - 1) * config.spacing + config.weed * 2
    : 0;
  const rows = Math.ceil(config.copies / Math.max(1, config.columns));
  const totalH = b
    ? b.height * rows + Math.max(0, rows - 1) * config.spacing + config.weed * 2
    : 0;
  const sqm = (totalW * totalH) / 1_000_000;
  const pricePerSqm = config.foilPricePerSqm ?? 65;
  const rollLengthCm = config.rollLengthCm ?? 0;
  const usedLenCm = totalH / 10;
  const remainingLenCm = rollLengthCm > 0 ? rollLengthCm - usedLenCm : null;

  return (
    <>
      <div className="mode-switch" style={{ width: '100%' }}>
        <button
          type="button"
          style={{ flex: 1, justifyContent: 'center' }}
          className={`mode-btn ${subTab === 'cut' ? 'active-vinyl' : ''}`}
          onClick={() => setSubTab('cut')}
        >
          <Scissors size={13} /> Opgave &amp; Skærer
        </button>
        <button
          type="button"
          style={{ flex: 1, justifyContent: 'center' }}
          className={`mode-btn ${subTab === 'parked' ? 'active-vinyl' : ''}`}
          onClick={() => setSubTab('parked')}
        >
          <Archive size={13} /> Parkering ({parkedJobs.length})
        </button>
      </div>

      {subTab === 'parked' ? (
        <div className="card">
          <div className="card-title">
            <span className="row">
              Parkerede vinyl-opgaver (Pi-arkiv)
              <InfoButton topicId="vinyl-studio" onOpenHelp={onOpenHelp} />
            </span>
          </div>

          <button
            className="btn btn-primary"
            disabled={activeShapes.length === 0}
            onClick={onParkJob}
          >
            <Archive size={13} /> Parkér nuværende opgave
          </button>

          {parkedJobs.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 12, padding: '6px 0' }}>
              Ingen parkerede opgaver endnu. Gem færdige skilte/klistermærker her for hurtig genkørsel.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {parkedJobs.map((job) => (
                <div
                  key={job.id}
                  style={{
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div className="row-between">
                    <strong style={{ fontSize: 12 }}>{job.name}</strong>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      {job.shapes.length} obj · {job.config.areaX} mm
                    </span>
                  </div>
                  <div className="row">
                    <button
                      className="btn btn-primary"
                      style={{ flex: 1, padding: '4px 8px', fontSize: 11 }}
                      onClick={() => {
                        onLoadParkedJob(job);
                        setSubTab('cut');
                      }}
                    >
                      <FolderOpen size={12} /> Åbn opgave
                    </button>
                    <button
                      className="btn btn-ghost btn-icon"
                      onClick={() => onDeleteParkedJob(job.id)}
                      title="Slet fra parkering"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="card">
            <div className="card-title">
              <span>Folieforbrug (Estimat)</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                {activeShapes.length} vektorer
              </span>
            </div>
            <div className="row-between" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              <span>
                Mål: <strong>{(totalW / 10).toFixed(1)} × {(totalH / 10).toFixed(1)} cm</strong>
              </span>
              <span>
                <strong>{sqm.toFixed(3)} m²</strong> (~{(sqm * pricePerSqm).toFixed(1)} kr)
              </span>
            </div>
            <div className="row-between" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              <span>Foliepris (kr/m²)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={pricePerSqm}
                onChange={(e) => onUpdate({ foilPricePerSqm: Math.max(0, Number(e.target.value) || 0) })}
                style={{
                  width: 72,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 4,
                  padding: '2px 6px',
                  color: 'var(--text)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  textAlign: 'right',
                }}
              />
            </div>
            <div className="row-between" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              <span>Rullelængde tilbage (cm)</span>
              <input
                type="number"
                min={0}
                step={10}
                value={rollLengthCm || ''}
                placeholder="valgfri"
                onChange={(e) => onUpdate({ rollLengthCm: Math.max(0, Number(e.target.value) || 0) })}
                style={{
                  width: 72,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 4,
                  padding: '2px 6px',
                  color: 'var(--text)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  textAlign: 'right',
                }}
              />
            </div>
            {remainingLenCm !== null && (
              <div
                style={{
                  fontSize: 11,
                  fontFamily: 'var(--font-mono)',
                  padding: '4px 6px',
                  borderRadius: 4,
                  background: remainingLenCm >= 0 ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.18)',
                  color: remainingLenCm >= 0 ? '#86efac' : '#fca5a5',
                }}
              >
                {remainingLenCm >= 0
                  ? `Restfolie efter job: ${remainingLenCm.toFixed(1)} cm (${(remainingLenCm / 100).toFixed(2)} m)`
                  : `⚠️ Mangler ${Math.abs(remainingLenCm).toFixed(1)} cm folie på rullen!`}
              </div>
            )}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
              <span>Hurtig folie-profil (indstiller spejl, overcut, offset &amp; pris)</span>
              <select
                defaultValue=""
                onChange={(e) => {
                  const prof = FOIL_MATERIAL_PROFILES.find((p) => p.id === e.target.value);
                  if (prof) onUpdate(prof.patch);
                  e.target.value = '';
                }}
              >
                <option value="">Vælg folie-profil...</option>
                {FOIL_MATERIAL_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </label>
            <div className="row-between" style={{ fontSize: 10.5, color: 'var(--text-muted)', paddingTop: 2 }}>
              <span>Knivslitage: <strong style={{ fontFamily: 'var(--font-mono)' }}>{bladeMeters.toFixed(1)} m</strong> / 500 m</span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 10, padding: '2px 6px' }}
                onClick={() => {
                  setBladeMeters(0);
                  try { localStorage.setItem('kerfbound.vinylMeters', '0'); } catch { /* ignore */ }
                }}
              >
                Ny kniv (nulstil)
              </button>
            </div>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 600 }}>Folie-lager ({foilStock.length} ruller)</div>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  type="text"
                  value={newStock.name}
                  onChange={(e) => setNewStock({ ...newStock, name: e.target.value })}
                  placeholder="Fx Sort Oracal 651"
                  style={{ flex: 1, minWidth: 0, fontSize: 10.5, padding: '3px 6px' }}
                />
                <input
                  type="number"
                  value={newStock.widthMm}
                  onChange={(e) => setNewStock({ ...newStock, widthMm: Number(e.target.value) || 610 })}
                  title="Bredde (mm)"
                  style={{ width: 52, fontSize: 10.5, padding: '3px 4px' }}
                />
                <input
                  type="number"
                  step={0.1}
                  value={newStock.meters}
                  onChange={(e) => setNewStock({ ...newStock, meters: Number(e.target.value) || 0 })}
                  title="Restlængde (m)"
                  style={{ width: 46, fontSize: 10.5, padding: '3px 4px' }}
                />
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 10.5, padding: '3px 7px' }}
                  onClick={() => {
                    if (!newStock.name.trim()) return;
                    const next = [{ id: String(Date.now()), name: newStock.name.trim(), widthMm: newStock.widthMm, meters: newStock.meters }, ...foilStock];
                    setFoilStock(next);
                    try { localStorage.setItem('kerfbound.foilStock', JSON.stringify(next)); } catch { /* ignore */ }
                    setNewStock({ name: '', widthMm: newStock.widthMm, meters: 2.5 });
                  }}
                >
                  +
                </button>
              </div>
              {foilStock.map((r) => (
                <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5, gap: 4 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.name} · {r.widthMm} mm · {r.meters.toFixed(1)} m
                  </span>
                  <div style={{ display: 'flex', gap: 3 }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ fontSize: 10, padding: '1px 5px' }}
                      onClick={() => onUpdate({ areaX: Math.min(config.machineWidth, r.widthMm), rollLengthCm: Math.round(r.meters * 100) })}
                    >
                      Brug
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ fontSize: 10, padding: '1px 4px', color: '#f87171' }}
                      onClick={() => {
                        const next = foilStock.filter((x) => x.id !== r.id);
                        setFoilStock(next);
                        try { localStorage.setItem('kerfbound.foilStock', JSON.stringify(next)); } catch { /* ignore */ }
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="row">
              <button
                className="btn"
                style={{ flex: 1, fontSize: 11 }}
                disabled={activeShapes.length === 0}
                onClick={onAutoNest}
                title="Pak alle objekter tæt på foliebredden for mindst muligt spild"
              >
                <LayoutGrid size={13} /> Pak på rulle
              </button>
              <button
                className="btn"
                style={{ flex: 1, fontSize: 11 }}
                disabled={busy}
                onClick={onTestCut}
                title="Læg en 15×15 mm testskæring i køen (tjek knivtryk & offset)"
              >
                <Crosshair size={13} /> Test Cut
              </button>
            </div>
            <div className="row">
              <button
                className="btn"
                style={{ flex: 1, fontSize: 11 }}
                disabled={activeShapes.length === 0}
                onClick={onAddRegMarks}
                title="Indsæt 4 Print & Cut hjørne-registreringsmærker"
              >
                Reg. mærker
              </button>
              <button
                className="btn"
                style={{ flex: 1, fontSize: 11 }}
                disabled={activeShapes.length === 0}
                onClick={onAddTileGuides}
                title="Opdel kæmpeskilte bredere end folierullen i overlappende baner"
              >
                Bane-deling
              </button>
            </div>
            <button
              className="btn btn-primary"
              disabled={activeShapes.length === 0}
              onClick={onOpenPreview}
              title="Se live animation af hvordan Megacut skærer hele sekvensen"
            >
              <Play size={13} /> Forhåndsvis skæring (simulering)
            </button>
          </div>

          <div className="card">
            <div className="card-title">
              <span className="row">
                Megacut · Folie &amp; Skæreopsætning
                <InfoButton topicId="vinyl-studio" onOpenHelp={onOpenHelp} />
              </span>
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
                <label>Overcut / Kniv-offset (mm)</label>
                <div className="row">
                  <input
                    type="number"
                    min={0}
                    max={2}
                    step={0.05}
                    value={config.overcut}
                    title="Overcut (mm)"
                    onChange={(e) => onUpdate({ overcut: Math.max(0, Number(e.target.value) || 0) })}
                  />
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={config.bladeOffset ?? 0.25}
                    title="Blade Offset (mm)"
                    onChange={(e) => onUpdate({ bladeOffset: Math.max(0, Number(e.target.value) || 0) })}
                  />
                </div>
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
                  checked={Boolean(config.weedingLines)}
                  onChange={(e) => onUpdate({ weedingLines: e.target.checked })}
                />
                Vandret Power-Weeding hjælpelinje
              </label>
              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={Boolean(config.weedingVertical)}
                  onChange={(e) => onUpdate({ weedingVertical: e.target.checked })}
                />
                Lodret Power-Weeding hjælpelinje
              </label>
              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={config.insideFirst}
                  onChange={(e) => onUpdate({ insideFirst: e.target.checked })}
                />
                Skær indvendige konturer først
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

            <div className="row" style={{ marginTop: 4 }}>
              <button
                className="btn"
                disabled={activeShapes.length === 0}
                onClick={onParkJob}
                title="Parkér opgaven i arkivet på Raspberry Pi’en"
              >
                <Archive size={13} /> Parkér
              </button>
              <button
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={busy || activeShapes.length === 0}
                onClick={onSendToQueue}
              >
                <Scissors size={14} /> Læg i skærekø
              </button>
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span>Vinyl Spooler · Jobkø</span>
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
      )}
    </>
  );
};
