import React, { useEffect, useRef, useState } from 'react';
import { Code, Copy, Download, Pause, Play, RotateCcw, X } from 'lucide-react';
import { GcodeResult } from '../geometry';

interface Props {
  result: GcodeResult;
  bedWidth: number;
  bedHeight: number;
  onClose: () => void;
  onDownload: () => void;
  onRunOnLaser: () => void;
}

export const PreviewModal: React.FC<Props> = ({
  result,
  bedWidth,
  bedHeight,
  onClose,
  onDownload,
  onRunOnLaser,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showTravel, setShowTravel] = useState(true);
  const [step, setStep] = useState(result.segments.length);
  const [playing, setPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(5);
  const [showGcode, setShowGcode] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setStep((cur) => {
        if (cur >= result.segments.length) {
          setPlaying(false);
          return result.segments.length;
        }
        return Math.min(result.segments.length, cur + Math.max(1, Math.round(playSpeed * 3)));
      });
    }, 30);
    return () => window.clearInterval(id);
  }, [playing, playSpeed, result.segments.length]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#090c11';
    ctx.fillRect(0, 0, w, h);

    const pad = 20;
    const scale = Math.min((w - pad * 2) / bedWidth, (h - pad * 2) / bedHeight);
    const ox = (w - bedWidth * scale) / 2;
    const oy = (h - bedHeight * scale) / 2;

    ctx.fillStyle = '#11161f';
    ctx.fillRect(ox, oy, bedWidth * scale, bedHeight * scale);
    ctx.strokeStyle = '#334155';
    ctx.strokeRect(ox, oy, bedWidth * scale, bedHeight * scale);

    const limit = Math.min(step, result.segments.length);
    for (let i = 0; i < limit; i++) {
      const seg = result.segments[i];
      if (!seg.cut && !showTravel) continue;
      ctx.beginPath();
      ctx.moveTo(ox + seg.from.x * scale, oy + seg.from.y * scale);
      ctx.lineTo(ox + seg.to.x * scale, oy + seg.to.y * scale);
      if (seg.cut) {
        ctx.strokeStyle = seg.color;
        ctx.lineWidth = 1.6;
      } else {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
        ctx.lineWidth = 0.8;
      }
      ctx.stroke();
    }

    if (limit > 0) {
      const last = result.segments[limit - 1].to;
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(ox + last.x * scale, oy + last.y * scale, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [result, step, showTravel, bedWidth, bedHeight]);

  const mins = Math.floor(result.estimatedSeconds / 60);
  const secs = Math.round(result.estimatedSeconds % 60);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Forhåndsvisning &amp; Laser-simulering</span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <canvas
            ref={canvasRef}
            width={860}
            height={460}
            style={{ width: '100%', height: 'auto', borderRadius: 8, border: '1px solid var(--border)' }}
          />

          <div className="row-between">
            <div className="row" style={{ gap: 14, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              <span>Estimeret tid: <strong>{mins}m {secs}s</strong></span>
              <span>Skæring: <strong>{(result.cutDistanceMm / 1000).toFixed(2)} m</strong></span>
              <span>Tomgang: <strong>{(result.travelDistanceMm / 1000).toFixed(2)} m</strong></span>
            </div>
            <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={showTravel}
                onChange={(e) => setShowTravel(e.target.checked)}
              />
              Vis travers-linjer (rød)
            </label>
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn"
              onClick={() => {
                if (step >= result.segments.length) setStep(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause' : 'Afspil'}
            </button>
            <button
              className="btn btn-icon"
              onClick={() => {
                setPlaying(false);
                setStep(0);
              }}
              title="Start forfra"
            >
              <RotateCcw size={13} />
            </button>
            <select
              value={playSpeed}
              onChange={(e) => setPlaySpeed(Number(e.target.value))}
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                color: 'var(--text)',
                borderRadius: 5,
                padding: '4px 6px',
                fontSize: 11,
              }}
            >
              <option value={1}>1×</option>
              <option value={5}>5×</option>
              <option value={20}>20×</option>
            </select>
            <input
              type="range"
              min={0}
              max={result.segments.length}
              value={step}
              onChange={(e) => {
                setPlaying(false);
                setStep(Number(e.target.value));
              }}
              style={{ flex: 1 }}
            />
          </div>

          {showGcode && (
            <textarea
              readOnly
              rows={9}
              value={result.gcode}
              style={{
                width: '100%',
                background: '#080a0f',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 8,
                color: '#86efac',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                userSelect: 'text',
              }}
            />
          )}

          <div className="row-between">
            <div className="row">
              <button className="btn" onClick={onDownload}>
                <Download size={14} /> Gem .gcode
              </button>
              <button className="btn" onClick={() => setShowGcode((v) => !v)}>
                <Code size={14} /> {showGcode ? 'Skjul G-code' : 'Inspicér G-code'}
              </button>
              {showGcode && (
                <button
                  className="btn btn-ghost"
                  onClick={() => navigator.clipboard?.writeText(result.gcode)}
                  title="Kopiér G-code"
                >
                  <Copy size={13} /> Kopiér
                </button>
              )}
            </div>
            <div className="row">
              <button className="btn" onClick={onClose}>Luk</button>
              <button className="btn btn-primary" onClick={onRunOnLaser}>
                <Play size={14} /> Kør på laser nu
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
