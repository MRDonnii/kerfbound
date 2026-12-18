import React from 'react';
import { Eye, EyeOff, Power, Wind } from 'lucide-react';
import { LayerConfig, LayerMode, MaterialPreset } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  layers: Record<number, LayerConfig>;
  usedLayerIds: Set<number>;
  activeLayerId: number;
  materials: MaterialPreset[];
  onSelectLayer: (id: number) => void;
  onUpdateLayer: (id: number, patch: Partial<LayerConfig>) => void;
  onOpenHelp: (topicId: string) => void;
}

export const CutsLayersPanel: React.FC<Props> = ({
  layers,
  usedLayerIds,
  activeLayerId,
  materials,
  onSelectLayer,
  onUpdateLayer,
  onOpenHelp,
}) => {
  const activeLayers = Array.from(usedLayerIds)
    .sort((a, b) => a - b)
    .map((id) => layers[id])
    .filter(Boolean);

  const current = layers[activeLayerId];

  const applyPreset = (presetId: string) => {
    const p = materials.find((m) => m.id === presetId);
    if (!p || !current) return;
    onUpdateLayer(current.id, {
      mode: p.mode,
      speed: p.speed,
      power: p.power,
      passes: p.passes,
      lineInterval: p.lineInterval,
      airAssist: p.airAssist,
      name: `${p.material} ${p.thickness}`,
    });
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          <span className="row">
            Aktive skære- &amp; graveringslag
            <InfoButton topicId="layers-cuts" onOpenHelp={onOpenHelp} />
          </span>
          <span>{activeLayers.length} i brug</span>
        </div>

        {activeLayers.length === 0 ? (
          <div style={{ color: 'var(--text-dim)', fontSize: 12, padding: '6px 0' }}>
            Tegn eller importér objekter på arbejdsfladen for at se lag her.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {activeLayers.map((l) => (
              <div
                key={l.id}
                className={`layer-row ${l.id === activeLayerId ? 'selected' : ''}`}
                onClick={() => onSelectLayer(l.id)}
              >
                <span className="layer-chip" style={{ background: l.color }}>
                  {l.code}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {l.name}
                </span>
                <span style={{ color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                  {l.mode}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>
                  {l.speed}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', textAlign: 'right', color: '#fdba74' }}>
                  {l.power}%
                </span>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 22, height: 22 }}
                  title={l.output ? 'Output slået til' : 'Output slået fra'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateLayer(l.id, { output: !l.output });
                  }}
                >
                  <Power size={12} color={l.output ? '#22c55e' : '#5c6b82'} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 22, height: 22 }}
                  title={l.show ? 'Skjul lag' : 'Vis lag'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateLayer(l.id, { show: !l.show });
                  }}
                >
                  {l.show ? <Eye size={12} /> : <EyeOff size={12} color="#5c6b82" />}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {current && (
        <div className="card">
          <div className="card-title">
            <span className="row">
              <span className="layer-chip" style={{ background: current.color }}>
                {current.code}
              </span>
              Lagindstillinger
              <InfoButton topicId="kerf-overscan-tabs" onOpenHelp={onOpenHelp} />
            </span>
            <select
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                color: 'var(--text)',
                borderRadius: 5,
                padding: '2px 6px',
                fontSize: 11,
              }}
              value=""
              onChange={(e) => applyPreset(e.target.value)}
            >
              <option value="">Anvend materiale…</option>
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.material} ({m.thickness}) · {m.operation}
                </option>
              ))}
            </select>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Lagnavn</label>
              <input
                type="text"
                value={current.name}
                onChange={(e) => onUpdateLayer(current.id, { name: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Tilstand</label>
              <select
                value={current.mode}
                onChange={(e) => onUpdateLayer(current.id, { mode: e.target.value as LayerMode })}
              >
                <option value="line">Line (Skær / Kontur)</option>
                <option value="fill">Fill (Gravering)</option>
                <option value="offset-fill">Offset Fill</option>
                <option value="image">Image (Raster)</option>
              </select>
            </div>
            <div className="field">
              <label>Hastighed (mm/min)</label>
              <input
                type="number"
                min={10}
                max={10000}
                step={50}
                value={current.speed}
                onChange={(e) =>
                  onUpdateLayer(current.id, { speed: Math.max(10, Number(e.target.value) || 100) })
                }
              />
            </div>
            <div className="field">
              <label>Max effekt (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={current.power}
                onChange={(e) =>
                  onUpdateLayer(current.id, {
                    power: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
            <div className="field">
              <label>Gennemløb (Passes)</label>
              <input
                type="number"
                min={1}
                max={50}
                value={current.passes}
                onChange={(e) =>
                  onUpdateLayer(current.id, { passes: Math.max(1, Number(e.target.value) || 1) })
                }
              />
            </div>
            <div className="field">
              <label>Kerf-kompensering (mm)</label>
              <input
                type="number"
                min={-2}
                max={2}
                step={0.02}
                value={current.kerf}
                onChange={(e) => onUpdateLayer(current.id, { kerf: Number(e.target.value) || 0 })}
              />
            </div>
          </div>

          {(current.mode === 'fill' || current.mode === 'offset-fill') && (
            <div className="form-grid">
              <div className="field">
                <label>Linjeafstand (mm)</label>
                <input
                  type="number"
                  min={0.04}
                  max={5}
                  step={0.02}
                  value={current.lineInterval}
                  onChange={(e) =>
                    onUpdateLayer(current.id, {
                      lineInterval: Math.max(0.04, Number(e.target.value) || 0.15),
                    })
                  }
                />
              </div>
              <div className="field">
                <label>Scan-vinkel (°)</label>
                <input
                  type="number"
                  min={0}
                  max={180}
                  step={15}
                  value={current.fillAngle}
                  onChange={(e) =>
                    onUpdateLayer(current.id, { fillAngle: Number(e.target.value) || 0 })
                  }
                />
              </div>
              <div className="field">
                <label>Overscan (%)</label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  step={0.5}
                  value={current.overscan}
                  onChange={(e) =>
                    onUpdateLayer(current.id, { overscan: Math.max(0, Number(e.target.value) || 0) })
                  }
                />
              </div>
            </div>
          )}

          <div className="row-between" style={{ paddingTop: 4 }}>
            <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={current.airAssist}
                onChange={(e) => onUpdateLayer(current.id, { airAssist: e.target.checked })}
              />
              <Wind size={13} /> Air Assist (M8)
            </label>
            <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={current.tabsEnabled}
                onChange={(e) => onUpdateLayer(current.id, { tabsEnabled: e.target.checked })}
              />
              Tabs / Broer
            </label>
          </div>
        </div>
      )}
    </>
  );
};
