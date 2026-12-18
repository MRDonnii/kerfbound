import React from 'react';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, Plus, Power, Trash2, Wind } from 'lucide-react';
import { LayerConfig, LayerMode, MaterialPreset, SubLayerOp } from '../types';
import { uid } from '../geometry';
import { InfoButton } from './HelpModal';

interface Props {
  layers: Record<number, LayerConfig>;
  visibleLayerIds: number[];
  usedLayerIds: Set<number>;
  activeLayerId: number;
  selectedCount: number;
  materials: MaterialPreset[];
  onSelectLayer: (id: number) => void;
  onAddLayer: (preset?: 'cut' | 'engrave' | 'fine') => void;
  onMoveLayer: (id: number, dir: -1 | 1) => void;
  onRemoveLayer: (id: number) => void;
  onAssignSelectedToLayer: (id: number) => void;
  onUpdateLayer: (id: number, patch: Partial<LayerConfig>) => void;
  onSortInsideOut?: () => void;
  onOpenHelp: (topicId: string) => void;
}

export const CutsLayersPanel: React.FC<Props> = ({
  layers,
  visibleLayerIds,
  usedLayerIds,
  activeLayerId,
  selectedCount,
  materials,
  onSelectLayer,
  onAddLayer,
  onMoveLayer,
  onRemoveLayer,
  onAssignSelectedToLayer,
  onUpdateLayer,
  onSortInsideOut,
  onOpenHelp,
}) => {
  const orderedLayers = visibleLayerIds
    .map((id) => layers[id])
    .filter(Boolean)
    .sort((a, b) => {
      const oa = a.order ?? a.id;
      const ob = b.order ?? b.id;
      return oa === ob ? a.id - b.id : oa - ob;
    });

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

  const addSubLayer = () => {
    if (!current) return;
    const nextSub: SubLayerOp = {
      id: uid(),
      mode: current.mode === 'fill' ? 'line' : 'fill',
      speed: current.mode === 'fill' ? 1200 : 3500,
      power: current.mode === 'fill' ? 60 : 30,
      passes: 1,
      lineInterval: 0.12,
      fillAngle: 0,
      overscan: 3,
      kerf: 0,
      airAssist: current.mode === 'fill',
    };
    onUpdateLayer(current.id, { subLayers: [...(current.subLayers || []), nextSub] });
  };

  const updateSubLayer = (subId: string, patch: Partial<SubLayerOp>) => {
    if (!current) return;
    onUpdateLayer(current.id, {
      subLayers: (current.subLayers || []).map((s) => (s.id === subId ? { ...s, ...patch } : s)),
    });
  };

  const removeSubLayer = (subId: string) => {
    if (!current) return;
    onUpdateLayer(current.id, {
      subLayers: (current.subLayers || []).filter((s) => s.id !== subId),
    });
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          <span className="row">
            Skære- &amp; graveringslag (rækkefølge)
            <InfoButton topicId="layers-cuts" onOpenHelp={onOpenHelp} />
          </span>
        </div>

        <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
          <button
            type="button"
            className="btn"
            style={{ flex: 1, padding: '4px 6px', fontSize: 11 }}
            onClick={() => onAddLayer('engrave')}
            title="Tilføj nyt gravering-lag (Fill)"
          >
            <Plus size={11} /> Gravering
          </button>
          <button
            type="button"
            className="btn"
            style={{ flex: 1, padding: '4px 6px', fontSize: 11 }}
            onClick={() => onAddLayer('fine')}
            title="Tilføj nyt fint graveringslag"
          >
            <Plus size={11} /> Fin grav.
          </button>
          <button
            type="button"
            className="btn"
            style={{ flex: 1, padding: '4px 6px', fontSize: 11 }}
            onClick={() => onAddLayer('cut')}
            title="Tilføj nyt gennemskæringslag (Line)"
          >
            <Plus size={11} /> Skæring
          </button>
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
          {[
            { label: 'Birkefiner 3mm', patch: { mode: 'line' as LayerMode, speed: 350, power: 90, passes: 2, airAssist: true, tabsEnabled: true, name: 'Birkefiner 3mm (skær)' } },
            { label: 'Akryl 3mm', patch: { mode: 'line' as LayerMode, speed: 300, power: 95, passes: 1, airAssist: true, tabsEnabled: false, name: 'Akryl 3mm (skær)' } },
            { label: 'Læder 2mm', patch: { mode: 'fill' as LayerMode, speed: 2800, power: 30, passes: 1, airAssist: false, name: 'Læder 2mm (grav.)' } },
            { label: 'Skifer', patch: { mode: 'fill' as LayerMode, speed: 2400, power: 55, passes: 1, airAssist: false, name: 'Skifer (grav.)' } },
          ].map((fav) => (
            <button
              key={fav.label}
              type="button"
              className="btn btn-ghost"
              disabled={!current}
              title={`Anvend favorit "${fav.label}" på aktivt lag`}
              style={{ fontSize: 10, padding: '2px 6px', border: '1px solid var(--border)' }}
              onClick={() => current && onUpdateLayer(current.id, fav.patch)}
            >
              ★ {fav.label}
            </button>
          ))}
          {onSortInsideOut && (
            <button
              type="button"
              className="btn btn-ghost"
              title="Sortér objekter så små huller og indvendige udskæringer altid skæres før yderkonturen"
              style={{ fontSize: 10, padding: '2px 6px', border: '1px solid var(--border)' }}
              onClick={onSortInsideOut}
            >
              ⇅ Inde → Ude
            </button>
          )}
        </div>

        {orderedLayers.length === 0 ? (
          <div style={{ color: 'var(--text-dim)', fontSize: 12, padding: '6px 0' }}>
            Klik på en af knapperne ovenfor for at tilføje skære-/graveringslag.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {orderedLayers.map((l, idx) => {
              const hasObjects = usedLayerIds.has(l.id);
              const extraSteps = l.subLayers?.length || 0;
              return (
                <div
                  key={l.id}
                  className={`layer-row ${l.id === activeLayerId ? 'selected' : ''}`}
                  style={{
                    gridTemplateColumns: '16px 26px 1fr 42px 34px 18px 18px 18px 18px 18px',
                    opacity: hasObjects ? 1 : 0.72,
                  }}
                  onClick={() => onSelectLayer(l.id)}
                >
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-dim)' }}>
                    {idx + 1}.
                  </span>
                  <span className="layer-chip" style={{ background: l.color }}>
                    {l.code}
                  </span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {l.name}
                    {extraSteps > 0 ? ` (+${extraSteps})` : ''}
                  </span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 10, textTransform: 'capitalize' }}>
                    {l.mode}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', textAlign: 'right', color: '#fdba74', fontSize: 10 }}>
                    {l.power}%
                  </span>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 19, height: 19 }}
                    disabled={idx === 0}
                    title="Flyt op (kør tidligere)"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayer(l.id, -1);
                    }}
                  >
                    <ArrowUp size={11} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 19, height: 19 }}
                    disabled={idx === orderedLayers.length - 1}
                    title="Flyt ned (kør senere)"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayer(l.id, 1);
                    }}
                  >
                    <ArrowDown size={11} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 20, height: 20 }}
                    title={l.output ? 'Output slået til' : 'Output slået fra'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLayer(l.id, { output: !l.output });
                    }}
                  >
                    <Power size={11} color={l.output ? '#22c55e' : '#5c6b82'} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 18, height: 18 }}
                    title={l.show ? 'Skjul lag' : 'Vis lag'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLayer(l.id, { show: !l.show });
                    }}
                  >
                    {l.show ? <Eye size={11} /> : <EyeOff size={11} color="#5c6b82" />}
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 18, height: 18, color: '#f87171' }}
                    disabled={orderedLayers.length <= 1}
                    title="Fjern lag fra listen"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveLayer(l.id);
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              );
            })}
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

          {selectedCount > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '5px 8px', fontSize: 11 }}
              onClick={() => onAssignSelectedToLayer(current.id)}
            >
              <Check size={12} /> Tildel {selectedCount} valgte objekt(er) til {current.code}
            </button>
          )}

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
                <option value="offset-fill">Offset Fill (Koncentrisk)</option>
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

          {/* Sub-layers (multiple sequential operations on the same layer) */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 2, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row-between">
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Ekstra trin på samme lag (Sub-layers)
              </span>
              <button type="button" className="btn" style={{ padding: '2px 7px', fontSize: 11 }} onClick={addSubLayer}>
                <Plus size={11} /> Tilføj trin
              </button>
            </div>

            {(current.subLayers || []).map((sub, idx) => (
              <div
                key={sub.id}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 7,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div className="row-between">
                  <strong style={{ fontSize: 11 }}>Trin {idx + 2}</strong>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 20, height: 20 }}
                    onClick={() => removeSubLayer(sub.id)}
                    title="Fjern trin"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <div className="row" style={{ gap: 5 }}>
                  <select
                    value={sub.mode}
                    onChange={(e) => updateSubLayer(sub.id, { mode: e.target.value as LayerMode })}
                    style={{ flex: 1, background: 'var(--bg-panel)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 4, padding: '3px 5px', fontSize: 11 }}
                  >
                    <option value="line">Line</option>
                    <option value="fill">Fill</option>
                    <option value="offset-fill">Offset Fill</option>
                  </select>
                  <input
                    type="number"
                    value={sub.speed}
                    onChange={(e) => updateSubLayer(sub.id, { speed: Math.max(10, Number(e.target.value) || 100) })}
                    title="Hastighed (mm/min)"
                    style={{ width: 64, background: 'var(--bg-panel)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 4, padding: '3px 5px', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                  />
                  <input
                    type="number"
                    value={sub.power}
                    onChange={(e) => updateSubLayer(sub.id, { power: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                    title="Effekt (%)"
                    style={{ width: 48, background: 'var(--bg-panel)', border: '1px solid var(--border)', color: '#fdba74', borderRadius: 4, padding: '3px 5px', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
};
