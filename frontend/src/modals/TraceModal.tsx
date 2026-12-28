import { useEffect, useMemo, useRef, useState } from 'react';
import { loadImageAsync } from '../imaging';
import { insert, selectedShapes } from '../state/actions';
import { useWork } from '../state/doc';
import { chooseFiles, openFiles } from '../state/files';
import { useUi } from '../state/ui';
import { PixelBuffer, traceBitmap, tracedShapes, traceSize } from '../trace';
import { ImageShape, Point } from '../types';
import { Button, Empty, Field, formatNumber, Modal, Notice, Switch } from '../ui';
import './modals-cam.css';

function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  return {
    canvas: cs.getPropertyValue('--canvas').trim() || '#0e110f',
    accent: cs.getPropertyValue('--accent').trim() || '#ff9257',
  };
}

export const TraceModal: React.FC<{ detail?: string; onClose: () => void }> = ({ detail, onClose }) => {
  const shapes = useWork((w) => w.shapes);
  const selectedIds = useWork((w) => w.selected);
  const activeLayer = useWork((w) => w.activeLayer);
  const layers = useWork((w) => w.layers);
  const shownTheme = useUi((s) => s.shownTheme);

  const [pickedId, setPickedId] = useState<string | null>(detail ?? null);
  const allImages = useMemo(() => shapes.filter((s): s is ImageShape => s.kind === 'image'), [shapes]);
  const target: ImageShape | null = useMemo(() => {
    if (pickedId) {
      const hit = allImages.find((img) => img.id === pickedId);
      if (hit) return hit;
    }
    const sel = selectedShapes().find((s): s is ImageShape => s.kind === 'image');
    return sel ?? (allImages.length === 1 ? allImages[0] : null);
  }, [pickedId, allImages, shapes, selectedIds]);

  const [threshold, setThreshold] = useState(140);
  const [dustPx, setDustPx] = useState(8);
  const [smoothness, setSmoothness] = useState(0.4);
  const [invert, setInvert] = useState(false);
  const [removeOriginal, setRemoveOriginal] = useState(false);

  const [source, setSource] = useState<{ img: HTMLImageElement; pixels: PixelBuffer } | null>(null);
  const [contours, setContours] = useState<Point[][]>([]);
  const [tracing, setTracing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [canvasSize, setCanvasSize] = useState({ width: 640, height: 400, dpr: window.devicePixelRatio || 1 });
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setCanvasSize({ width: Math.round(r.width), height: Math.round(r.height), dpr: Math.min(2, window.devicePixelRatio || 1) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [target?.id, source !== null]);

  useEffect(() => {
    if (!target) {
      setSource(null);
      setContours([]);
      return;
    }
    let alive = true;
    setError(null);
    setSource(null);
    loadImageAsync(target.dataUrl)
      .then((img) => {
        if (!alive) return;
        const size = traceSize(img.naturalWidth, img.naturalHeight);
        const off = document.createElement('canvas');
        off.width = size.width;
        off.height = size.height;
        const ctx = off.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Kunne ikke læse billedets punkter.');
        ctx.drawImage(img, 0, 0, size.width, size.height);
        const pixels: PixelBuffer = {
          width: size.width,
          height: size.height,
          data: ctx.getImageData(0, 0, size.width, size.height).data,
        };
        setSource({ img, pixels });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Billedet kunne ikke læses.');
      });
    return () => { alive = false; };
  }, [target?.id, target?.dataUrl]);

  // Debounced fuldopløsnings-sporing
  useEffect(() => {
    if (!target || !source) return;
    setTracing(true);
    const timer = window.setTimeout(() => {
      try {
        const pxAreaMm2 = (target.width * target.height) / Math.max(1, source.pixels.width * source.pixels.height);
        const found = traceBitmap(
          source.pixels,
          { x: target.x, y: target.y, width: target.width, height: target.height },
          {
            threshold,
            invert,
            smoothness,
            minAreaMm2: Math.max(0.01, dustPx * pxAreaMm2),
          }
        );
        setContours(found);
        setError(null);
      } catch (err) {
        setContours([]);
        setError(err instanceof Error ? err.message : 'Billedet kunne ikke spores.');
      } finally {
        setTracing(false);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [target, source, threshold, dustPx, smoothness, invert]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !target || !source) return;
    const { width: w, height: h, dpr } = canvasSize;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const theme = readTheme();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.canvas;
    ctx.fillRect(0, 0, w, h);

    const pad = 16;
    const scale = Math.min((w - pad * 2) / Math.max(1, target.width), (h - pad * 2) / Math.max(1, target.height));
    const ox = (w - target.width * scale) / 2;
    const oy = (h - target.height * scale) / 2;

    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.drawImage(source.img, ox, oy, target.width * scale, target.height * scale);
    ctx.restore();

    ctx.beginPath();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5;
    for (const poly of contours) {
      for (let i = 0; i < poly.length; i++) {
        const sx = ox + (poly[i].x - target.x) * scale;
        const sy = oy + (poly[i].y - target.y) * scale;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
    }
    ctx.stroke();
  }, [target, source, contours, shownTheme, canvasSize]);

  const handleApply = () => {
    if (!target || contours.length === 0) return;
    insert({
      shapes: tracedShapes(contours, activeLayer, target.name),
      removeIds: removeOriginal ? [target.id] : [],
    });
    onClose();
  };

  if (!target) {
    return (
      <Modal title="Spor billede til streger" size="md" onClose={onClose} footer={<Button onClick={onClose}>Luk</Button>}>
        {allImages.length > 0 ? (
          <div className="stack">
            <p className="muted">Vælg hvilket billede på tegnefladen der skal laves om til streger:</p>
            <ul className="list">
              {allImages.map((img) => (
                <li key={img.id} className="list-row">
                  <div className="list-main">
                    <span className="ellipsis">{img.name}</span>
                    <small>{formatNumber(img.width, 1)} × {formatNumber(img.height, 1)} mm</small>
                  </div>
                  <Button size="sm" onClick={() => setPickedId(img.id)}>Vælg</Button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Empty
            title="Intet billede valgt"
            action={(
              <Button variant="primary" onClick={() => chooseFiles('image/*', (f) => { void openFiles(f); onClose(); }, false)}>
                Vælg billede …
              </Button>
            )}
          >
            Læg et billede på tegnefladen, eller vælg en billedfil fra din enhed.
          </Empty>
        )}
      </Modal>
    );
  }

  const layerLabel = layers[activeLayer]?.code ?? `Lag ${activeLayer}`;

  return (
    <Modal
      title={`Spor billede: ${target.name}`}
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <span className="push cam-meta-note num-text">
            {tracing ? 'Sporer …' : `${formatNumber(contours.length, 0)} streger fundet · lægges på ${layerLabel}`}
          </span>
          <Button onClick={onClose}>Luk</Button>
          <Button variant="primary" disabled={tracing || contours.length === 0} onClick={handleApply}>
            Indsæt {formatNumber(contours.length, 0)} streger
          </Button>
        </>
      )}
    >
      <div className="stack">
        {error && <Notice tone="error">{error}</Notice>}

        <div className="cam-canvas-wrap">
          <canvas ref={canvasRef} className="cam-canvas-trace" aria-label="Forhåndsvisning af sporede streger" />
          {!source && !error && (
            <div className="cam-canvas-overlay">
              <span className="spinner" aria-hidden />
              <span>Indlæser billede i fuld opløsning …</span>
            </div>
          )}
        </div>

        <div className="grid-3">
          <Field label={`Grænse (sort/hvid): ${formatNumber(threshold, 0)}`}>
            {({ id }) => (
              <input
                id={id}
                type="range"
                min={5}
                max={250}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
              />
            )}
          </Field>
          <Field label={`Fjern støv: ${formatNumber(dustPx, 0)} px`}>
            {({ id }) => (
              <input
                id={id}
                type="range"
                min={0}
                max={200}
                step={2}
                value={dustPx}
                onChange={(e) => setDustPx(Number(e.target.value))}
              />
            )}
          </Field>
          <Field label={`Udglatning: ${formatNumber(smoothness, 2)} mm`}>
            {({ id }) => (
              <input
                id={id}
                type="range"
                min={0.05}
                max={3}
                step={0.05}
                value={smoothness}
                onChange={(e) => setSmoothness(Number(e.target.value))}
              />
            )}
          </Field>
        </div>

        <div className="grid-2">
          <Switch
            checked={invert}
            onChange={setInvert}
            label="Invertér lys og mørke"
            hint="Spor lyse områder i stedet for mørke."
          />
          <Switch
            checked={removeOriginal}
            onChange={setRemoveOriginal}
            label="Fjern billedet bagefter"
          />
        </div>
      </div>
    </Modal>
  );
};
