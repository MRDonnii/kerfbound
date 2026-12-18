import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Crosshair,
  Fan,
  Flame,
  Home,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Square,
  Wind,
  Zap,
} from 'lucide-react';
import { LaserView, MachineMode, SystemStatus, ToolsStatus } from '../types';

interface Props {
  mode: MachineMode;
  laser: LaserView | null;
  vinyl: SystemStatus | null;
  tools: ToolsStatus | null;
  busy: boolean;
  onModeChange: (m: MachineMode) => void;
  onExitRemote: () => void;
  onHome: () => void;
  onJog: (x: number, y: number, step: number) => void;
  onFire: (on: boolean, power: number) => void;
  onFrame: (firePct: number) => void;
  onRealtime: (action: 'pause' | 'resume' | 'reset') => void;
  onStopLaser: () => void;
  onToggleTool: (name: 'exhaust' | 'air', on: boolean) => void;
  onTestCut: () => void;
  onStartVinylJob: (id: string) => void;
  onStopVinylJob: (id: string) => void;
}

export const MobileRemoteView: React.FC<Props> = ({
  mode,
  laser,
  vinyl,
  tools,
  busy,
  onModeChange,
  onExitRemote,
  onHome,
  onJog,
  onFire,
  onFrame,
  onRealtime,
  onStopLaser,
  onToggleTool,
  onTestCut,
  onStartVinylJob,
  onStopVinylJob,
}) => {
  const [step, setStep] = useState(10);
  const [fireOn, setFireOn] = useState(false);
  const [camNonce, setCamNonce] = useState(Date.now());
  const pos = laser?.position?.machine ?? [0, 0, 0];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--bg-root)',
        overflowY: 'auto',
        padding: 12,
        gap: 12,
      }}
    >
      <div className="row-between" style={{ flex: '0 0 auto' }}>
        <div className="brand">
          <img src="/logo.svg" alt="" width={22} height={22} />
          <span>Kerfbound Fjernbetjening</span>
        </div>
        <button className="btn" onClick={onExitRemote}>
          <Monitor size={14} /> Studio
        </button>
      </div>

      <div className="mode-switch" style={{ width: '100%', flex: '0 0 auto' }}>
        <button
          style={{ flex: 1, justifyContent: 'center', padding: '10px 8px' }}
          className={`mode-btn ${mode === 'laser' ? 'active-laser' : ''}`}
          onClick={() => onModeChange('laser')}
        >
          <Flame size={16} /> Laser
        </button>
        <button
          style={{ flex: 1, justifyContent: 'center', padding: '10px 8px' }}
          className={`mode-btn ${mode === 'vinyl' ? 'active-vinyl' : ''}`}
          onClick={() => onModeChange('vinyl')}
        >
          <Scissors size={16} /> Vinyl
        </button>
      </div>

      {mode === 'laser' ? (
        <>
          <div className="card">
            <div className="row-between">
              <strong style={{ fontSize: 13 }}>
                Status: {laser?.connected ? laser.position?.state || 'Klar' : 'Ikke tilsluttet'}
              </strong>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>
                X:{pos[0].toFixed(1)} Y:{pos[1].toFixed(1)}
              </span>
            </div>
            <div className="row">
              <button className="btn btn-danger" style={{ flex: 1, height: 48, fontSize: 15 }} onClick={onStopLaser}>
                <Square size={18} /> NØDSTOP
              </button>
              <button className="btn" style={{ height: 48, width: 54 }} onClick={() => onRealtime('pause')}>
                <Pause size={18} />
              </button>
              <button className="btn" style={{ height: 48, width: 54 }} onClick={() => onRealtime('resume')}>
                <RotateCcw size={18} />
              </button>
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span>Flyt laserhoved</span>
              <span>{step} mm</span>
            </div>
            <div className="jog-grid" style={{ maxWidth: 240 }}>
              <div />
              <button className="jog-btn" style={{ height: 56 }} disabled={busy} onClick={() => onJog(0, 1, step)}>
                <ArrowUp size={22} />
              </button>
              <div />
              <button className="jog-btn" style={{ height: 56 }} disabled={busy} onClick={() => onJog(-1, 0, step)}>
                <ArrowLeft size={22} />
              </button>
              <button className="jog-btn" style={{ height: 56 }} disabled={busy} onClick={onHome}>
                <Home size={22} color="var(--accent)" />
              </button>
              <button className="jog-btn" style={{ height: 56 }} disabled={busy} onClick={() => onJog(1, 0, step)}>
                <ArrowRight size={22} />
              </button>
              <div />
              <button className="jog-btn" style={{ height: 56 }} disabled={busy} onClick={() => onJog(0, -1, step)}>
                <ArrowDown size={22} />
              </button>
              <div />
            </div>
            <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>
              {[1, 5, 10, 50, 100].map((s) => (
                <button
                  key={s}
                  className={`btn ${step === s ? 'btn-active' : ''}`}
                  style={{ height: 38, minWidth: 46 }}
                  onClick={() => setStep(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="row">
              <button
                className={`btn ${fireOn ? 'btn-danger' : ''}`}
                style={{ flex: 1, height: 44 }}
                onClick={() => {
                  const next = !fireOn;
                  setFireOn(next);
                  onFire(next, 1.5);
                }}
              >
                <Crosshair size={16} /> {fireOn ? 'Sluk fokus' : 'Fokus 1.5%'}
              </button>
              <button className="btn" style={{ flex: 1, height: 44 }} onClick={() => onFrame(1)}>
                Ramme (1%)
              </button>
            </div>
            <div className="row">
              <button
                className={`btn ${tools?.exhaust?.on ? 'btn-active' : ''}`}
                style={{ flex: 1, height: 44 }}
                onClick={() => onToggleTool('exhaust', !tools?.exhaust?.on)}
              >
                <Fan size={16} /> Udsugning
              </button>
              <button
                className={`btn ${tools?.air?.on ? 'btn-active' : ''}`}
                style={{ flex: 1, height: 44 }}
                onClick={() => onToggleTool('air', !tools?.air?.on)}
              >
                <Wind size={16} /> Air Assist
              </button>
              <button className="btn btn-danger" style={{ height: 44 }} onClick={() => onRealtime('reset')}>
                <Zap size={16} />
              </button>
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span className="row"><Camera size={13} /> Live Kamera</span>
              <button className="btn btn-icon btn-ghost" onClick={() => setCamNonce(Date.now())}>
                <RefreshCw size={14} />
              </button>
            </div>
            <img
              src={`/api/laser/camera?ts=${camNonce}`}
              alt="Kamera"
              style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', borderRadius: 6, background: '#080a0f' }}
            />
          </div>
        </>
      ) : (
        <div className="card">
          <div className="card-title">
            <span>Megacut Vinyl · Jobkø</span>
            <button className="btn" onClick={onTestCut}>
              <Crosshair size={14} /> Test Cut
            </button>
          </div>
          {!vinyl?.jobs?.length ? (
            <div style={{ color: 'var(--text-dim)', padding: '12px 0' }}>Ingen skærejobs i køen.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {vinyl.jobs.map((job) => (
                <div
                  key={job.id}
                  style={{
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div className="row-between">
                    <strong>{job.name}</strong>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{job.stage}</span>
                  </div>
                  <div className="row">
                    <button className="btn btn-primary" style={{ flex: 1, height: 44 }} onClick={() => onStartVinylJob(job.id)}>
                      <Play size={16} /> Start skæring
                    </button>
                    <button className="btn btn-danger" style={{ height: 44, width: 56 }} onClick={() => onStopVinylJob(job.id)}>
                      <Square size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
