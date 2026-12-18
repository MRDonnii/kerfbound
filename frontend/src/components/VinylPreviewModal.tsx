import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Code, Copy, Download, Pause, Play, RotateCcw, Scissors, X } from 'lucide-react';
import { VinylPreviewResult, generateVinylHpgl } from '../geometry';

interface Props {
  result: VinylPreviewResult;
  rollWidthMm: number;
  onClose: () => void;
  onSendToQueue: () => void;
}

export const VinylPreviewModal: React.FC<Props> = ({
  result,
  rollWidthMm,
  onClose,
  onSendToQueue,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showTravel, setShowTravel] = useState(true);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(2);
  const [showHpgl, setShowHpgl] = useState(false);

  const hpglText = useMemo(
    () => (showHpgl ? generateVinylHpgl(result) : ''),
    [showHpgl, result]
  );

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setStep((cur) => {
        if (cur >= result.segments.length) {
          setPlaying(false);
          return result.segments.length;
        }
        return Math.min(result.segments.length, cur + Math.max(1, Math.round(speed * 2)));
      });
    }, 30);
    return () => window.clearInterval(id);
  }, [playing, speed, result.segments.length]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#090c11';
    ctx.fillRect(0, 0, w, h);

    const pad = 28;
    const viewW = Math.max(result.widthMm, rollWidthMm * 0.4, 20);
    const viewH = Math.max(result.heightMm, 20);
    const scale = Math.min((w - pad * 2) / viewW, (h - pad * 2) / viewH);
    const ox = (w - result.widthMm * scale) / 2;
    const oy = (h - result.heightMm * scale) / 2;

    // Foil backing area
    ctx.fillStyle = '#0e171c';
    ctx.fillRect(ox, oy, result.widthMm * scale, result.heightMm * scale);
    ctx.strokeStyle = 'rgba(6, 182, 212, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, result.widthMm * scale, result.heightMm * scale);

    // Faint full design outline underneath so user sees upcoming cuts
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const seg of result.segments) {
      if (!seg.cut) continue;
      ctx.beginPath();
      ctx.moveTo(ox + seg.from.x * scale, oy + seg.from.y * scale);
      ctx.lineTo(ox + seg.to.x * scale, oy + seg.to.y * scale);
      ctx.stroke();
    }

    // Active cut sequence up to current step
    const limit = Math.min(step, result.segments.length);
    for (let i = 0; i < limit; i++) {
      const seg = result.segments[i];
      if (!seg.cut && !showTravel) continue;
      ctx.beginPath();
      ctx.moveTo(ox + seg.from.x * scale, oy + seg.from.y * scale);
      ctx.lineTo(ox + seg.to.x * scale, oy + seg.to.y * scale);
      if (seg.kind === 'contour') {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([]);
      } else if (seg.kind === 'weed-box') {
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([]);
      } else if (seg.kind === 'weed-line') {
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
      } else {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Live knife head marker
    if (limit > 0) {
      const curSeg = result.segments[limit - 1];
      const kx = ox + curSeg.to.x * scale;
      const ky = oy + curSeg.to.y * scale;
      ctx.strokeStyle = curSeg.cut ? '#38bdf8' : '#ef4444';
      ctx.fillStyle = curSeg.cut ? '#38bdf8' : '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(kx, ky, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(kx - 11, ky);
      ctx.lineTo(kx + 11, ky);
      ctx.moveTo(kx, ky - 11);
      ctx.lineTo(kx, ky + 11);
      ctx.stroke();
    }
  }, [result, step, showTravel, rollWidthMm]);

  const mins = Math.floor(result.estimatedSeconds / 60);
  const secs = Math.round(result.estimatedSeconds % 60);
  const pct = result.segments.length > 0 ? Math.round((step / result.segments.length) * 100) : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Scissors size={16} color="var(--accent)" />
            Vinyl-forhåndsvisning · Megacut skæresekvens ({pct}%)
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <canvas
            ref={canvasRef}
            width={860}
            height={440}
            style={{ width: '100%', height: 'auto', borderRadius: 8, border: '1px solid var(--border)' }}
          />

          <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 14, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              <span>Tid: <strong>{mins}m {secs}s</strong></span>
              <span>Skæring: <strong>{(result.cutDistanceMm / 1000).toFixed(2)} m</strong></span>
              <span>Knivløft: <strong>{result.penLifts}</strong></span>
              <span>Folie: <strong>{(result.widthMm / 10).toFixed(1)} × {(result.heightMm / 10).toFixed(1)} cm</strong></span>
            </div>
            <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={showTravel}
                onChange={(e) => setShowTravel(e.target.checked)}
              />
              Vis knivløft / tomgang (rød)
            </label>
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn btn-primary"
              onClick={() => {
                if (step >= result.segments.length) setStep(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause' : 'Start simulering'}
            </button>
            <button
              className="btn btn-icon"
              onClick={() => {
                setStep(0);
                setPlaying(true);
              }}
              title="Kør forfra"
            >
              <RotateCcw size={13} />
            </button>
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              title="Simuleringshastighed"
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                color: 'var(--text)',
                borderRadius: 6,
                padding: '5px 8px',
                fontSize: 12,
                fontFamily: 'var(--font-mono)',
              }}
            >
              <option value={0.5}>0.5× (Langsom)</option>
              <option value={1}>1× (Normal)</option>
              <option value={2}>2× (Hurtig)</option>
              <option value={5}>5×</option>
              <option value={15}>15×</option>
              <option value={40}>40× (Turbo)</option>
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

          {showHpgl && (
            <textarea
              readOnly
              rows={8}
              value={hpglText}
              style={{
                width: '100%',
                background: '#080a0f',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 8,
                color: '#67e8f9',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                userSelect: 'text',
              }}
            />
          )}

          <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 12, fontSize: 11, color: 'var(--text-muted)' }}>
              <span><span style={{ color: '#38bdf8' }}>■</span> Kontur</span>
              <span><span style={{ color: '#22c55e' }}>■</span> Afpilningsramme</span>
              <span><span style={{ color: '#facc15' }}>■</span> Weeding-linje</span>
              <span><span style={{ color: '#ef4444' }}>┄</span> Knivløft</span>
            </div>
            <div className="row">
              <button className="btn" onClick={() => setShowHpgl((v) => !v)}>
                <Code size={13} /> {showHpgl ? 'Skjul HPGL' : 'Inspicér HPGL'}
              </button>
              {showHpgl && (
                <>
                  <button
                    className="btn btn-ghost btn-icon"
                    title="Kopiér HPGL"
                    onClick={() => navigator.clipboard?.writeText(hpglText)}
                  >
                    <Copy size={13} />
                  </button>
                  <button
                    className="btn btn-ghost btn-icon"
                    title="Download .hpgl fil"
                    onClick={() => {
                      const blob = new Blob([hpglText], { type: 'text/plain' });
                      const a = document.createElement('a');
                      a.href = URL.createObjectURL(blob);
                      a.download = 'megacut-job.hpgl';
                      a.click();
                      URL.revokeObjectURL(a.href);
                    }}
                  >
                    <Download size={13} />
                  </button>
                </>
              )}
              <button className="btn" onClick={onClose}>Luk</button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  onClose();
                  onSendToQueue();
                }}
              >
                <Scissors size={14} /> Læg i Megacut skærekø
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
