import React, { useState } from 'react';
import { Camera, Crosshair, Eye, RefreshCw, RotateCcw } from 'lucide-react';
import { CameraCalibration, Point } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  overlayEnabled: boolean;
  liveRefresh: boolean;
  calibration: CameraCalibration;
  onToggleOverlay: () => void;
  onToggleLiveRefresh: () => void;
  onRefreshSnapshot: () => void;
  onUpdateCalibration: (patch: Partial<CameraCalibration>) => void;
  onResetCalibration: () => void;
  onOpenHelp: (topicId: string) => void;
}

export const CameraPanel: React.FC<Props> = ({
  overlayEnabled,
  liveRefresh,
  calibration,
  onToggleOverlay,
  onToggleLiveRefresh,
  onRefreshSnapshot,
  onUpdateCalibration,
  onResetCalibration,
  onOpenHelp,
}) => {
  const [nonce, setNonce] = useState(Date.now());
  const [pickingQuad, setPickingQuad] = useState(false);
  const [pickedPts, setPickedPts] = useState<Point[]>([]);

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!pickingQuad) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pt: Point = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
    const next = [...pickedPts, pt];
    if (next.length >= 4) {
      onUpdateCalibration({ quad: next.slice(0, 4) as [Point, Point, Point, Point] });
      setPickingQuad(false);
      setPickedPts([]);
    } else {
      setPickedPts(next);
    }
  };

  const cornerLabels = ['Øverst venstre (NV)', 'Øverst højre (NØ)', 'Nederst højre (SØ)', 'Nederst venstre (SV)'];

  return (
    <>
      <div className="card">
        <div className="card-title">
          <span className="row">
            <Camera size={13} /> Live Laser-kamera
            <InfoButton topicId="camera-overlay" onOpenHelp={onOpenHelp} />
          </span>
          <button className="btn btn-icon btn-ghost" onClick={() => setNonce(Date.now())} title="Opdatér billede">
            <RefreshCw size={13} />
          </button>
        </div>

        <div style={{ position: 'relative' }}>
          <img
            src={`/api/laser/camera?ts=${nonce}`}
            alt="Laser-kamera"
            onClick={handleImageClick}
            style={{
              width: '100%',
              aspectRatio: '16 / 9',
              objectFit: 'cover',
              borderRadius: 6,
              background: '#080a0f',
              border: `1px solid ${pickingQuad ? 'var(--accent)' : 'var(--border)'}`,
              cursor: pickingQuad ? 'crosshair' : 'default',
            }}
          />
          {(pickingQuad ? pickedPts : calibration.quad || []).map((pt, idx) => (
            <div
              key={idx}
              style={{
                position: 'absolute',
                left: `${pt.x * 100}%`,
                top: `${pt.y * 100}%`,
                transform: 'translate(-50%, -50%)',
                width: 14,
                height: 14,
                borderRadius: '50%',
                background: 'var(--accent)',
                color: '#0b0e14',
                fontSize: 9,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              {idx + 1}
            </div>
          ))}
        </div>

        {pickingQuad && (
          <div style={{ fontSize: 11, color: 'var(--accent)' }}>
            Klik på hjørne {pickedPts.length + 1}/4: <strong>{cornerLabels[pickedPts.length]}</strong>
          </div>
        )}

        <div className="row">
          <button
            className={`btn ${overlayEnabled ? 'btn-primary' : ''}`}
            style={{ flex: 1 }}
            onClick={onToggleOverlay}
          >
            <Eye size={14} /> {overlayEnabled ? 'Overlay aktivt' : 'Vis på arbejdsfladen'}
          </button>
          <button
            className={`btn ${pickingQuad ? 'btn-active' : ''}`}
            onClick={() => {
              setPickedPts([]);
              setPickingQuad((v) => !v);
            }}
            title="Klik 4 hjørner på laserbordet for 100% perspektiv-opretning"
          >
            <Crosshair size={13} /> 4-pkt
          </button>
        </div>

        <div className="row-between" style={{ paddingTop: 2 }}>
          <button
            className="btn"
            style={{ flex: 1, fontSize: 11 }}
            onClick={() => {
              setNonce(Date.now());
              onRefreshSnapshot();
            }}
            title="Tag et frisk frosset snapshot og vis som baggrund på arbejdsfladen"
          >
            <RefreshCw size={12} /> Opdatér baggrund på canvas
          </button>
        </div>
        <label className="row" style={{ cursor: 'pointer', fontSize: 11.5, color: 'var(--text-muted)' }}>
          <input
            type="checkbox"
            checked={liveRefresh}
            onChange={onToggleLiveRefresh}
          />
          Auto-opdatér live (hvert 2,5 sek.)
        </label>
      </div>

      <div className="card">
        <div className="card-title">
          <span>Overlay-kalibrering (mm)</span>
          <button className="btn btn-ghost" style={{ padding: '2px 6px', fontSize: 11 }} onClick={onResetCalibration}>
            <RotateCcw size={11} /> Nulstil
          </button>
        </div>

        <div className="field">
          <label>Gennemsigtighed: {Math.round(calibration.opacity * 100)}%</label>
          <input
            type="range"
            min={0.1}
            max={0.95}
            step={0.05}
            value={calibration.opacity}
            onChange={(e) => onUpdateCalibration({ opacity: Number(e.target.value) })}
          />
        </div>

        <div className="form-grid">
          <div className="field">
            <label>X-forskydning (mm)</label>
            <input
              type="number"
              step={1}
              value={calibration.offsetX}
              onChange={(e) => onUpdateCalibration({ offsetX: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="field">
            <label>Y-forskydning (mm)</label>
            <input
              type="number"
              step={1}
              value={calibration.offsetY}
              onChange={(e) => onUpdateCalibration({ offsetY: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="field">
            <label>X-skala ({calibration.scaleX.toFixed(2)})</label>
            <input
              type="number"
              step={0.01}
              min={0.5}
              max={1.5}
              value={calibration.scaleX}
              onChange={(e) => onUpdateCalibration({ scaleX: Number(e.target.value) || 1 })}
            />
          </div>
          <div className="field">
            <label>Y-skala ({calibration.scaleY.toFixed(2)})</label>
            <input
              type="number"
              step={0.01}
              min={0.5}
              max={1.5}
              value={calibration.scaleY}
              onChange={(e) => onUpdateCalibration({ scaleY: Number(e.target.value) || 1 })}
            />
          </div>
        </div>

        <div className="row-between">
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={calibration.flipX}
              onChange={(e) => onUpdateCalibration({ flipX: e.target.checked })}
            />
            Spejl vandret
          </label>
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={calibration.flipY}
              onChange={(e) => onUpdateCalibration({ flipY: e.target.checked })}
            />
            Spejl lodret
          </label>
        </div>
      </div>
    </>
  );
};
