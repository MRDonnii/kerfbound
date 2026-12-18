import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bookmark,
  Crosshair,
  Fan,
  Flame,
  Home,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Wind,
  Zap,
} from 'lucide-react';
import { LaserJobOptions, LaserView, OriginAnchor, StartFrom, ToolsStatus } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  laser: LaserView | null;
  tools: ToolsStatus | null;
  options: LaserJobOptions;
  busy: boolean;
  onUpdateOptions: (patch: Partial<LaserJobOptions>) => void;
  onHome: () => void;
  onJog: (x: number, y: number, step: number) => void;
  onGotoMachinePos: (x: number, y: number) => void;
  onFire: (on: boolean, power: number) => void;
  onRealtime: (action: 'pause' | 'resume' | 'reset') => void;
  onUnlock: () => void;
  onToggleTool: (name: 'exhaust' | 'air', on: boolean) => void;
  onRunJob: () => void;
  onFrame: (firePercent: number) => void;
  onStopJob: () => void;
  onOpenMaterialTest: () => void;
  onReadProfile: () => void;
  onOpenHelp: (topicId: string) => void;
}

const ANCHORS: OriginAnchor[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

export const LaserControlPanel: React.FC<Props> = ({
  laser,
  tools,
  options,
  busy,
  onUpdateOptions,
  onHome,
  onJog,
  onGotoMachinePos,
  onFire,
  onRealtime,
  onUnlock,
  onToggleTool,
  onRunJob,
  onFrame,
  onStopJob,
  onOpenMaterialTest,
  onReadProfile,
  onOpenHelp,
}) => {
  const [jogStep, setJogStep] = useState(10);
  const [fireOn, setFireOn] = useState(false);
  const [firePower, setFirePower] = useState(1.5);
  const [savedPositions, setSavedPositions] = useState<{ id: string; name: string; x: number; y: number }[]>(() => {
    try {
      const raw = localStorage.getItem('kerfbound-saved-pos');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const saveCurrentPos = () => {
    const name = window.prompt('Navn på gemt position (fx "Hjørne-jig", "Midten"):', `Position ${savedPositions.length + 1}`);
    if (!name || !name.trim()) return;
    const next = [...savedPositions, { id: String(Date.now()), name: name.trim(), x: pos[0], y: pos[1] }];
    setSavedPositions(next);
    try {
      localStorage.setItem('kerfbound-saved-pos', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const removeSavedPos = (id: string) => {
    const next = savedPositions.filter((p) => p.id !== id);
    setSavedPositions(next);
    try {
      localStorage.setItem('kerfbound-saved-pos', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const pos = laser?.position?.machine ?? [0, 0, 0];

  const handleFireToggle = () => {
    const next = !fireOn;
    setFireOn(next);
    onFire(next, firePower);
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          <span className="row">
            Job-afvikling
            <InfoButton topicId="laser-control-origin" onOpenHelp={onOpenHelp} />
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>
            {laser?.position?.state || 'Offline'}
          </span>
        </div>

        <div className="row">
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={onRunJob}>
            <Play size={14} /> Start job
          </button>
          <button className="btn" disabled={busy} onClick={() => onRealtime('pause')} title="Pause (!)">
            <Pause size={14} />
          </button>
          <button className="btn" disabled={busy} onClick={() => onRealtime('resume')} title="Genoptag (~)">
            <RotateCcw size={14} />
          </button>
          <button className="btn btn-danger" onClick={onStopJob} title="Stop øjeblikkeligt">
            <Square size={14} /> Stop
          </button>
        </div>

        {laser?.position?.state?.toLowerCase().includes('alarm') && (
          <button
            className="btn"
            style={{
              borderColor: '#facc15',
              color: '#fde047',
              background: 'rgba(234, 179, 8, 0.14)',
            }}
            disabled={busy}
            onClick={onUnlock}
          >
            <Zap size={13} /> Lås op fra Alarm ($X)
          </button>
        )}

        <div className="row">
          <button className="btn" style={{ flex: 1 }} disabled={busy} onClick={() => onFrame(0)} title="Kør ramme uden laser">
            Ramme (tør)
          </button>
          <button className="btn" style={{ flex: 1 }} disabled={busy} onClick={() => onFrame(1)} title="Kør ramme med 1% fokus-laser">
            <Crosshair size={13} /> Ramme (1%)
          </button>
        </div>

        <label className="row" style={{ cursor: 'pointer', fontSize: 12, paddingTop: 2 }}>
          <input
            type="checkbox"
            checked={Boolean(options.cutSelectedOnly)}
            onChange={(e) => onUpdateOptions({ cutSelectedOnly: e.target.checked })}
          />
          Kør kun valgte objekter (Cut Selected Graphics)
        </label>

        <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
          <input
            type="checkbox"
            checked={Boolean(options.rotaryEnabled)}
            onChange={(e) =>
              onUpdateOptions({
                rotaryEnabled: e.target.checked,
                rotaryRollerMm: options.rotaryRollerMm ?? 25,
                rotaryObjectMm: options.rotaryObjectMm ?? 75,
              })
            }
          />
          Rotary-tilstand (glas / krus / rulleakse)
        </label>

        {options.rotaryEnabled && (
          <div className="form-grid">
            <div className="field">
              <label>Rulle Ø (mm)</label>
              <input
                type="number"
                min={5}
                max={200}
                step={0.5}
                value={options.rotaryRollerMm ?? 25}
                onChange={(e) => onUpdateOptions({ rotaryRollerMm: Number(e.target.value) || 25 })}
              />
            </div>
            <div className="field">
              <label>Emne Ø (mm)</label>
              <input
                type="number"
                min={10}
                max={300}
                step={0.5}
                value={options.rotaryObjectMm ?? 75}
                onChange={(e) => onUpdateOptions({ rotaryObjectMm: Number(e.target.value) || 75 })}
              />
            </div>
          </div>
        )}

        <div className="row-between" style={{ marginTop: 4 }}>
          <div className="field" style={{ flex: 1 }}>
            <label>Start From (LightBurn)</label>
            <select
              value={options.startFrom}
              onChange={(e) => onUpdateOptions({ startFrom: e.target.value as StartFrom })}
            >
              <option value="absolute">Absolute Coords</option>
              <option value="user-origin">User Origin</option>
              <option value="current">Current Position</option>
            </select>
          </div>
          <div className="field">
            <label>Job Origin</label>
            <div className="origin-grid" title="9-punkts Job Origin">
              {ANCHORS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`origin-dot ${options.originAnchor === a ? 'active' : ''}`}
                  onClick={() => onUpdateOptions({ originAnchor: a })}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>Flyt &amp; Position</span>
          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>
            X:{pos[0].toFixed(1)} Y:{pos[1].toFixed(1)}
          </span>
        </div>

        <div className="jog-grid">
          <div />
          <button className="jog-btn" disabled={busy} onClick={() => onJog(0, 1, jogStep)} title="Op (+Y)">
            <ArrowUp size={16} />
          </button>
          <div />
          <button className="jog-btn" disabled={busy} onClick={() => onJog(-1, 0, jogStep)} title="Venstre (-X)">
            <ArrowLeft size={16} />
          </button>
          <button className="jog-btn" disabled={busy} onClick={onHome} title="Hjem ($H)">
            <Home size={16} color="var(--accent)" />
          </button>
          <button className="jog-btn" disabled={busy} onClick={() => onJog(1, 0, jogStep)} title="Højre (+X)">
            <ArrowRight size={16} />
          </button>
          <div />
          <button className="jog-btn" disabled={busy} onClick={() => onJog(0, -1, jogStep)} title="Ned (-Y)">
            <ArrowDown size={16} />
          </button>
          <div />
        </div>

        <div className="row" style={{ justifyContent: 'center', marginTop: 4 }}>
          {[1, 5, 10, 50, 100].map((s) => (
            <button
              key={s}
              type="button"
              className={`btn ${jogStep === s ? 'btn-active' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setJogStep(s)}
            >
              {s} mm
            </button>
          ))}
        </div>

        <div className="row-between" style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <button
            className={`btn ${fireOn ? 'btn-danger' : ''}`}
            disabled={busy}
            onClick={handleFireToggle}
            title="Lav-effekt fokusprik (maks 10%)"
          >
            <Crosshair size={14} /> {fireOn ? 'Sluk fokus' : 'Fokus-prik'}
          </button>
          <label className="num-field">
            Effekt %
            <input
              type="number"
              min={0.5}
              max={10}
              step={0.5}
              value={firePower}
              onChange={(e) => setFirePower(Math.max(0.5, Math.min(10, Number(e.target.value) || 1)))}
            />
          </label>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span className="row"><Bookmark size={12} /> Gemte positioner</span>
          <button className="btn" style={{ padding: '2px 7px', fontSize: 11 }} onClick={saveCurrentPos}>
            <MapPin size={11} /> Gem nuværende
          </button>
        </div>
        {savedPositions.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
            Gem faste punkter på bordet (fx jigs) for 1-klik kørsel.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {savedPositions.map((p) => (
              <div key={p.id} className="row-between" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 5, padding: '4px 7px', fontSize: 11 }}>
                <span>
                  <strong>{p.name}</strong>{' '}
                  <span style={{ color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}>
                    ({p.x.toFixed(0)}, {p.y.toFixed(0)})
                  </span>
                </span>
                <div className="row">
                  <button className="btn" style={{ padding: '2px 7px', fontSize: 11 }} disabled={busy} onClick={() => onGotoMachinePos(p.x, p.y)}>
                    Kør til
                  </button>
                  <button className="btn btn-icon btn-ghost" style={{ width: 20, height: 20 }} onClick={() => removeSavedPos(p.id)}>
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span className="row">
            Værksted &amp; Udstyr
            <InfoButton topicId="material-test" onOpenHelp={onOpenHelp} />
          </span>
          <button className="btn btn-ghost" style={{ padding: '2px 6px', fontSize: 11 }} onClick={onReadProfile}>
            Læs GRBL
          </button>
        </div>

        <div className="row">
          <button
            className={`btn ${tools?.exhaust?.on ? 'btn-active' : ''}`}
            style={{ flex: 1 }}
            onClick={() => onToggleTool('exhaust', !tools?.exhaust?.on)}
          >
            <Fan size={14} /> Udsugning: {tools?.exhaust?.on ? 'Tændt' : 'Slukket'}
          </button>
          <button
            className={`btn ${tools?.air?.on ? 'btn-active' : ''}`}
            style={{ flex: 1 }}
            onClick={() => onToggleTool('air', !tools?.air?.on)}
          >
            <Wind size={14} /> Air: {tools?.air?.on ? 'Tændt' : 'Slukket'}
          </button>
        </div>

        <div className="row">
          <button className="btn" style={{ flex: 1 }} disabled={busy} onClick={onOpenMaterialTest}>
            <Flame size={14} /> Materialetest
          </button>
          <button
            className="btn btn-danger"
            style={{ flex: 1 }}
            onClick={() => onRealtime('reset')}
            title="GRBL Soft Reset (Ctrl-X)"
          >
            <Zap size={14} /> Nulstil GRBL
          </button>
        </div>
      </div>
    </>
  );
};
