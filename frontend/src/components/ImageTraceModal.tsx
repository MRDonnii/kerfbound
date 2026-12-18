import React, { useEffect, useRef, useState } from 'react';
import { Spline, X } from 'lucide-react';
import { ImageShape, PathShape } from '../types';
import { loadImageAsync, traceImageToContours } from '../imaging';
import { uid } from '../geometry';

interface Props {
  image: ImageShape;
  layerId: number;
  onAccept: (paths: PathShape[], removeOriginal: boolean) => void;
  onClose: () => void;
}

export const ImageTraceModal: React.FC<Props> = ({ image, layerId, onAccept, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [threshold, setThreshold] = useState(140);
  const [smoothness, setSmoothness] = useState(0.5);
  const [invert, setInvert] = useState(false);
  const [removeOriginal, setRemoveOriginal] = useState(false);
  const [contours, setContours] = useState<{ x: number; y: number }[][]>([]);

  useEffect(() => {
    let alive = true;
    loadImageAsync(image.dataUrl).then((img) => {
      if (!alive) return;
      const found = traceImageToContours(
        img,
        image.x,
        image.y,
        image.width,
        image.height,
        threshold,
        invert,
        smoothness
      );
      setContours(found);

      const c = canvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#0a0d12';
      ctx.fillRect(0, 0, c.width, c.height);

      const scale = Math.min((c.width - 24) / image.width, (c.height - 24) / image.height);
      const ox = (c.width - image.width * scale) / 2;
      const oy = (c.height - image.height * scale) / 2;

      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.drawImage(img, ox, oy, image.width * scale, image.height * scale);
      ctx.restore();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      for (const poly of found) {
        ctx.beginPath();
        poly.forEach((p, idx) => {
          const sx = ox + (p.x - image.x) * scale;
          const sy = oy + (p.y - image.y) * scale;
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        ctx.stroke();
      }
    });
    return () => {
      alive = false;
    };
  }, [image, threshold, smoothness, invert]);

  const handleApply = () => {
    const paths: PathShape[] = contours.map((pts, idx) => ({
      id: uid(),
      name: `${image.name} · Kontur ${idx + 1}`,
      kind: 'path',
      layerId,
      rotation: 0,
      points: pts,
      closed: true,
    }));
    onAccept(paths, removeOriginal);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(700px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Spline size={16} color="var(--accent)" />
            Image Trace · Spor billede til vektor
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <canvas
            ref={canvasRef}
            width={640}
            height={360}
            style={{ width: '100%', height: 'auto', borderRadius: 8, border: '1px solid var(--border)' }}
          />

          <div className="form-grid">
            <div className="field">
              <label>Tærskel (Threshold): {threshold}</label>
              <input
                type="range"
                min={10}
                max={245}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label>Udglatning (mm): {smoothness.toFixed(2)}</label>
              <input
                type="range"
                min={0.1}
                max={3.0}
                step={0.1}
                value={smoothness}
                onChange={(e) => setSmoothness(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="row-between">
            <div className="row" style={{ gap: 14 }}>
              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} />
                Inverter lys/mørk
              </label>
              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={removeOriginal}
                  onChange={(e) => setRemoveOriginal(e.target.checked)}
                />
                Slet originalt billede bagefter
              </label>
            </div>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>
              Fundet: <strong>{contours.length}</strong> vektor-konturer
            </span>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={onClose}>Annuller</button>
            <button className="btn btn-primary" disabled={contours.length === 0} onClick={handleApply}>
              <Spline size={14} /> Indsæt {contours.length} vektorer
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
