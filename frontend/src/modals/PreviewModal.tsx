import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CircleAlert, CircleCheck, Copy, Download, Pause, Play, RotateCcw, TriangleAlert,
} from 'lucide-react';
import { api } from '../api';
import { buildVinylDesign, VinylBuildResult, VinylBuiltJob, VinylPreviewSegment } from '../geometry/vinylCam';
import { edit, updateVinyl, useMode, useWork, work } from '../state/doc';
import { download, fileName } from '../state/files';
import { downloadGcode, frameLaser, LaserPlan, notReadyReason, planLaserJob, startLaserJob } from '../state/jobs';
import { homeLaser, laserPhase, pokeRefresh, unlockLaser, useMachine } from '../state/machine';
import { notify, notifyError, useUi } from '../state/ui';
import { OriginAnchor, StartFrom } from '../types';
import {
  Button, copyText, formatDuration, formatNumber, IconButton, Modal, Notice, Section, Segmented,
} from '../ui';
import './modals-cam.css';

type Props = { detail?: string; onClose: () => void };
type SpeedMult = '1' | '10' | '50';

const SPEED_OPTIONS = [
  { value: '1', label: '1×' },
  { value: '10', label: '10×' },
  { value: '50', label: '50×' },
] as const;

const PREVIEW_CHAR_LIMIT = 120_000;
const VINYL_METERS_KEY = 'kerfbound.vinylMeters';
const HPGL_UNITS_PER_MM = 40;

const ANCHOR_TEXT: Record<OriginAnchor, string> = {
  tl: 'øverst til venstre',
  tc: 'øverst i midten',
  tr: 'øverst til højre',
  ml: 'midt til venstre',
  mc: 'i midten',
  mr: 'midt til højre',
  bl: 'nederst til venstre',
  bc: 'nederst i midten',
  br: 'nederst til højre',
};

const START_FROM_TEXT = (from: StartFrom, anchor: OriginAnchor) =>
  from === 'absolute'
    ? 'Maskinnulpunkt (0, 0)'
    : from === 'current'
      ? `Hovedets sted (${ANCHOR_TEXT[anchor]})`
      : `Eget nulpunkt (${ANCHOR_TEXT[anchor]})`;

function previewSlice(text: string): { shown: string; truncated: boolean } {
  if (text.length <= PREVIEW_CHAR_LIMIT) return { shown: text, truncated: false };
  return { shown: text.slice(0, PREVIEW_CHAR_LIMIT), truncated: true };
}

function readThemePalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    canvas: v('--canvas', '#0e110f'),
    bed: v('--bed', '#191d1b'),
    bedLine: v('--bed-line', '#242a27'),
    bedLineStrong: v('--bed-line-strong', '#333b36'),
    text2: v('--text-2', '#b9c0ba'),
    text3: v('--text-3', '#939b95'),
    accent: v('--accent', '#ff9257'),
    laser: v('--laser', '#ff9257'),
    vinyl: v('--vinyl', '#5cccbd'),
    ok: v('--ok', '#93d17e'),
    warn: v('--warn', '#f0c24e'),
    error: v('--error', '#ff9d94'),
  };
}

