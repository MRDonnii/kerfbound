import React from 'react';
import { OctagonX, Pause, Play } from 'lucide-react';
import { CadShape, LaserView, MachineMode, MachineProfile, SystemStatus } from '../types';
import { getSelectionBounds } from '../geometry';

interface Props {
  mode: MachineMode;
  activeMachine: MachineProfile | undefined;
  shapes: CadShape[];
  selectedIds: string[];
  laser: LaserView | null;
  vinyl: SystemStatus | null;
  onPauseLaser: () => void;
  onResumeLaser: () => void;
  onEmergencyStop: () => void;
}

export const StatusBar: React.FC<Props> = ({
  mode,
  activeMachine,
  shapes,
  selectedIds,
  laser,
  vinyl,
  onPauseLaser,
  onResumeLaser,
  onEmergencyStop,
}) => {
  const activeShapes = shapes.filter((s) => !s.hidden);
  const sel = selectedIds.length > 0 ? activeShapes.filter((s) => selectedIds.includes(s.id)) : activeShapes;
  const b = getSelectionBounds(sel);
  const connected = mode === 'laser' ? Boolean(laser?.connected) : Boolean(vinyl?.connected);
  const runningVinyl = Boolean(vinyl?.jobs?.some((j) => j.stage === 'running' || j.stage === 'starting' || j.stage === 'cutting'));
  const runningLaser = Boolean(laser?.frame_live?.job || laser?.frame_running);

  return (
    <footer
      style={{
        flex: '0 0 28px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '0 10px',
        background: 'var(--bg-panel)',
        borderTop: '1px solid var(--border)',
        fontSize: 11,
        color: 'var(--text-muted)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, color: 'var(--text)' }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: connected ? '#22c55e' : '#64748b',
              display: 'inline-block',
            }}
          />
          {activeMachine?.name || (mode === 'laser' ? 'Laser' : 'Vinyl')}
          <span style={{ fontWeight: 400, opacity: 0.72 }}>({connected ? 'Online' : 'Offline'})</span>
        </span>
        <span>
          {activeShapes.length} obj.{selectedIds.length > 0 ? ` (${selectedIds.length} valgt)` : ''}
        </span>
        {b && (
          <span style={{ fontFamily: 'var(--font-mono)' }}>
            {Math.round(b.width)} × {Math.round(b.height)} mm
          </span>
        )}
        {(runningLaser || runningVinyl) && (
          <span style={{ color: '#fbbf24', fontWeight: 600 }}>● Kører job...</span>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {mode === 'laser' && laser?.connected && (
          <>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: 10.5, padding: '2px 7px', height: 21 }}
              title="Pause / Feed Hold (!)"
              onClick={onPauseLaser}
            >
              <Pause size={11} /> Pause
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: 10.5, padding: '2px 7px', height: 21 }}
              title="Fortsæt (~)"
              onClick={onResumeLaser}
            >
              <Play size={11} /> Fortsæt
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onEmergencyStop}
          title="Nødstop / Stop aktivt job med det samme"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 21,
            padding: '0 9px',
            borderRadius: 4,
            border: '1px solid rgba(239,68,68,0.65)',
            background: runningLaser || runningVinyl ? '#dc2626' : 'rgba(239,68,68,0.18)',
            color: runningLaser || runningVinyl ? '#ffffff' : '#fca5a5',
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          <OctagonX size={12} /> STOP
        </button>
      </div>
    </footer>
  );
};