function useCanvasSize(ref: React.RefObject<HTMLCanvasElement | null>) {
  const [size, setSize] = useState({ width: 860, height: 484, dpr: window.devicePixelRatio || 1 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setSize({ width: Math.round(r.width), height: Math.round(r.height), dpr: Math.min(2, window.devicePixelRatio || 1) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function findTimeStep(cumulative: Float32Array, targetTime: number): number {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumulative[mid] <= targetTime) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

interface CheckRow {
  key: string;
  tone: 'ok' | 'warn' | 'error';
  title: string;
  detail?: string;
  action?: { label: string; busy?: boolean; disabled?: boolean; onClick: () => void };
}

const CheckIcon = ({ tone }: { tone: CheckRow['tone'] }) =>
  tone === 'ok'
    ? <CircleCheck size={16} className="ok" aria-hidden />
    : tone === 'error'
      ? <CircleAlert size={16} className="error" aria-hidden />
      : <TriangleAlert size={16} className="warn" aria-hidden />;

const copyWithToast = async (text: string, label: string) => {
  const ok = await copyText(text);
  notify(ok ? `${label} er kopieret.` : `Kunne ikke kopiere ${label.toLowerCase()}.`, ok ? 'ok' : 'error');
};

export const PreviewModal: React.FC<Props> = ({ onClose }) => {
  const mode = useMode();
  return mode === 'vinyl' ? <VinylPreview onClose={onClose} /> : <LaserPreview onClose={onClose} />;
};

/* ---------- Laser-forhåndsvisning ---------- */

const LaserPreview: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const shapes = useWork((w) => w.shapes);
  const layers = useWork((w) => w.layers);
  const laserOptions = useWork((w) => w.laserOptions);
  const selected = useWork((w) => w.selected);
  const laser = useMachine((s) => s.laser);
  const reachable = useMachine((s) => s.reachable);
  const stopping = useMachine((s) => s.stopping);
  const busy = useMachine((s) => s.busy);
  const shownTheme = useUi((s) => s.shownTheme);

  const [plan, setPlan] = useState<LaserPlan | null>(null);
  const [planning, setPlanning] = useState(true);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planNonce, setPlanNonce] = useState(0);

  const [showTravel, setShowTravel] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speedMult, setSpeedMult] = useState<SpeedMult>('10');
  const [step, setStep] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasSize = useCanvasSize(canvasRef);
  const simTimeRef = useRef(0);

  const workOffsetKey = laser?.work_offset ? `${laser.work_offset[0]},${laser.work_offset[1]}` : '';
  const posKey = laserOptions.startFrom === 'current' && laser?.position?.machine
    ? `${laser.position.machine[0].toFixed(2)},${laser.position.machine[1].toFixed(2)}`
    : '';
  const setupKey = [
    laser?.homed ? 1 : 0,
    laser?.profile?.read_at ?? 0,
    laser?.profile?.settings?.['30'] ?? 0,
    laser?.profile?.settings?.['130'] ?? 0,
    laser?.profile?.settings?.['131'] ?? 0,
    workOffsetKey,
    posKey,
  ].join('|');

  useEffect(() => {
    const ctl = new AbortController();
    setPlanning(true);
    setPlanError(null);
    setPlaying(false);
    planLaserJob(ctl.signal)
      .then((next) => {
        if (ctl.signal.aborted) return;
        setPlan(next);
        setStep(next.result.segments.count);
        setPlanning(false);
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted) return;
        setPlan(null);
        setPlanError(err instanceof Error ? err.message : 'Jobbet kunne ikke beregnes.');
        setPlanning(false);
      });
    return () => ctl.abort();
  }, [shapes, layers, laserOptions, selected, setupKey, planNonce]);

  const timeline = useMemo(() => {
    const segs = plan?.result.segments;
    if (!segs || segs.count === 0) return { cumulative: new Float32Array([0]), totalTime: 0 };
    const cumulative = new Float32Array(segs.count + 1);
    const rapidMmSec = Math.max(10, (plan?.options.rapidMmMin ?? 6000) / 60);
    let t = 0;
    for (let i = 0; i < segs.count; i++) {
      const k = i * 4;
      const d = Math.hypot(segs.xy[k + 2] - segs.xy[k], segs.xy[k + 3] - segs.xy[k + 1]);
      const mmSec = segs.power[i] > 0 ? Math.max(1, segs.speed[i] / 60) : rapidMmSec;
      t += d / mmSec;
      cumulative[i + 1] = t;
    }
    return { cumulative, totalTime: t };
  }, [plan]);

  useEffect(() => {
    simTimeRef.current = timeline.cumulative[Math.min(step, timeline.cumulative.length - 1)] ?? 0;
  }, [step, timeline]);

  useEffect(() => {
    if (!playing || !plan || plan.result.segments.count === 0) return;
    const count = plan.result.segments.count;
    const mult = Number(speedMult);
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (timeline.totalTime <= 0.001) {
        setStep(count);
        setPlaying(false);
        return;
      }
      const nextTime = Math.min(timeline.totalTime, simTimeRef.current + dt * mult);
      simTimeRef.current = nextTime;
      const nextStep = findTimeStep(timeline.cumulative, nextTime);
      setStep(nextStep);
      if (nextTime >= timeline.totalTime || nextStep >= count) {
        setStep(count);
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, plan, speedMult, timeline]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h, dpr } = canvasSize;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pal = readThemePalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.canvas;
    ctx.fillRect(0, 0, w, h);

    const bedW = plan?.options.bedWidth ?? laserOptions.bedWidth;
    const bedH = plan?.options.bedHeight ?? laserOptions.bedHeight;
    const pad = 20;
    const scale = Math.min((w - pad * 2) / Math.max(1, bedW), (h - pad * 2) / Math.max(1, bedH));
    const ox = (w - bedW * scale) / 2;
    const oy = (h - bedH * scale) / 2;

    // Laserbord og 50 mm gitter
    ctx.fillStyle = pal.bed;
    ctx.fillRect(ox, oy, bedW * scale, bedH * scale);
    ctx.beginPath();
    ctx.strokeStyle = pal.bedLine;
    ctx.lineWidth = 1;
    const grid = bedW > 600 ? 100 : 50;
    for (let x = grid; x < bedW; x += grid) {
      const sx = ox + x * scale;
      ctx.moveTo(sx, oy);
      ctx.lineTo(sx, oy + bedH * scale);
    }
    for (let y = grid; y < bedH; y += grid) {
      const sy = oy + y * scale;
      ctx.moveTo(ox, sy);
      ctx.lineTo(ox + bedW * scale, sy);
    }
    ctx.stroke();
    ctx.strokeStyle = pal.bedLineStrong;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(ox, oy, bedW * scale, bedH * scale);

    if (!plan) return;
    const segs = plan.result.segments;
    const ops = plan.result.ops;
    const limit = Math.min(step, segs.count);

    // Svag baggrund af kommende brændebaner under afspilning
    if (limit < segs.count && segs.count > 0) {
      ctx.beginPath();
      ctx.strokeStyle = pal.bedLineStrong;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      for (let i = limit; i < segs.count; i++) {
        if (segs.power[i] <= 0) continue;
        const k = i * 4;
        ctx.moveTo(ox + segs.xy[k] * scale, oy + segs.xy[k + 1] * scale);
        ctx.lineTo(ox + segs.xy[k + 2] * scale, oy + segs.xy[k + 3] * scale);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Hurtigbevægelser (G0) i diskret stiplet streg
    if (showTravel && limit > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = pal.text3;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 0.9;
      ctx.setLineDash([4, 4]);
      for (let i = 0; i < limit; i++) {
        if (segs.power[i] > 0) continue;
        const k = i * 4;
        ctx.moveTo(ox + segs.xy[k] * scale, oy + segs.xy[k + 1] * scale);
        ctx.lineTo(ox + segs.xy[k + 2] * scale, oy + segs.xy[k + 3] * scale);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Brændebaner samlet efter farve og effekttrin for hurtig tegning
    let curKey = '';
    let pathOpen = false;
    const flush = () => {
      if (pathOpen) {
        ctx.stroke();
        pathOpen = false;
      }
    };
    ctx.lineWidth = 1.45;
    for (let i = 0; i < limit; i++) {
      const pwr = segs.power[i];
      if (pwr <= 0) continue;
      const color = ops[segs.op[i]]?.color ?? pal.laser;
      const bucket = Math.max(1, Math.min(5, Math.ceil(pwr / 20)));
      const key = `${color}|${bucket}`;
      if (key !== curKey) {
        flush();
        curKey = key;
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.35 + (bucket / 5) * 0.65;
        pathOpen = true;
      }
      const k = i * 4;
      ctx.moveTo(ox + segs.xy[k] * scale, oy + segs.xy[k + 1] * scale);
      ctx.lineTo(ox + segs.xy[k + 2] * scale, oy + segs.xy[k + 3] * scale);
    }
    flush();
    ctx.globalAlpha = 1;

    // Startpunkt-markering
    const originX = ox + plan.result.origin.x * scale;
    const originY = oy + plan.result.origin.y * scale;
    ctx.strokeStyle = pal.ok;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(originX, originY, 4.5, 0, Math.PI * 2);
    ctx.stroke();

    // Laserhovedets nuværende position
    if (limit > 0) {
      const k = (limit - 1) * 4;
      const hx = ox + segs.xy[k + 2] * scale;
      const hy = oy + segs.xy[k + 3] * scale;
      ctx.strokeStyle = pal.laser;
      ctx.fillStyle = pal.laser;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(hx - 10, hy);
      ctx.lineTo(hx + 10, hy);
      ctx.moveTo(hx, hy - 10);
      ctx.lineTo(hx, hy + 10);
      ctx.stroke();
    }
  }, [plan, step, showTravel, canvasSize, laserOptions.bedWidth, laserOptions.bedHeight, shownTheme]);

  const cutLayersMissing = useMemo(() => {
    const activeShapes = shapes.filter((s) => !s.hidden);
    const usedIds = Array.from(new Set(activeShapes.map((s) => s.layerId)));
    const cutLayers = usedIds
      .map((id) => layers[id])
      .filter((l): l is NonNullable<typeof l> => Boolean(l && l.output && !l.isTool && l.mode === 'line' && l.power >= 65));
    return {
      airIds: cutLayers.filter((l) => !l.airAssist).map((l) => l.id),
      tabIds: cutLayers.filter((l) => !l.tabsEnabled).map((l) => l.id),
    };
  }, [shapes, layers]);

  const enableLayerFlag = useCallback((ids: number[], field: 'airAssist' | 'tabsEnabled', label: string) => {
    const cur = work().layers;
    const next = { ...cur };
    for (const id of ids) {
      if (next[id]) next[id] = { ...next[id], [field]: true };
    }
    edit({ layers: next });
    notify(label);
  }, []);

  const phase = laserPhase({ laser, reachable, stopping });
  const readyReason = useMemo(() => notReadyReason(), [laser, reachable, stopping, busy]);

  const checks = useMemo<CheckRow[]>(() => {
    const rows: CheckRow[] = [];
    if (readyReason) {
      let action: CheckRow['action'];
      if (phase === 'alarm') {
        action = {
          label: 'Lås laseren op',
          busy: busy === 'unlock',
          disabled: Boolean(busy),
          onClick: () => void unlockLaser(),
        };
      } else if (phase === 'unhomed' || phase === 'unread') {
        action = {
          label: 'Kør laseren hjem',
          busy: busy === 'home',
          disabled: Boolean(busy),
          onClick: () => void homeLaser(),
        };
      }
      rows.push({
        key: 'machine',
        tone: phase === 'alarm' || phase === 'offline' ? 'error' : 'warn',
        title: readyReason,
        action,
      });
    } else {
      rows.push({ key: 'machine', tone: 'ok', title: 'Laseren er klar til start.' });
    }

    if (cutLayersMissing.airIds.length > 0) {
      rows.push({
        key: 'air',
        tone: 'warn',
        title: 'Luft mangler på mindst ét skærelag',
        detail: 'Luft dæmper røg, sode og risiko for flammer under skæring.',
        action: {
          label: 'Slå luft til',
          onClick: () => enableLayerFlag(cutLayersMissing.airIds, 'airAssist', 'Luft er slået til på skærelag.'),
        },
      });
    }

    if (cutLayersMissing.tabIds.length > 0) {
      rows.push({
        key: 'tabs',
        tone: 'warn',
        title: 'Holdebroer mangler på mindst ét skærelag',
        detail: 'Uden holdebroer kan små emner vippe eller falde ned under skæring.',
        action: {
          label: 'Slå holdebroer til',
          onClick: () => enableLayerFlag(cutLayersMissing.tabIds, 'tabsEnabled', 'Holdebroer er slået til på skærelag.'),
        },
      });
    }

    if (plan) {
      plan.result.warnings.forEach((msg, i) => {
        const blocking = plan.result.blocked && (
          /uden for bordet|intet at skære|intet er valgt|kunne ikke laves|kendes ikke/i.test(msg)
        );
        rows.push({
          key: `warn-${i}`,
          tone: blocking ? 'error' : 'warn',
          title: msg,
        });
      });
      if (!plan.result.blocked && plan.result.warnings.length === 0 && cutLayersMissing.airIds.length === 0 && cutLayersMissing.tabIds.length === 0 && !readyReason) {
        rows.push({ key: 'all-ok', tone: 'ok', title: 'Jobbet ligger inden for bordet uden advarsler.' });
      }
    }
    return rows;
  }, [readyReason, phase, busy, cutLayersMissing, plan, enableLayerFlag]);

  const gcodePreview = useMemo(() => previewSlice(plan?.result.gcode ?? ''), [plan]);
  const totalSegments = plan?.result.segments.count ?? 0;
  const canStart = Boolean(plan && !plan.result.blocked && !planning && !readyReason && !busy);
  const canFrame = Boolean(plan && !plan.result.blocked && !planning && !readyReason && !busy);

  const handleStart = async () => {
    if (!plan) return;
    const started = await startLaserJob(plan);
    if (started) onClose();
  };

  return (
    <Modal
      title="Forhåndsvisning før laseren starter"
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Luk</Button>
          <Button busy={busy === 'frame'} disabled={!canFrame} onClick={() => void frameLaser()}>
            Kør rundt om motivet
          </Button>
          <Button variant="primary" busy={busy === 'start'} disabled={!canStart} onClick={() => void handleStart()}>
            Start laseren
          </Button>
        </>
      )}
    >
      <div className="stack">
        <div className="cam-canvas-wrap">
          <canvas ref={canvasRef} className="cam-canvas" aria-label="Forhåndsvisning af laserbaner" />
          {planning && (
            <div className="cam-canvas-overlay">
              <span className="spinner" aria-hidden />
              <span>Beregner skærebaner og G-kode …</span>
            </div>
          )}
          {!planning && planError && (
            <div className="cam-canvas-overlay">
              <Notice tone="error" action={<Button size="sm" onClick={() => setPlanNonce((n) => n + 1)}>Prøv igen</Button>}>
                {planError}
              </Notice>
            </div>
          )}
        </div>

        <div className="cam-playback">
          <Button
            size="sm"
            icon={playing ? <Pause size={14} /> : <Play size={14} />}
            disabled={!totalSegments || planning}
            onClick={() => {
              if (step >= totalSegments) setStep(0);
              setPlaying((p) => !p);
            }}
          >
            {playing ? 'Pause' : 'Afspil'}
          </Button>
          <IconButton
            size="sm"
            label="Start forfra"
            disabled={!totalSegments || planning}
            onClick={() => { setPlaying(false); setStep(0); }}
          >
            <RotateCcw size={14} />
          </IconButton>
          <Segmented
            className="cam-speed"
            label="Afspilningshastighed"
            value={speedMult}
            onChange={setSpeedMult}
            options={SPEED_OPTIONS}
          />
          <input
            type="range"
            className="cam-slider"
            aria-label="Tidslinje for laserbanen"
            min={0}
            max={Math.max(1, totalSegments)}
            value={Math.min(step, totalSegments)}
            disabled={!totalSegments || planning}
            onChange={(e) => {
              setPlaying(false);
              setStep(Number(e.target.value));
            }}
          />
          <label className="cam-inline-toggle">
            <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} />
            Tomkørsel
          </label>
        </div>

        {plan && (
          <dl className="cam-metrics">
            <div className="cam-metric">
              <dt>Skæretid</dt>
              <dd>{formatDuration(plan.result.estimatedSeconds)}</dd>
            </div>
            <div className="cam-metric">
              <dt>Skærelængde</dt>
              <dd>{formatNumber(plan.result.cutDistanceMm / 1000, 2)} m</dd>
            </div>
            <div className="cam-metric">
              <dt>Tomkørsel</dt>
              <dd>{formatNumber(plan.result.travelDistanceMm / 1000, 2)} m</dd>
            </div>
            <div className="cam-metric">
              <dt>Startpunkt</dt>
              <dd>{START_FROM_TEXT(plan.options.startFrom, plan.options.originAnchor)}</dd>
            </div>
          </dl>
        )}

        {plan && plan.result.ops.length > 0 && (
          <div className="cam-legend">
            {plan.result.ops.map((op, i) => (
              <span key={`${op.layerId}-${i}`} className="cam-legend-item">
                <span className="swatch" style={{ background: op.color }} aria-hidden />
                {op.code} · {formatNumber(op.speed, 0)} mm/min · {formatNumber(op.power, 0)} %
              </span>
            ))}
            {showTravel && (
              <span className="cam-legend-item">
                <span className="cam-legend-dash" aria-hidden />
                Tomkørsel (G0)
              </span>
            )}
          </div>
        )}

        <Section title="Tjekliste før start" className="cam-section-flush">
          <ul className="checklist">
            {checks.map((c) => (
              <li key={c.key}>
                <span className="cam-check-icon"><CheckIcon tone={c.tone} /></span>
                <div className="cam-check-text">
                  <span>{c.title}</span>
                  {c.detail && <small>{c.detail}</small>}
                </div>
                {c.action ? (
                  <Button
                    size="sm"
                    busy={c.action.busy}
                    disabled={c.action.disabled}
                    onClick={c.action.onClick}
                  >
                    {c.action.label}
                  </Button>
                ) : <span />}
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Se eller hent G-kode"
          foldKey="preview-gcode"
          defaultOpen={false}
          className="cam-section-flush"
          actions={(
            <>
              <Button
                size="sm"
                variant="quiet"
                icon={<Copy size={13} />}
                disabled={!plan?.result.gcode}
                onClick={() => plan?.result.gcode && void copyWithToast(plan.result.gcode, 'G-kode')}
              >
                Kopiér
              </Button>
              <Button
                size="sm"
                variant="quiet"
                icon={<Download size={13} />}
                disabled={!plan || plan.result.blocked}
                onClick={() => void downloadGcode()}
              >
                Hent .gcode
              </Button>
            </>
          )}
        >
          {plan?.result.gcode ? (
            <>
              {gcodePreview.truncated && (
                <p className="cam-meta-note">
                  Viser de første {formatNumber(PREVIEW_CHAR_LIMIT / 1000, 0)} tusind tegn. Kopiér og Hent bruger hele filen.
                </p>
              )}
              <textarea
                readOnly
                className="cam-code"
                aria-label="G-kode"
                value={gcodePreview.shown}
              />
            </>
          ) : (
            <p className="muted">Der er ingen G-kode at vise endnu.</p>
          )}
        </Section>
      </div>
    </Modal>
  );
};

/* ---------- Vinyl-forhåndsvisning ---------- */

function buildLocalHpgl(job: VinylBuiltJob): string {
  const { design, settings } = job;
  const u = (mm: number) => Math.round(mm * HPGL_UNITS_PER_MM);
  const paths = design.paths.slice();
  const area = (pts: [number, number][]) => {
    let a = 0;
    for (let i = 0; i < pts.length - 1; i++) a += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
    return Math.abs(a / 2);
  };
  if (settings.inside_first) paths.sort((a, b) => area(a) - area(b));

  const cmds: string[] = ['IN;', 'SP1;'];
  for (let i = 0; i < settings.copies; i++) {
    const ox = settings.x + (i % settings.columns) * (design.width + settings.spacing);
    const oy = settings.y + Math.floor(i / settings.columns) * (design.height + settings.spacing);
    for (const pts of paths) {
      if (pts.length < 2) continue;
      cmds.push(`PU${u(pts[0][0] + ox)},${u(pts[0][1] + oy)};`);
      const coords = pts.slice(1).map(([px, py]) => `${u(px + ox)},${u(py + oy)}`).join(',');
      cmds.push(`PD${coords};`);
    }
  }
  if (settings.return_to_origin) cmds.push('PU0,0;');
  return cmds.join('\n');
}

function addVinylMeters(cutDistanceMm: number) {
  try {
    const prev = Number(localStorage.getItem(VINYL_METERS_KEY)) || 0;
    localStorage.setItem(VINYL_METERS_KEY, String(prev + cutDistanceMm / 1000));
  } catch {
    // Ignorer fuldt eller privat lager.
  }
}

const VinylPreview: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const shapes = useWork((w) => w.shapes);
  const layers = useWork((w) => w.layers);
  const vinyl = useWork((w) => w.vinyl);
  const name = useWork((w) => w.name);
  const vinylStatus = useMachine((s) => s.vinyl);
  const shownTheme = useUi((s) => s.shownTheme);

  const [laneIdx, setLaneIdx] = useState(0);
  const [showTravel, setShowTravel] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speedMult, setSpeedMult] = useState<SpeedMult>('10');
  const [step, setStep] = useState(0);
  const [busyAction, setBusyAction] = useState<'queue' | 'cut' | 'dry' | null>(null);

  const [serverPreview, setServerPreview] = useState<{
    hpgl: string;
    seconds?: number;
    cutMm?: number;
    source: 'server' | 'offline' | 'loading';
  }>({ hpgl: '', source: 'loading' });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasSize = useCanvasSize(canvasRef);
  const simTimeRef = useRef(0);

  const result: VinylBuildResult = useMemo(
    () => buildVinylDesign(shapes, vinyl, layers),
    [shapes, vinyl, layers]
  );

  const safeLaneIdx = result.jobs.length > 0 ? Math.min(laneIdx, result.jobs.length - 1) : 0;
  const lane = result.jobs[safeLaneIdx] ?? null;

  useEffect(() => {
    setStep(lane?.preview.segments.length ?? 0);
    setPlaying(false);
  }, [lane]);

  useEffect(() => {
    if (!lane) {
      setServerPreview({ hpgl: '', source: 'offline' });
      return;
    }
    let alive = true;
    setServerPreview({ hpgl: '', source: 'loading' });
    api.previewVinylJob({
      name: `${name}${lane.nameSuffix}`,
      design: lane.design,
      settings: lane.settings,
      dry: false,
      frame: false,
    })
      .then((res) => {
        if (!alive) return;
        setServerPreview({ hpgl: res.hpgl, seconds: res.seconds, cutMm: res.cut_mm, source: 'server' });
      })
      .catch(() => {
        if (!alive) return;
        setServerPreview({ hpgl: buildLocalHpgl(lane), source: 'offline' });
      });
    return () => { alive = false; };
  }, [lane, name]);

  const timeline = useMemo(() => {
    const segs: VinylPreviewSegment[] = lane?.preview.segments ?? [];
    const cumulative = new Float32Array(segs.length + 1);
    let t = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const d = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
      t += d / 30 + (s.cut ? 0.005 : 0.02);
      cumulative[i + 1] = t;
    }
    return { cumulative, totalTime: t };
  }, [lane]);

  useEffect(() => {
    simTimeRef.current = timeline.cumulative[Math.min(step, timeline.cumulative.length - 1)] ?? 0;
  }, [step, timeline]);

  useEffect(() => {
    if (!playing || !lane || lane.preview.segments.length === 0) return;
    const count = lane.preview.segments.length;
    const mult = Number(speedMult);
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (timeline.totalTime <= 0.001) {
        setStep(count);
        setPlaying(false);
        return;
      }
      const nextTime = Math.min(timeline.totalTime, simTimeRef.current + dt * mult);
      simTimeRef.current = nextTime;
      const nextStep = findTimeStep(timeline.cumulative, nextTime);
      setStep(nextStep);
      if (nextTime >= timeline.totalTime || nextStep >= count) {
        setStep(count);
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, lane, speedMult, timeline]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h, dpr } = canvasSize;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pal = readThemePalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.canvas;
    ctx.fillRect(0, 0, w, h);

    const rollW = Math.max(vinyl.areaX, lane?.preview.widthMm ?? 20, 20);
    const rollH = Math.max(lane?.preview.heightMm ?? 20, 20);
    const pad = 24;
    const scale = Math.min((w - pad * 2) / rollW, (h - pad * 2) / rollH);
    const ox = (w - rollW * scale) / 2;
    const oy = (h - rollH * scale) / 2;

    // Folierulle
    ctx.fillStyle = pal.bed;
    ctx.fillRect(ox, oy, rollW * scale, rollH * scale);
    ctx.strokeStyle = pal.bedLineStrong;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(ox, oy, rollW * scale, rollH * scale);

    if (!lane) return;
    const segs = lane.preview.segments;
    const limit = Math.min(step, segs.length);

    // Svag forhåndstegn af hele banen
    if (limit < segs.length) {
      ctx.beginPath();
      ctx.strokeStyle = pal.bedLineStrong;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      for (let i = limit; i < segs.length; i++) {
        const s = segs[i];
        if (!s.cut) continue;
        ctx.moveTo(ox + s.from.x * scale, oy + s.from.y * scale);
        ctx.lineTo(ox + s.to.x * scale, oy + s.to.y * scale);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const drawKind = (kind: VinylPreviewSegment['kind'], color: string, lineWidth: number, dash: number[] = []) => {
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      if (dash.length) {
        ctx.setLineDash(dash);
        ctx.globalAlpha = 0.5;
      }
      for (let i = 0; i < limit; i++) {
        const s = segs[i];
        if (s.kind !== kind) continue;
        if (kind === 'travel' && !showTravel) continue;
        ctx.moveTo(ox + s.from.x * scale, oy + s.from.y * scale);
        ctx.lineTo(ox + s.to.x * scale, oy + s.to.y * scale);
      }
      ctx.stroke();
      ctx.restore();
    };

    if (showTravel) drawKind('travel', pal.text3, 0.9, [4, 4]);
    drawKind('weed-line', pal.warn, 1.2, [5, 3]);
    drawKind('weed-box', pal.ok, 1.4);
    drawKind('contour', pal.vinyl, 1.7);

    // Spejlmærke i hjørnet
    if (vinyl.mirrorX) {
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillStyle = pal.text2;
      ctx.fillText('Spejlvendt', ox + 8, oy + 16);
    }

    // Knivens position
    if (limit > 0) {
      const s = segs[limit - 1];
      const kx = ox + s.to.x * scale;
      const ky = oy + s.to.y * scale;
      ctx.strokeStyle = s.cut ? pal.vinyl : pal.text2;
      ctx.fillStyle = s.cut ? pal.vinyl : pal.text2;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(kx, ky, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(kx - 10, ky);
      ctx.lineTo(kx + 10, ky);
      ctx.moveTo(kx, ky - 10);
      ctx.lineTo(kx, ky + 10);
      ctx.stroke();
    }
  }, [lane, step, showTravel, canvasSize, vinyl.areaX, vinyl.mirrorX, shownTheme]);

  const isHtv = /htv|stryge|flex|t-shirt/i.test(vinyl.foilPreset || '');
  const usedCm = result.usedLengthMm / 10;
  const rollStockCm = vinyl.rollLengthCm ?? 0;

  const checks = useMemo<CheckRow[]>(() => {
    const rows: CheckRow[] = [];
    if (isHtv && !vinyl.mirrorX) {
      rows.push({
        key: 'mirror',
        tone: 'warn',
        title: 'Strygefolie uden spejlvending',
        detail: 'Strygefolie skæres normalt fra bagsiden, så motivet vender rigtigt på tøjet.',
        action: {
          label: 'Slå spejlvending til',
          onClick: () => updateVinyl({ mirrorX: true }),
        },
      });
    } else {
      rows.push({
        key: 'mirror',
        tone: 'ok',
        title: vinyl.mirrorX ? 'Spejlvending er slået til.' : 'Spejlvending er slået fra.',
        detail: vinyl.mirrorX ? 'Passer til strygefolie og tekstil.' : 'Passer til klistermærkefolie.',
        action: {
          label: vinyl.mirrorX ? 'Slå fra' : 'Slå spejlvending til',
          onClick: () => updateVinyl({ mirrorX: !vinyl.mirrorX }),
        },
      });
    }

    if (rollStockCm > 0) {
      const short = usedCm > rollStockCm + 0.01;
      rows.push({
        key: 'roll',
        tone: short ? 'error' : 'ok',
        title: short
          ? `Rullen på lager er for kort (${formatNumber(usedCm, 1)} cm af ${formatNumber(rollStockCm, 1)} cm)`
          : `Rullen på lager rækker (${formatNumber(rollStockCm - usedCm, 1)} cm tilbage)`,
      });
    }

    if (vinylStatus?.connected) {
      rows.push({
        key: 'usb',
        tone: 'ok',
        title: vinylStatus.simulate ? 'Simulering aktiv — ingen rigtig kniv bevæges.' : 'Vinylskæreren er tilsluttet.',
      });
    } else {
      rows.push({
        key: 'usb',
        tone: 'warn',
        title: 'Vinylskæreren er ikke tilsluttet',
        detail: 'Du kan stadig se forhåndsvisningen og hente HPGL-filen.',
      });
    }

    result.warnings.forEach((msg, i) => {
      rows.push({
        key: `w-${i}`,
        tone: result.blocked ? 'error' : 'warn',
        title: msg,
      });
    });
    return rows;
  }, [isHtv, vinyl.mirrorX, rollStockCm, usedCm, vinylStatus, result]);

  const sendJobs = async (mode: 'queue' | 'cut' | 'dry') => {
    if (busyAction || result.blocked || !result.jobs.length) return;
    setBusyAction(mode);
    try {
      if (mode === 'dry') {
        const dryRes = buildVinylDesign(shapes, vinyl, layers, { dry: true });
        const dryJob = dryRes.jobs[Math.min(safeLaneIdx, dryRes.jobs.length - 1)];
        if (dryRes.blocked || !dryJob) throw new Error(dryRes.warnings[0] ?? 'Prøvekørslen kunne ikke bygges.');
        const added = await api.addVinylJob({
          name: `${name}${dryJob.nameSuffix} (prøvekørsel)`,
          design: dryJob.design,
          settings: dryJob.settings,
          dry: true,
          frame: false,
        });
        await api.startVinylJob(added.id);
        notify('Prøvekørsel uden kniv er startet.');
        pokeRefresh();
        return;
      }

      const ids: string[] = [];
      for (const job of result.jobs) {
        const added = await api.addVinylJob({
          name: `${name}${job.nameSuffix}`,
          design: job.design,
          settings: job.settings,
          dry: false,
          frame: false,
        });
        ids.push(added.id);
      }

      if (mode === 'cut') {
        await api.startVinylJob(ids[0]);
        addVinylMeters(result.cutDistanceMm);
        notify(
          ids.length > 1
            ? `Bane 1 er startet. De øvrige ${ids.length - 1} baner ligger i køen.`
            : `»${name}« skæres nu.`
        );
      } else {
        notify(ids.length > 1 ? `${ids.length} baner er lagt i køen.` : `»${name}« er lagt i køen.`);
      }
      pokeRefresh();
      onClose();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const hpglPreview = useMemo(() => previewSlice(serverPreview.hpgl), [serverPreview.hpgl]);
  const totalSegments = lane?.preview.segments.length ?? 0;
  const estSeconds = serverPreview.seconds ?? (result.jobs.length === 1 ? result.estimatedSeconds : lane?.preview.estimatedSeconds ?? 0);
  const canSend = !result.blocked && result.jobs.length > 0 && busyAction === null;

  return (
    <Modal
      title="Forhåndsvisning før vinylskæring"
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Luk</Button>
          <Button busy={busyAction === 'dry'} disabled={!canSend} onClick={() => void sendJobs('dry')}>
            Prøvekørsel uden kniv
          </Button>
          <Button busy={busyAction === 'queue'} disabled={!canSend} onClick={() => void sendJobs('queue')}>
            Læg i køen
          </Button>
          <Button variant="primary" busy={busyAction === 'cut'} disabled={!canSend} onClick={() => void sendJobs('cut')}>
            Skær nu
          </Button>
        </>
      )}
    >
      <div className="stack">
        {result.jobs.length > 1 && (
          <Segmented
            label="Vælg bane"
            value={String(safeLaneIdx)}
            onChange={(v) => setLaneIdx(Number(v))}
            options={result.jobs.map((_, i) => ({ value: String(i), label: `Bane ${i + 1} af ${result.jobs.length}` }))}
          />
        )}

        <div className="cam-canvas-wrap">
          <canvas ref={canvasRef} className="cam-canvas" aria-label="Forhåndsvisning af vinylskæring" />
          {result.blocked && (
            <div className="cam-canvas-overlay">
              <Notice tone="error">{result.warnings[0] ?? 'Der er intet at skære.'}</Notice>
            </div>
          )}
        </div>

        <div className="cam-playback">
          <Button
            size="sm"
            icon={playing ? <Pause size={14} /> : <Play size={14} />}
            disabled={!totalSegments}
            onClick={() => {
              if (step >= totalSegments) setStep(0);
              setPlaying((p) => !p);
            }}
          >
            {playing ? 'Pause' : 'Afspil'}
          </Button>
          <IconButton
            size="sm"
            label="Start forfra"
            disabled={!totalSegments}
            onClick={() => { setPlaying(false); setStep(0); }}
          >
            <RotateCcw size={14} />
          </IconButton>
          <Segmented
            className="cam-speed"
            label="Afspilningshastighed"
            value={speedMult}
            onChange={setSpeedMult}
            options={SPEED_OPTIONS}
          />
          <input
            type="range"
            className="cam-slider"
            aria-label="Tidslinje for skærebanen"
            min={0}
            max={Math.max(1, totalSegments)}
            value={Math.min(step, totalSegments)}
            disabled={!totalSegments}
            onChange={(e) => {
              setPlaying(false);
              setStep(Number(e.target.value));
            }}
          />
          <label className="cam-inline-toggle">
            <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} />
            Knivløft
          </label>
        </div>

        <dl className="cam-metrics">
          <div className="cam-metric">
            <dt>Skæretid</dt>
            <dd>{formatDuration(result.jobs.length > 1 ? result.estimatedSeconds : estSeconds)}</dd>
          </div>
          <div className="cam-metric">
            <dt>Folieforbrug</dt>
            <dd>{formatNumber(usedCm, 1)} cm · {formatNumber(result.areaM2, 3)} m²</dd>
          </div>
          <div className="cam-metric">
            <dt>Estimeret foliepris</dt>
            <dd>{formatNumber(result.priceKr, 2)} kr.</dd>
          </div>
          <div className="cam-metric">
            <dt>Antal baner</dt>
            <dd>{formatNumber(result.jobs.length, 0)}</dd>
          </div>
        </dl>

        <div className="cam-legend">
          <span className="cam-legend-item" style={{ color: 'var(--vinyl)' }}>
            <span className="cam-legend-line" aria-hidden />
            Skærekontur
          </span>
          <span className="cam-legend-item" style={{ color: 'var(--ok)' }}>
            <span className="cam-legend-line" aria-hidden />
            Afpilningsramme
          </span>
          <span className="cam-legend-item" style={{ color: 'var(--warn)' }}>
            <span className="cam-legend-line" aria-hidden />
            Afpilningslinje
          </span>
          {showTravel && (
            <span className="cam-legend-item">
              <span className="cam-legend-dash" aria-hidden />
              Knivløft
            </span>
          )}
        </div>

        <Section title="Tjekliste før skæring" className="cam-section-flush">
          <ul className="checklist">
            {checks.map((c) => (
              <li key={c.key}>
                <span className="cam-check-icon"><CheckIcon tone={c.tone} /></span>
                <div className="cam-check-text">
                  <span>{c.title}</span>
                  {c.detail && <small>{c.detail}</small>}
                </div>
                {c.action ? (
                  <Button size="sm" onClick={c.action.onClick}>{c.action.label}</Button>
                ) : <span />}
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="HPGL-kommandoer"
          foldKey="preview-hpgl"
          defaultOpen={false}
          className="cam-section-flush"
          actions={(
            <>
              <Button
                size="sm"
                variant="quiet"
                icon={<Copy size={13} />}
                disabled={!serverPreview.hpgl}
                onClick={() => serverPreview.hpgl && void copyWithToast(serverPreview.hpgl, 'HPGL')}
              >
                Kopiér HPGL
              </Button>
              <Button
                size="sm"
                variant="quiet"
                icon={<Download size={13} />}
                disabled={!serverPreview.hpgl}
                onClick={() => download(fileName('hpgl'), serverPreview.hpgl, 'text/plain')}
              >
                Hent .hpgl
              </Button>
            </>
          )}
        >
          {serverPreview.source === 'loading' ? (
            <p className="muted">Henter HPGL fra Pi’en …</p>
          ) : serverPreview.hpgl ? (
            <>
              {serverPreview.source === 'offline' && (
                <p className="cam-meta-note">
                  Viser lokal offline-HPGL, fordi Pi’en ikke svarede. Når Pi’en er online, bruges dens egne kommandoer.
                </p>
              )}
              {hpglPreview.truncated && (
                <p className="cam-meta-note">
                  Viser de første {formatNumber(PREVIEW_CHAR_LIMIT / 1000, 0)} tusind tegn. Kopiér og Hent bruger hele filen.
                </p>
              )}
              <textarea readOnly className="cam-code" aria-label="HPGL-kommandoer" value={hpglPreview.shown} />
            </>
          ) : (
            <p className="muted">Der er ingen HPGL-kommandoer at vise.</p>
          )}
        </Section>
      </div>
    </Modal>
  );
};
