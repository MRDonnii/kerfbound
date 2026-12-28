import { Plus, Spline, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getShapeBounds, rotatePoint, uid } from '../geometry';
import {
  cleanPath,
  deleteNode,
  expandSelection,
  hitTest,
  insertNode,
  moveNode,
  moveSelection,
  nodePoints,
  resizeFromHandle,
  rotateSelection,
  selectionBox,
  selectionFrame,
  selectionRotation,
  setPathClosed,
  type Handle,
} from '../geometry/edit';
import { getOriginPoint } from '../geometry/laserCam';
import { layerColor } from '../layerColor';
import { paste, toPath } from '../state/actions';
import { item, items } from '../state/commands';
import { editShapes, select, useMode, useWork, work } from '../state/doc';
import { bedSize, laserJobOptions, moveLaserTo, useMachine } from '../state/machine';
import { notify, openModal, promptDialog, setTool, ui, useUi } from '../state/ui';
import { ensureTextOutlines, getTextOutline, subscribeTextOutlines } from '../textOutline';
import type { Bounds, CadShape, LineShape, PathShape, Point, TextShape } from '../types';
import { Button, ContextMenu, formatNumber, isModalOpen, type MenuEntry } from '../ui';
import { DEFAULT_CAMERA_CAL, readCameraCalibration, warpCameraQuad } from './cameraWarp';
import { getImagePreview } from './imageCache';
import { boundsOf, forgetShapes, pathOf } from './shapeCache';
import { buildGuides, snapMove, snapPoint, type Guides } from './snap';
import {
  constrainAngle,
  gripAt,
  gripCursor,
  gripsFor,
  hasAutoName,
  isDrawTool,
  layerForNew,
  lineEnds,
  marqueeHits,
  measureLabel,
  newShape,
  newText,
  textName,
  type Grip,
} from './tools';
import { ACTUAL_SIZE, fitView, niceStep, RULER, toMm, toScreen, zoomAt, type View } from './view';
import './Canvas.css';

interface Palette {
  canvas: string;
  bed: string;
  bedLine: string;
  bedLineStrong: string;
  surface: string;
  raised: string;
  line: string;
  lineStrong: string;
  text: string;
  text2: string;
  text3: string;
  accent: string;
  accentFill: string;
  accentInk: string;
  ok: string;
  warn: string;
  mono: string;
  sans: string;
}

const FALLBACK_PALETTE: Palette = {
  canvas: '#0e110f',
  bed: '#191d1b',
  bedLine: '#242a27',
  bedLineStrong: '#333b36',
  surface: '#1c201e',
  raised: '#262b28',
  line: '#343b37',
  lineStrong: '#505953',
  text: '#edf0ec',
  text2: '#b9c0ba',
  text3: '#939b95',
  accent: '#ff9257',
  accentFill: '#f47a3b',
  accentInk: '#1f0c02',
  ok: '#93d17e',
  warn: '#f0c24e',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  sans: 'system-ui, -apple-system, sans-serif',
};

function readPalette(el: HTMLElement | null): Palette {
  if (!el) return FALLBACK_PALETTE;
  const cs = getComputedStyle(el);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    canvas: v('--canvas', FALLBACK_PALETTE.canvas),
    bed: v('--bed', FALLBACK_PALETTE.bed),
    bedLine: v('--bed-line', FALLBACK_PALETTE.bedLine),
    bedLineStrong: v('--bed-line-strong', FALLBACK_PALETTE.bedLineStrong),
    surface: v('--surface', FALLBACK_PALETTE.surface),
    raised: v('--raised', FALLBACK_PALETTE.raised),
    line: v('--line', FALLBACK_PALETTE.line),
    lineStrong: v('--line-strong', FALLBACK_PALETTE.lineStrong),
    text: v('--text', FALLBACK_PALETTE.text),
    text2: v('--text-2', FALLBACK_PALETTE.text2),
    text3: v('--text-3', FALLBACK_PALETTE.text3),
    accent: v('--accent', FALLBACK_PALETTE.accent),
    accentFill: v('--accent-fill', FALLBACK_PALETTE.accentFill),
    accentInk: v('--accent-ink', FALLBACK_PALETTE.accentInk),
    ok: v('--ok', FALLBACK_PALETTE.ok),
    warn: v('--warn', FALLBACK_PALETTE.warn),
    mono: v('--mono', FALLBACK_PALETTE.mono),
    sans: v('--sans', FALLBACK_PALETTE.sans),
  };
}

const isCoarsePointer = () => window.matchMedia?.('(pointer: coarse)').matches ?? false;
const isTypingTarget = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const gridStepFor = (scale: number) => (scale >= 8 ? 0.5 : scale >= 3 ? 1 : scale >= 1 ? 5 : 10);

function projectToSegment(p: Point, a: Point, b: Point): { point: Point; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  const point = { x: a.x + dx * t, y: a.y + dy * t };
  return { point, dist: Math.hypot(p.x - point.x, p.y - point.y) };
}

function hitLineEndpoints(line: LineShape, screenPt: Point, view: View, radiusPx: number): 0 | 1 | null {
  const ends = lineEnds(line);
  let best: 0 | 1 | null = null;
  let bestD = radiusPx;
  for (const idx of [0, 1] as const) {
    const sp = toScreen(view, ends[idx]);
    const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
    if (d <= bestD) {
      bestD = d;
      best = idx;
    }
  }
  return best;
}

function lineWithWorldEnd(line: LineShape, index: 0 | 1, worldEnd: Point): LineShape {
  const ends = lineEnds(line);
  const a = index === 0 ? worldEnd : ends[0];
  const b = index === 1 ? worldEnd : ends[1];
  return { ...line, rotation: 0, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  palette: Palette
) {
  ctx.save();
  ctx.font = `600 11.5px ${palette.sans}`;
  const padX = 8;
  const padY = 5;
  const lineH = 15;
  const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const height = lines.length * lineH + padY * 2;
  const left = x;
  const top = y;
  ctx.fillStyle = palette.surface;
  ctx.strokeStyle = palette.lineStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(left, top, width, height, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = palette.text;
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => {
    ctx.fillStyle = i === 0 ? palette.text : palette.text2;
    ctx.fillText(line, left + padX, top + padY + i * lineH);
  });
  ctx.restore();
}

function drawFallbackText(
  ctx: CanvasRenderingContext2D,
  shape: TextShape,
  color: string,
  fill: boolean,
  dashed: boolean
) {
  const lines = shape.text.split('\n');
  const lineH = shape.fontSize * (shape.lineHeight || 1.2);
  const box = getShapeBounds({ ...shape, rotation: 0 });
  const cx = shape.x + box.width / 2;
  const cy = shape.y + box.height / 2;
  const font = `${shape.italic ? 'italic ' : ''}${shape.bold ? '700 ' : '500 '}${shape.fontSize}px ${shape.fontFamily || 'sans-serif'}`;
  ctx.save();
  ctx.translate(cx, cy);
  if (shape.rotation) ctx.rotate((shape.rotation * Math.PI) / 180);
  if (shape.mirrored) ctx.scale(-1, 1);
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  const align = shape.align || 'left';
  ctx.textAlign = align;
  const anchorX = align === 'center' ? 0 : align === 'right' ? box.width / 2 : -box.width / 2;
  if (dashed) ctx.globalAlpha = 0.65;
  lines.forEach((line, i) => {
    const y = -box.height / 2 + shape.fontSize * 0.85 + i * lineH;
    if (fill) {
      ctx.fillStyle = color;
      ctx.fillText(line, anchorX, y);
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.15, shape.fontSize * 0.03);
      ctx.strokeText(line, anchorX, y);
    }
  });
  ctx.restore();
}

function drawWarningMark(ctx: CanvasRenderingContext2D, shape: TextShape, view: View, palette: Palette) {
  const b = boundsOf(shape);
  const sp = toScreen(view, { x: b.maxX, y: b.minY });
  ctx.save();
  ctx.fillStyle = palette.warn;
  ctx.strokeStyle = palette.surface;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(sp.x, sp.y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = palette.surface;
  ctx.font = `700 10px ${palette.sans}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', sp.x, sp.y + 0.5);
  ctx.restore();
}

function draftDimensions(shape: CadShape): string {
  switch (shape.kind) {
    case 'rect':
      return `${formatNumber(shape.width, 1)} × ${formatNumber(shape.height, 1)} mm`;
    case 'ellipse':
      return `${formatNumber(shape.rx * 2, 1)} × ${formatNumber(shape.ry * 2, 1)} mm`;
    case 'polygon':
      return `Ø ${formatNumber(shape.radius * 2, 1)} mm`;
    case 'line': {
      const len = Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1);
      const ang = (Math.atan2(shape.y1 - shape.y2, shape.x2 - shape.x1) * 180) / Math.PI;
      return `${formatNumber(len, 1)} mm · ${formatNumber(ang, 1)}°`;
    }
    default:
      return '';
  }
}

type DragState =
  | { kind: 'pan'; startScreen: Point; origView: View }
  | { kind: 'marquee'; startMm: Point; currMm: Point; origSelected: string[]; additive: boolean }
  | {
      kind: 'move';
      startMm: Point;
      origShapes: CadShape[];
      origBox: Bounds;
      selectIds: string[];
      guides: Guides;
      moved: boolean;
    }
  | {
      kind: 'resize';
      handle: Handle;
      origShapes: CadShape[];
      selectIds: string[];
      moved: boolean;
    }
  | {
      kind: 'rotate';
      center: Point;
      startAngle: number;
      baseRotation: number;
      origShapes: CadShape[];
      selectIds: string[];
      deltaDeg: number;
      moved: boolean;
    }
  | {
      kind: 'line-end';
      lineId: string;
      endIndex: 0 | 1;
      origShapes: CadShape[];
      selectIds: string[];
      guides: Guides;
      moved: boolean;
    }
  | {
      kind: 'node-move' | 'node-insert';
      shapeId: string;
      shapeKind: 'path' | 'line';
      nodeIndex: number;
      origShapes: CadShape[];
      basePath?: PathShape;
      guides: Guides;
      moved: boolean;
    }
  | { kind: 'draw'; tool: 'rect' | 'ellipse' | 'polygon' | 'line'; startMm: Point }
  | { kind: 'measure'; startScreen: Point; startMm: Point; moved: boolean }
  | { kind: 'guide'; axis: 'x' | 'y'; index: number; isNew: boolean; origValue: number }
  | { kind: 'pinch'; startMid: Point; startDist: number; origView: View };

type ContextState =
  | { kind: 'canvas'; x: number; y: number; world: Point; entries: MenuEntry[] }
  | { kind: 'node'; x: number; y: number; entries: MenuEntry[] };

type MultilineEdit = {
  shapeId: string;
  text: string;
  left: number;
  top: number;
};

export const Canvas = () => {
  const mode = useMode();
  const shapes = useWork((w) => w.shapes);
  const layers = useWork((w) => w.layers);
  const selected = useWork((w) => w.selected);
  const activeLayer = useWork((w) => w.activeLayer);
  const vinyl = useWork((w) => w.vinyl);
  const laserOptionsRaw = useWork((w) => w.laserOptions);
  const tool = useUi((s) => s.tool);
  const shownTheme = useUi((s) => s.shownTheme);
  const snapGrid = useUi((s) => s.snapGrid);
  const lockAspect = useUi((s) => s.lockAspect);
  const fitNonce = useUi((s) => s.fitNonce);
  const cameraOverlay = useUi((s) => s.cameraOverlay);
  const cameraNonce = useUi((s) => s.cameraNonce);
  const laser = useMachine((s) => s.laser);
  const machines = useMachine((s) => s.machines);
  const activeLaserId = useMachine((s) => s.activeMachine.laser);

  const bed = bedSize();

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const hasFitRef = useRef(false);
  const viewRef = useRef<View>({ scale: 1, x: RULER + 24, y: RULER + 24 });
  const paletteRef = useRef<Palette>(FALLBACK_PALETTE);

  // Refs til hurtig 60 fps tegning uden React-genrender under træk.
  const stateRef = useRef({
    mode,
    shapes,
    layers,
    selected,
    activeLayer,
    laserOptionsRaw,
    tool,
    shownTheme,
    snapGrid,
    lockAspect,
    cameraOverlay,
    laser,
    bed,
  });
  stateRef.current = {
    mode,
    shapes,
    layers,
    selected,
    activeLayer,
    laserOptionsRaw,
    tool,
    shownTheme,
    snapGrid,
    lockAspect,
    cameraOverlay,
    laser,
    bed,
  };

  const previewShapesRef = useRef<CadShape[] | null>(null);
  const draftShapeRef = useRef<CadShape | null>(null);
  const marqueeRef = useRef<{ a: Point; b: Point } | null>(null);
  const measureRef = useRef<{ a: Point; b: Point; awaitingSecond: boolean } | null>(null);
  const penPointsRef = useRef<Point[]>([]);
  const cursorScreenRef = useRef<Point | null>(null);
  const cursorMmRef = useRef<Point>({ x: 0, y: 0 });
  const spaceHeldRef = useRef(false);
  const smartGuidesRef = useRef<{ x?: number; y?: number }>({});
  const rulerGuidesRef = useRef<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const selectedNodeRef = useRef<{ shapeId: string; index: number } | null>(null);
  const hoveredNodeRef = useRef<{ shapeId: string; index: number } | null>(null);
  const hoveredSegRef = useRef<{ shapeId: string; index: number; point: Point } | null>(null);
  const hoveredGripRef = useRef<Grip | null>(null);
  const hoveredGuideRef = useRef<{ axis: 'x' | 'y'; index: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointersRef = useRef<Map<number, Point>>(new Map());
  const longPressTimerRef = useRef<number>(0);
  const longPressStartRef = useRef<{ id: number; screen: Point; client: Point } | null>(null);
  const rafRef = useRef(0);
  const camImgRef = useRef<HTMLImageElement | null>(null);
  const camCalRawRef = useRef('');
  const camCalRef = useRef(DEFAULT_CAMERA_CAL);
  const failedTextIdsRef = useRef<Set<string>>(new Set());
  const gestureBaseScaleRef = useRef(1);

  const [readout, setReadout] = useState({ x: 0, y: 0, zoom: 100 });
  const [contextMenu, setContextMenu] = useState<ContextState | null>(null);
  const [multilineEdit, setMultilineEdit] = useState<MultilineEdit | null>(null);
  const readoutRafRef = useRef(0);
  const lastReadoutRef = useRef({ x: NaN, y: NaN, zoom: NaN });

  const updateReadout = useCallback(() => {
    if (readoutRafRef.current) return;
    readoutRafRef.current = window.requestAnimationFrame(() => {
      readoutRafRef.current = 0;
      const x = Math.round(cursorMmRef.current.x * 10) / 10;
      const y = Math.round(cursorMmRef.current.y * 10) / 10;
      const zoom = Math.round((viewRef.current.scale / ACTUAL_SIZE) * 100);
      const prev = lastReadoutRef.current;
      if (prev.x !== x || prev.y !== y || prev.zoom !== zoom) {
        lastReadoutRef.current = { x, y, zoom };
        setReadout({ x, y, zoom });
      }
    });
  }, []);

  const currentShapes = () => previewShapesRef.current ?? stateRef.current.shapes;

  const visibleShapesOf = (list: CadShape[]) => {
    const { layers: ls } = stateRef.current;
    return list.filter((s) => !s.hidden && ls[s.layerId]?.show !== false);
  };

  const snapIfOn = (p: Point, list = currentShapes(), ignoreIds?: Set<string>): { point: Point; gx?: number; gy?: number } => {
    if (!stateRef.current.snapGrid) return { point: p };
    const view = viewRef.current;
    const coarse = isCoarsePointer();
    const others = visibleShapesOf(list)
      .filter((s) => !ignoreIds?.has(s.id))
      .map((s) => boundsOf(s));
    const guides = buildGuides(others, stateRef.current.bed, rulerGuidesRef.current);
    return snapPoint(p, guides, {
      tolerance: (coarse ? 10 : 6) / view.scale,
      grid: gridStepFor(view.scale),
    });
  };

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: cw, height: ch, dpr } = sizeRef.current;
    if (cw <= 0 || ch <= 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pal = paletteRef.current;
    const view = viewRef.current;
    const {
      mode: curMode,
      layers: curLayers,
      selected: curSelected,
      tool: curTool,
      shownTheme: curTheme,
      cameraOverlay: curCamOn,
      laser: curLaser,
      bed: curBed,
    } = stateRef.current;
    const activeShapes = previewShapesRef.current ?? stateRef.current.shapes;
    const selectedSet = new Set(curSelected);
    const coarse = isCoarsePointer();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Baggrund omkring bordet
    ctx.fillStyle = pal.canvas;
    ctx.fillRect(0, 0, cw, ch);

    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, RULER, Math.max(0, cw - RULER), Math.max(0, ch - RULER));
    ctx.clip();

    const bx = view.x;
    const by = view.y;
    const bw = curBed.width * view.scale;
    const bh = curBed.height * view.scale;

    // Bord / folieflade
    ctx.fillStyle = pal.bed;
    ctx.fillRect(bx, by, bw, bh);

    // Kamera-baggrund (kun i laser-tilstand)
    if (curMode === 'laser' && curCamOn && camImgRef.current && camImgRef.current.naturalWidth > 0) {
      const cal = camCalRef.current;
      ctx.save();
      ctx.globalAlpha = cal.opacity;
      if (cal.quad && cal.quad.length === 4) {
        const warped = warpCameraQuad(camImgRef.current, cal.quad);
        if (warped) ctx.drawImage(warped, bx, by, bw, bh);
      } else {
        const cx = bx + (curBed.width / 2 + cal.offsetX) * view.scale;
        const cy = by + (curBed.height / 2 + cal.offsetY) * view.scale;
        const dw = bw * cal.scaleX;
        const dh = bh * cal.scaleY;
        ctx.translate(cx, cy);
        ctx.scale(cal.flipX ? -1 : 1, cal.flipY ? -1 : 1);
        ctx.drawImage(camImgRef.current, -dw / 2, -dh / 2, dw, dh);
      }
      ctx.restore();
    }

    // Fint mm-gitter tilpasset zoom
    const minorStep = niceStep(view.scale, 18);
    const majorStep = minorStep * 5;
    const isMajor = (val: number) => Math.abs(val / majorStep - Math.round(val / majorStep)) < 1e-6;

    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.bedLine;
    ctx.beginPath();
    for (let x = minorStep; x < curBed.width - 1e-6; x += minorStep) {
      if (isMajor(x)) continue;
      const sx = Math.round(bx + x * view.scale) + 0.5;
      if (sx < RULER || sx > cw) continue;
      ctx.moveTo(sx, by);
      ctx.lineTo(sx, by + bh);
    }
    for (let y = minorStep; y < curBed.height - 1e-6; y += minorStep) {
      if (isMajor(y)) continue;
      const sy = Math.round(by + y * view.scale) + 0.5;
      if (sy < RULER || sy > ch) continue;
      ctx.moveTo(bx, sy);
      ctx.lineTo(bx + bw, sy);
    }
    ctx.stroke();

    ctx.strokeStyle = pal.bedLineStrong;
    ctx.beginPath();
    for (let x = majorStep; x < curBed.width - 1e-6; x += majorStep) {
      const sx = Math.round(bx + x * view.scale) + 0.5;
      if (sx < RULER || sx > cw) continue;
      ctx.moveTo(sx, by);
      ctx.lineTo(sx, by + bh);
    }
    for (let y = majorStep; y < curBed.height - 1e-6; y += majorStep) {
      const sy = Math.round(by + y * view.scale) + 0.5;
      if (sy < RULER || sy > ch) continue;
      ctx.moveTo(bx, sy);
      ctx.lineTo(bx + bw, sy);
    }
    ctx.stroke();

    // Tydelig bordramme i --accent
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bw, bh);

    // Brugerens hjælpelinjer (før figurer så figurer står klart)
    const rGuides = rulerGuidesRef.current;
    if (rGuides.x.length || rGuides.y.length) {
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (const gxMm of rGuides.x) {
        const sx = bx + gxMm * view.scale;
        ctx.moveTo(sx, RULER);
        ctx.lineTo(sx, ch);
      }
      for (const gyMm of rGuides.y) {
        const sy = by + gyMm * view.scale;
        ctx.moveTo(RULER, sy);
        ctx.lineTo(cw, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Figurer
    const drawShape = (s: CadShape, isDraft = false) => {
      const layer = curLayers[s.layerId];
      if (!isDraft && (s.hidden || layer?.show === false)) return;
      const color = layerColor(layer, curTheme);
      const isSelected = selectedSet.has(s.id);
      const isFillMode =
        curMode === 'laser' &&
        !layer?.isTool &&
        (layer?.mode === 'fill' || layer?.mode === 'offset-fill');

      if (s.kind === 'image') {
        const cx = s.x + s.width / 2;
        const cy = s.y + s.height / 2;
        const sc = toScreen(view, { x: cx, y: cy });
        const dw = s.width * view.scale;
        const dh = s.height * view.scale;
        const { preview, raw } = getImagePreview(s, pal.text, () => scheduleDraw());

        ctx.save();
        ctx.translate(sc.x, sc.y);
        if (s.rotation) ctx.rotate((s.rotation * Math.PI) / 180);
        if (preview) {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(preview, -dw / 2, -dh / 2, dw, dh);
        } else if (raw) {
          ctx.save();
          ctx.globalAlpha = 0.45;
          ctx.scale(s.flipX ? -1 : 1, s.flipY ? -1 : 1);
          ctx.drawImage(raw, -dw / 2, -dh / 2, dw, dh);
          ctx.restore();
        }
        ctx.strokeStyle = isSelected ? pal.accent : pal.lineStrong;
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.strokeRect(-dw / 2, -dh / 2, dw, dh);
        ctx.restore();
        return;
      }

      if (s.kind === 'text') {
        const outline = getTextOutline(s);
        if (outline && outline.contours.length > 0) {
          const path = pathOf(s);
          ctx.save();
          ctx.translate(view.x, view.y);
          ctx.scale(view.scale, view.scale);
          if (isFillMode) {
            ctx.fillStyle = color;
            ctx.globalAlpha = 0.72;
            ctx.fill(path, 'evenodd');
            ctx.globalAlpha = 1;
          }
          ctx.strokeStyle = color;
          ctx.lineWidth = (isSelected ? 1.6 : isFillMode ? 0.8 : 1.35) / view.scale;
          if (isDraft || (curMode === 'laser' && layer?.isTool)) {
            ctx.setLineDash([6 / view.scale, 4 / view.scale]);
          }
          ctx.stroke(path);
          ctx.restore();
          if (outline.missing.length > 0) {
            drawWarningMark(ctx, s, view, pal);
          }
        } else {
          const failed = failedTextIdsRef.current.has(s.id);
          ctx.save();
          ctx.translate(view.x, view.y);
          ctx.scale(view.scale, view.scale);
          drawFallbackText(ctx, s, color, isFillMode, !failed);
          ctx.restore();
          if (failed || (outline && outline.missing.length > 0)) {
            drawWarningMark(ctx, s, view, pal);
          }
        }
        return;
      }

      const path = pathOf(s);
      ctx.save();
      ctx.translate(view.x, view.y);
      ctx.scale(view.scale, view.scale);
      if (isFillMode && s.kind !== 'line' && (s.kind !== 'path' || s.closed)) {
        ctx.fillStyle = color;
        ctx.globalAlpha = layer?.mode === 'offset-fill' ? 0.28 : 0.22;
        ctx.fill(path, 'evenodd');
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = isDraft ? pal.accent : color;
      ctx.lineWidth = (isSelected ? 2 : 1.35) / view.scale;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (isDraft || (curMode === 'laser' && layer?.isTool)) {
        ctx.setLineDash([6 / view.scale, 4 / view.scale]);
      }
      ctx.stroke(path);
      ctx.restore();
    };

    for (const s of activeShapes) drawShape(s);
    if (draftShapeRef.current) drawShape(draftShapeRef.current, true);

    // Laser-specifikke markeringer: start-anker, gemt nulpunkt, spor og live hoved
    if (curMode === 'laser') {
      const opts = laserJobOptions();

      // Gemt nulpunkt (work_offset)
      if (curLaser?.work_offset) {
        const [wx, wy] = curLaser.work_offset;
        const sp = toScreen(view, { x: wx, y: curBed.height - wy });
        ctx.save();
        ctx.strokeStyle = pal.ok;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y - 7);
        ctx.lineTo(sp.x + 7, sp.y);
        ctx.lineTo(sp.x, sp.y + 7);
        ctx.lineTo(sp.x - 7, sp.y);
        ctx.closePath();
        ctx.stroke();
        ctx.fillStyle = pal.ok;
        ctx.font = `600 10px ${pal.sans}`;
        ctx.fillText('0', sp.x + 9, sp.y + 3);
        ctx.restore();
      }

      // Start-anker
      const cutCandidates = (() => {
        const vis = visibleShapesOf(activeShapes);
        if (opts.cutSelectedOnly && selectedSet.size) {
          return vis.filter((s) => selectedSet.has(s.id));
        }
        const output = vis.filter((s) => {
          const l = curLayers[s.layerId];
          return l && !l.isTool && l.output;
        });
        return output.length ? output : vis;
      })();

      let anchorMm: Point | null = null;
      if (opts.startFrom === 'absolute') {
        anchorMm = { x: 0, y: curBed.height };
      } else if (cutCandidates.length > 0) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const s of cutCandidates) {
          const b = boundsOf(s);
          if (b.minX < minX) minX = b.minX;
          if (b.minY < minY) minY = b.minY;
          if (b.maxX > maxX) maxX = b.maxX;
          if (b.maxY > maxY) maxY = b.maxY;
        }
        if (Number.isFinite(minX)) {
          anchorMm = getOriginPoint({ minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }, opts.originAnchor);
        }
      }
      if (anchorMm) {
        const sp = toScreen(view, anchorMm);
        ctx.save();
        ctx.fillStyle = pal.ok;
        ctx.strokeStyle = pal.surface;
        ctx.lineWidth = 1.5;
        ctx.fillRect(sp.x - 5, sp.y - 5, 10, 10);
        ctx.strokeRect(sp.x - 5, sp.y - 5, 10, 10);
        ctx.restore();
      }

      // Spor fra igangværende / seneste job
      const trail = curLaser?.job?.trail;
      if (trail && trail.length >= 2) {
        ctx.save();
        ctx.strokeStyle = pal.accent;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.8;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        trail.forEach(([mx, my], idx) => {
          const sp = toScreen(view, { x: mx, y: curBed.height - my });
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.stroke();
        ctx.restore();
      }

      // Live laserhoved-kryds
      if (curLaser?.position) {
        const [mx, my] = curLaser.position.machine;
        const sp = toScreen(view, { x: mx, y: curBed.height - my });
        const beamOn = curLaser.position.power > 0 || curLaser.job?.fire_off_in_s !== null;
        ctx.save();
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 8, 0, Math.PI * 2);
        ctx.moveTo(sp.x - 14, sp.y);
        ctx.lineTo(sp.x + 14, sp.y);
        ctx.moveTo(sp.x, sp.y - 14);
        ctx.lineTo(sp.x, sp.y + 14);
        ctx.stroke();
        if (beamOn) {
          ctx.fillStyle = pal.warn;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // Punktredigering (node-værktøj)
    if (curTool === 'node' && selectedSet.size > 0) {
      const nodeSize = coarse ? 12 : 8;
      for (const s of activeShapes) {
        if (!selectedSet.has(s.id) || s.hidden || s.locked) continue;
        if (s.kind === 'path') {
          const pts = nodePoints(s);
          // Markér selve stien i accent så redigerbare linjestykker er tydelige
          const p = pathOf(s);
          ctx.save();
          ctx.translate(view.x, view.y);
          ctx.scale(view.scale, view.scale);
          ctx.strokeStyle = pal.accent;
          ctx.lineWidth = 1.6 / view.scale;
          ctx.stroke(p);
          ctx.restore();

          // Forhåndsvisning af punkt ved pegning på linjestykke
          const hSeg = hoveredSegRef.current;
          if (hSeg && hSeg.shapeId === s.id && !hoveredNodeRef.current) {
            const sp = toScreen(view, hSeg.point);
            ctx.save();
            ctx.fillStyle = pal.accent;
            ctx.strokeStyle = pal.surface;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }

          pts.forEach((pt, idx) => {
            const sp = toScreen(view, pt);
            const active = selectedNodeRef.current?.shapeId === s.id && selectedNodeRef.current.index === idx;
            const hovered = hoveredNodeRef.current?.shapeId === s.id && hoveredNodeRef.current.index === idx;
            ctx.save();
            ctx.fillStyle = active ? pal.accentFill : idx === 0 ? pal.ok : pal.surface;
            ctx.strokeStyle = active || hovered ? pal.text : pal.accent;
            ctx.lineWidth = active || hovered ? 2 : 1.5;
            ctx.fillRect(sp.x - nodeSize / 2, sp.y - nodeSize / 2, nodeSize, nodeSize);
            ctx.strokeRect(sp.x - nodeSize / 2, sp.y - nodeSize / 2, nodeSize, nodeSize);
            ctx.restore();
          });
        } else if (s.kind === 'line') {
          const ends = lineEnds(s);
          ends.forEach((pt, idx) => {
            const sp = toScreen(view, pt);
            const active = selectedNodeRef.current?.shapeId === s.id && selectedNodeRef.current.index === idx;
            ctx.save();
            ctx.fillStyle = active ? pal.accentFill : pal.surface;
            ctx.strokeStyle = active ? pal.text : pal.accent;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, nodeSize / 2 + 1, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          });
        }
      }
    }

    // Markeringsramme & håndtag (8 skalér + rotation, eller endepunkter for enlig streg)
    if (curTool === 'select' && curSelected.length > 0) {
      const selShapes = activeShapes.filter((s) => selectedSet.has(s.id));
      const allLocked = selShapes.length > 0 && selShapes.every((s) => s.locked);
      if (allLocked) {
        const b = selectionBox(activeShapes, curSelected);
        if (b) {
          const tl = toScreen(view, { x: b.minX, y: b.minY });
          const br = toScreen(view, { x: b.maxX, y: b.maxY });
          ctx.save();
          ctx.strokeStyle = pal.lineStrong;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
          ctx.restore();
        }
      } else {
        const frame = selectionFrame(activeShapes, curSelected);
        if (frame) {
          const free = selShapes.filter((s) => !s.locked);
          const singleLine = free.length === 1 && free[0].kind === 'line' ? free[0] : null;
          const grips = gripsFor(frame, singleLine, view, coarse);
          const gripHalf = coarse ? 6.5 : 4.5;

          if (!singleLine) {
            const c = frame.center;
            const b = frame.box;
            const corners = [
              { x: b.minX, y: b.minY },
              { x: b.maxX, y: b.minY },
              { x: b.maxX, y: b.maxY },
              { x: b.minX, y: b.maxY },
            ].map((p) => toScreen(view, rotatePoint(p, c, frame.angle)));
            ctx.save();
            ctx.strokeStyle = pal.accent;
            ctx.lineWidth = 1.2;
            ctx.setLineDash([5, 3]);
            ctx.beginPath();
            corners.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
            ctx.closePath();
            ctx.stroke();
            ctx.restore();

            // Stilk op til rotationshåndtag
            const rotGrip = grips.find((g) => g.id === 'rotate');
            const topMid = toScreen(
              view,
              rotatePoint({ x: (b.minX + b.maxX) / 2, y: b.minY }, c, frame.angle)
            );
            if (rotGrip) {
              ctx.save();
              ctx.strokeStyle = pal.accent;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(topMid.x, topMid.y);
              ctx.lineTo(rotGrip.at.x, rotGrip.at.y);
              ctx.stroke();
              ctx.restore();
            }
          } else {
            const [a, b] = lineEnds(singleLine);
            const mid = toScreen(view, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
            const rotGrip = grips.find((g) => g.id === 'rotate');
            if (rotGrip) {
              ctx.save();
              ctx.strokeStyle = pal.accent;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(mid.x, mid.y);
              ctx.lineTo(rotGrip.at.x, rotGrip.at.y);
              ctx.stroke();
              ctx.restore();
            }
          }

          for (const g of grips) {
            const isHover = hoveredGripRef.current?.id === g.id;
            ctx.save();
            ctx.fillStyle = isHover ? pal.accentFill : pal.surface;
            ctx.strokeStyle = pal.accent;
            ctx.lineWidth = isHover ? 2 : 1.5;
            if (g.id === 'rotate' || g.id === 'p1' || g.id === 'p2') {
              ctx.beginPath();
              ctx.arc(g.at.x, g.at.y, gripHalf + 1, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            } else {
              ctx.fillRect(g.at.x - gripHalf, g.at.y - gripHalf, gripHalf * 2, gripHalf * 2);
              ctx.strokeRect(g.at.x - gripHalf, g.at.y - gripHalf, gripHalf * 2, gripHalf * 2);
            }
            ctx.restore();
          }
        }
      }
    }

    // Gummibåndsmarkering
    if (marqueeRef.current) {
      const a = toScreen(view, marqueeRef.current.a);
      const b = toScreen(view, marqueeRef.current.b);
      ctx.save();
      ctx.fillStyle = pal.accent;
      ctx.globalAlpha = 0.12;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.restore();
    }

    // Magnetiske snap-hjælpelinjer
    const sg = smartGuidesRef.current;
    if (sg.x !== undefined || sg.y !== undefined) {
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      if (sg.x !== undefined) {
        const sx = bx + sg.x * view.scale;
        ctx.moveTo(sx, RULER);
        ctx.lineTo(sx, ch);
      }
      if (sg.y !== undefined) {
        const sy = by + sg.y * view.scale;
        ctx.moveTo(RULER, sy);
        ctx.lineTo(cw, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Aktiv penne-tegning
    if (penPointsRef.current.length > 0) {
      const pts = penPointsRef.current;
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      pts.forEach((pt, i) => {
        const sp = toScreen(view, pt);
        if (i === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      const curSp = toScreen(view, cursorMmRef.current);
      ctx.lineTo(curSp.x, curSp.y);
      ctx.stroke();
      pts.forEach((pt, i) => {
        const sp = toScreen(view, pt);
        ctx.fillStyle = i === 0 && pts.length >= 3 ? pal.ok : pal.surface;
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, i === 0 && pts.length >= 3 ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      ctx.restore();
    }

    // Mål-værktøj
    if (measureRef.current) {
      const { a, b } = measureRef.current;
      const sa = toScreen(view, a);
      const sb = toScreen(view, b);
      const corner = toScreen(view, { x: b.x, y: a.y });
      ctx.save();
      ctx.strokeStyle = pal.text3;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(corner.x, corner.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = pal.warn;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();

      for (const p of [sa, sb]) {
        ctx.fillStyle = pal.warn;
        ctx.strokeStyle = pal.surface;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      const lines = measureLabel(a, b);
      drawRoundedPill(ctx, lines, (sa.x + sb.x) / 2 + 12, (sa.y + sb.y) / 2 - 22, pal);
    }

    // Flyt laserhoved-målmarkør
    if (curTool === 'move-laser' && curMode === 'laser' && cursorScreenRef.current) {
      const sc = cursorScreenRef.current;
      if (sc.x >= RULER && sc.y >= RULER) {
        const mm = cursorMmRef.current;
        const machX = mm.x;
        const machY = curBed.height - mm.y;
        const inside = machX >= 0 && machX <= curBed.width && machY >= 0 && machY <= curBed.height;
        ctx.save();
        ctx.strokeStyle = inside ? pal.accent : pal.warn;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, 10, 0, Math.PI * 2);
        ctx.moveTo(sc.x - 16, sc.y);
        ctx.lineTo(sc.x + 16, sc.y);
        ctx.moveTo(sc.x, sc.y - 16);
        ctx.lineTo(sc.x, sc.y + 16);
        ctx.stroke();
        ctx.restore();
        drawRoundedPill(
          ctx,
          [`X ${formatNumber(machX, 1)} · Y ${formatNumber(machY, 1)} mm`],
          sc.x + 14,
          sc.y + 14,
          pal
        );
      }
    }

    // Live mål-pille ved tegning eller rotation
    const curDrag = dragRef.current;
    if (curDrag?.kind === 'draw' && draftShapeRef.current && cursorScreenRef.current) {
      const text = draftDimensions(draftShapeRef.current);
      if (text) drawRoundedPill(ctx, [text], cursorScreenRef.current.x + 14, cursorScreenRef.current.y + 14, pal);
    } else if (curDrag?.kind === 'rotate' && cursorScreenRef.current) {
      const total = ((curDrag.baseRotation + curDrag.deltaDeg) % 360 + 360) % 360;
      drawRoundedPill(ctx, [`${formatNumber(total, 1)}°`], cursorScreenRef.current.x + 14, cursorScreenRef.current.y - 26, pal);
    }

    ctx.restore();

    // Linealer (top og venstre)
    ctx.fillStyle = pal.surface;
    ctx.fillRect(0, 0, cw, RULER);
    ctx.fillRect(0, 0, RULER, ch);
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER - 0.5);
    ctx.lineTo(cw, RULER - 0.5);
    ctx.moveTo(RULER - 0.5, 0);
    ctx.lineTo(RULER - 0.5, ch);
    ctx.stroke();

    const labelStep = niceStep(view.scale, 58);
    const tickStep = labelStep / 5;
    ctx.fillStyle = pal.text3;
    ctx.strokeStyle = pal.lineStrong;
    ctx.font = `10px ${pal.mono}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    const startX = Math.floor((RULER - bx) / view.scale / tickStep) * tickStep;
    const endX = Math.ceil((cw - bx) / view.scale / tickStep) * tickStep;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += tickStep) {
      const sx = bx + x * view.scale;
      if (sx < RULER) continue;
      const major = Math.abs(x / labelStep - Math.round(x / labelStep)) < 1e-6;
      const px = Math.round(sx) + 0.5;
      ctx.moveTo(px, major ? RULER - 8 : RULER - 4);
      ctx.lineTo(px, RULER);
      if (major) ctx.fillText(String(Math.round(x)), sx + 3, 4);
    }
    const startY = Math.floor((RULER - by) / view.scale / tickStep) * tickStep;
    const endY = Math.ceil((ch - by) / view.scale / tickStep) * tickStep;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = startY; y <= endY; y += tickStep) {
      const sy = by + y * view.scale;
      if (sy < RULER) continue;
      const major = Math.abs(y / labelStep - Math.round(y / labelStep)) < 1e-6;
      const py = Math.round(sy) + 0.5;
      ctx.moveTo(major ? RULER - 7 : RULER - 4, py);
      ctx.lineTo(RULER, py);
      if (major) {
        ctx.save();
        ctx.translate(8, sy + 3);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(String(Math.round(y)), 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();

    // Markører for hjælpelinjer i linealerne
    if (rGuides.x.length || rGuides.y.length) {
      ctx.fillStyle = pal.accent;
      for (const gxMm of rGuides.x) {
        const sx = bx + gxMm * view.scale;
        if (sx < RULER) continue;
        ctx.fillRect(sx - 2, RULER - 6, 4, 6);
      }
      for (const gyMm of rGuides.y) {
        const sy = by + gyMm * view.scale;
        if (sy < RULER) continue;
        ctx.fillRect(RULER - 6, sy - 2, 6, 4);
      }
    }

    // Hjørnefelt med "mm"
    ctx.fillStyle = pal.surface;
    ctx.fillRect(0, 0, RULER - 1, RULER - 1);
    ctx.fillStyle = pal.text3;
    ctx.font = `10px ${pal.sans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('mm', RULER / 2 - 0.5, RULER / 2);
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      draw();
    });
  }, [draw]);

  const applyFit = useCallback(() => {
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;
    const b = stateRef.current.bed;
    const overlaidPanel =
      ui.get().panelOpen && window.innerWidth >= 700 && window.innerWidth < 1100
        ? Math.min(348, Math.max(0, width - 56))
        : 0;
    const fitWidth = Math.max(200, width - overlaidPanel);
    viewRef.current = fitView({ minX: 0, minY: 0, maxX: b.width, maxY: b.height }, fitWidth, height, 24);
    hasFitRef.current = true;
    scheduleDraw();
    updateReadout();
  }, [scheduleDraw, updateReadout]);

  // Synkronisér tema-farver ved temaskift eller maskineskift
  useEffect(() => {
    paletteRef.current = readPalette(wrapRef.current);
    scheduleDraw();
  }, [shownTheme, mode, scheduleDraw]);

  // Gentegn ved ændringer fra tilstandslagrene
  useEffect(() => {
    scheduleDraw();
  }, [shapes, layers, selected, tool, snapGrid, laser, laserOptionsRaw, vinyl, machines, activeLaserId, mode, scheduleDraw]);

  // Tilpasning ved fitNonce
  useEffect(() => {
    if (fitNonce > 0) applyFit();
  }, [fitNonce, applyFit]);

  // Ryd værktøjstilstand ved skift af værktøj eller tilstand
  useEffect(() => {
    if (tool !== 'pen' && penPointsRef.current.length > 0) {
      penPointsRef.current = [];
      scheduleDraw();
    }
    if (tool !== 'measure' && measureRef.current) {
      measureRef.current = null;
      scheduleDraw();
    }
    if (tool !== 'node') {
      selectedNodeRef.current = null;
      hoveredNodeRef.current = null;
      hoveredSegRef.current = null;
      scheduleDraw();
    }
  }, [tool, scheduleDraw]);

  useEffect(() => {
    if (mode === 'vinyl' && tool === 'move-laser') setTool('select');
  }, [mode, tool]);

  // Reaktiv hentning af tekstomrids fra serveren
  const textKey = shapes
    .filter((s): s is TextShape => s.kind === 'text')
    .map((s) =>
      [s.id, s.text, s.fontFamily, s.fontSize, s.bold ? 1 : 0, s.italic ? 1 : 0, s.letterSpacing || 0, s.lineHeight || 1.2, s.align || 'left'].join('\x1f')
    )
    .join('\x1e');

  useEffect(() => {
    return subscribeTextOutlines(() => {
      forgetShapes();
      scheduleDraw();
    });
  }, [scheduleDraw]);

  useEffect(() => {
    const texts = shapes.filter((s): s is TextShape => s.kind === 'text' && s.text.trim() !== '');
    if (!texts.length) {
      failedTextIdsRef.current.clear();
      return;
    }
    let alive = true;
    void ensureTextOutlines(texts).then(({ failed }) => {
      if (!alive) return;
      failedTextIdsRef.current = new Set(failed.map((t) => t.id));
      forgetShapes();
      scheduleDraw();
    });
    return () => {
      alive = false;
    };
  }, [textKey, scheduleDraw]); // eslint-disable-line react-hooks/exhaustive-deps

  // Kamera-stillbillede og kalibrering fra localStorage
  const syncCameraCal = useCallback(() => {
    const { raw, cal } = readCameraCalibration();
    if (raw !== camCalRawRef.current) {
      camCalRawRef.current = raw;
      camCalRef.current = cal;
      scheduleDraw();
    }
  }, [scheduleDraw]);

  useEffect(() => {
    syncCameraCal();
    if (!cameraOverlay || mode !== 'laser') {
      camImgRef.current = null;
      scheduleDraw();
      return;
    }
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      camImgRef.current = img;
      scheduleDraw();
    };
    img.onerror = () => {
      if (!alive) return;
      camImgRef.current = null;
      scheduleDraw();
    };
    img.src = `/api/laser/camera/still?t=${cameraNonce || Date.now()}`;

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'kerfbound-camera-cal-v1' || e.key === null) syncCameraCal();
    };
    window.addEventListener('storage', onStorage);
    const pollCal = window.setInterval(syncCameraCal, 500);
    return () => {
      alive = false;
      window.removeEventListener('storage', onStorage);
      window.clearInterval(pollCal);
    };
  }, [cameraOverlay, mode, cameraNonce, syncCameraCal, scheduleDraw]);

  // ResizeObserver på containeren
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const measure = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(0, Math.round(rect.width));
      const height = Math.max(0, Math.round(rect.height));
      sizeRef.current = { width, height, dpr };
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      if (!hasFitRef.current && width > 40 && height > 40) applyFit();
      else scheduleDraw();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      if (readoutRafRef.current) window.cancelAnimationFrame(readoutRafRef.current);
    };
  }, [applyFit, scheduleDraw]);

  // Mellemrum til panorering, Enter til penneafslutning, Escape til pen/mål og Delete til punkter
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen() || ui.get().dialog) return;
      if (isTypingTarget(e.target)) return;

      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        spaceHeldRef.current = true;
        if (canvasRef.current) canvasRef.current.style.cursor = 'grab';
        return;
      }

      if (stateRef.current.tool === 'pen' && penPointsRef.current.length > 0) {
        if (e.key === 'Enter' && penPointsRef.current.length >= 2) {
          e.preventDefault();
          e.stopPropagation();
          finishPen(false);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          penPointsRef.current = [];
          scheduleDraw();
          setTool('select');
          return;
        }
      }

      if (stateRef.current.tool === 'measure' && e.key === 'Escape' && measureRef.current) {
        e.preventDefault();
        measureRef.current = null;
        scheduleDraw();
        return;
      }

      if (
        stateRef.current.tool === 'node' &&
        selectedNodeRef.current &&
        (e.key === 'Delete' || e.key === 'Backspace')
      ) {
        const node = selectedNodeRef.current;
        const target = work().shapes.find((s) => s.id === node.shapeId);
        if (target && target.kind === 'path' && !target.locked) {
          e.preventDefault();
          e.stopPropagation();
          const nextPath = deleteNode(target, node.index);
          if (nextPath === target) {
            notify(
              target.closed ? 'En lukket sti skal have mindst 3 punkter.' : 'En åben sti skal have mindst 2 punkter.',
              'info'
            );
            return;
          }
          selectedNodeRef.current = null;
          editShapes(work().shapes.map((s) => (s.id === target.id ? nextPath : s)), { select: [target.id] });
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeldRef.current = false;
        if (canvasRef.current) canvasRef.current.style.cursor = '';
      }
    };

    const onBlur = () => {
      spaceHeldRef.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = '';
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [scheduleDraw]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ikke-passiv wheel (trackpad 2-finger pan + pinch-zoom + musehjul) og Safari gesture*
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const at = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const isMouseWheel =
        !e.ctrlKey &&
        !e.metaKey &&
        (e.deltaMode !== 0 ||
          (e.deltaX === 0 && Math.abs(e.deltaY) >= 100 && e.deltaY % 10 === 0 && Number.isInteger(e.deltaY)));
      if (e.ctrlKey || e.metaKey || isMouseWheel) {
        const clamped = Math.max(-120, Math.min(120, e.deltaY));
        const factor = e.ctrlKey || e.metaKey ? Math.exp(-clamped * 0.008) : e.deltaY < 0 ? 1.14 : 1 / 1.14;
        viewRef.current = zoomAt(viewRef.current, at, factor);
      } else {
        viewRef.current = {
          ...viewRef.current,
          x: viewRef.current.x - e.deltaX,
          y: viewRef.current.y - e.deltaY,
        };
      }
      cursorMmRef.current = toMm(viewRef.current, at);
      scheduleDraw();
      updateReadout();
    };

    type SafariGestureEvent = Event & { scale: number; clientX?: number; clientY?: number };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseScaleRef.current = viewRef.current.scale;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as SafariGestureEvent;
      const rect = canvas.getBoundingClientRect();
      const at = {
        x: (ge.clientX ?? rect.left + rect.width / 2) - rect.left,
        y: (ge.clientY ?? rect.top + rect.height / 2) - rect.top,
      };
      const targetScale = gestureBaseScaleRef.current * (ge.scale || 1);
      const factor = targetScale / viewRef.current.scale;
      viewRef.current = zoomAt(viewRef.current, at, factor);
      scheduleDraw();
      updateReadout();
    };
    const onGestureEnd = (e: Event) => e.preventDefault();

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('gesturestart', onGestureStart, { passive: false });
    canvas.addEventListener('gesturechange', onGestureChange, { passive: false });
    canvas.addEventListener('gestureend', onGestureEnd, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('gesturestart', onGestureStart);
      canvas.removeEventListener('gesturechange', onGestureChange);
      canvas.removeEventListener('gestureend', onGestureEnd);
    };
  }, [scheduleDraw, updateReadout]);

  const finishPen = (closed: boolean) => {
    let pts = [...penPointsRef.current];
    if (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.1) pts.pop();
    }
    penPointsRef.current = [];
    if (pts.length < (closed ? 3 : 2)) {
      scheduleDraw();
      setTool('select');
      return;
    }
    const { activeLayer: al, layers: ls, mode: m, shapes: list } = stateRef.current;
    const layerId = layerForNew('path', m, al, ls);
    const created: PathShape = {
      id: uid(),
      name: closed ? 'Lukket sti' : 'Tegnet sti',
      kind: 'path',
      layerId,
      rotation: 0,
      points: pts,
      closed,
    };
    editShapes([...list, created], { select: [created.id] });
    setTool('select');
  };

  const findShapeAt = (worldMm: Point, list = currentShapes()): CadShape | null => {
    const { layers: ls, mode: m } = stateRef.current;
    const tol = (isCoarsePointer() ? 12 : 6) / viewRef.current.scale;
    const visible = visibleShapesOf(list);
    return hitTest(visible, worldMm, tol, (s) => {
      const l = ls[s.layerId];
      return m === 'laser' && Boolean(l && !l.isTool && (l.mode === 'fill' || l.mode === 'offset-fill'));
    });
  };

  const findNodeAt = (screenPt: Point, list = currentShapes()): { shape: PathShape | LineShape; index: number } | null => {
    const sel = new Set(stateRef.current.selected);
    const view = viewRef.current;
    const radius = isCoarsePointer() ? 16 : 9;
    let best: { shape: PathShape | LineShape; index: number } | null = null;
    let bestD = radius;
    for (const s of list) {
      if (!sel.has(s.id) || s.hidden || s.locked) continue;
      if (s.kind === 'path') {
        const pts = nodePoints(s);
        for (let i = 0; i < pts.length; i++) {
          const sp = toScreen(view, pts[i]);
          const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
          if (d <= bestD) {
            bestD = d;
            best = { shape: s, index: i };
          }
        }
      } else if (s.kind === 'line') {
        const idx = hitLineEndpoints(s, screenPt, view, bestD);
        if (idx !== null) {
          const sp = toScreen(view, lineEnds(s)[idx]);
          bestD = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
          best = { shape: s, index: idx };
        }
      }
    }
    return best;
  };

  const findSegmentAt = (worldMm: Point, list = currentShapes()): { shape: PathShape; index: number; point: Point } | null => {
    const sel = new Set(stateRef.current.selected);
    const tol = (isCoarsePointer() ? 12 : 7) / viewRef.current.scale;
    let best: { shape: PathShape; index: number; point: Point; dist: number } | null = null;
    for (const s of list) {
      if (!sel.has(s.id) || s.hidden || s.locked || s.kind !== 'path') continue;
      const clean = cleanPath(s);
      const pts = nodePoints(clean);
      const segCount = clean.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const hit = projectToSegment(worldMm, a, b);
        if (hit.dist <= tol && (!best || hit.dist < best.dist)) {
          best = { shape: clean, index: i, point: hit.point, dist: hit.dist };
        }
      }
    }
    return best ? { shape: best.shape, index: best.index, point: best.point } : null;
  };

  const findGuideAt = (screenPt: Point): { axis: 'x' | 'y'; index: number } | null => {
    const view = viewRef.current;
    const tol = isCoarsePointer() ? 10 : 5;
    for (let i = 0; i < rulerGuidesRef.current.x.length; i++) {
      const sx = view.x + rulerGuidesRef.current.x[i] * view.scale;
      if (Math.abs(screenPt.x - sx) <= tol) return { axis: 'x', index: i };
    }
    for (let i = 0; i < rulerGuidesRef.current.y.length; i++) {
      const sy = view.y + rulerGuidesRef.current.y[i] * view.scale;
      if (Math.abs(screenPt.y - sy) <= tol) return { axis: 'y', index: i };
    }
    return null;
  };

  const openTextEditor = async (shape: TextShape) => {
    if (shape.locked) return;
    if (shape.text.includes('\n')) {
      const sp = toScreen(viewRef.current, { x: shape.x, y: shape.y });
      const { width, height } = sizeRef.current;
      setMultilineEdit({
        shapeId: shape.id,
        text: shape.text,
        left: Math.max(RULER + 8, Math.min(width - 332, sp.x)),
        top: Math.max(RULER + 8, Math.min(height - 160, sp.y)),
      });
      return;
    }
    const nextText = await promptDialog({
      title: 'Ret tekst',
      confirm: 'Gem',
      input: { label: 'Tekst', value: shape.text, placeholder: 'Skriv teksten her' },
    });
    if (nextText === null) return;
    const trimmed = nextText.trim();
    if (!trimmed) return;
    const list = work().shapes;
    editShapes(
      list.map((s) => {
        if (s.id !== shape.id || s.kind !== 'text') return s;
        return { ...s, text: nextText, name: hasAutoName(s) ? textName(nextText) : s.name };
      }),
      { select: [shape.id] }
    );
  };

  const openCanvasContextMenu = (clientX: number, clientY: number, screenPt: Point) => {
    const world = toMm(viewRef.current, screenPt);
    const curTool = stateRef.current.tool;
    const list = currentShapes();

    if (curTool === 'node') {
      const node = findNodeAt(screenPt, list);
      if (node && node.shape.kind === 'path') {
        const path = cleanPath(node.shape);
        selectedNodeRef.current = { shapeId: path.id, index: node.index };
        scheduleDraw();
        const canDelete = path.points.length > (path.closed ? 3 : 2);
        const entries: MenuEntry[] = [
          {
            label: 'Slet punkt',
            icon: <Trash2 size={16} />,
            danger: true,
            disabled: !canDelete,
            onSelect: () => {
              const next = deleteNode(path, node.index);
              selectedNodeRef.current = null;
              editShapes(work().shapes.map((s) => (s.id === path.id ? next : s)), { select: [path.id] });
            },
          },
          {
            label: 'Indsæt punkt efter',
            icon: <Plus size={16} />,
            disabled: !path.closed && node.index === path.points.length - 1,
            onSelect: () => {
              const next = insertNode(path, node.index);
              selectedNodeRef.current = { shapeId: path.id, index: node.index + 1 };
              editShapes(work().shapes.map((s) => (s.id === path.id ? next : s)), { select: [path.id] });
            },
          },
          {
            label: path.closed ? 'Åbn sti' : 'Luk sti',
            icon: <Spline size={16} />,
            disabled: !path.closed && path.points.length < 3,
            onSelect: () => {
              const next = setPathClosed(path, !path.closed);
              editShapes(work().shapes.map((s) => (s.id === path.id ? next : s)), { select: [path.id] });
            },
          },
          'separator',
          item('delete'),
        ];
        setContextMenu({ kind: 'node', x: clientX, y: clientY, entries });
        return;
      }

      const seg = findSegmentAt(world, list);
      if (seg) {
        const entries: MenuEntry[] = [
          {
            label: 'Indsæt punkt her',
            icon: <Plus size={16} />,
            onSelect: () => {
              const inserted = insertNode(seg.shape, seg.index);
              const moved = moveNode(inserted, seg.index + 1, seg.point);
              selectedNodeRef.current = { shapeId: seg.shape.id, index: seg.index + 1 };
              editShapes(work().shapes.map((s) => (s.id === seg.shape.id ? moved : s)), { select: [seg.shape.id] });
            },
          },
        ];
        setContextMenu({ kind: 'node', x: clientX, y: clientY, entries });
        return;
      }
    }

    const hit = findShapeAt(world, list);
    if (hit && !work().selected.includes(hit.id)) {
      select(expandSelection(list, [hit.id]));
    }

    const hasSel = work().selected.length > 0;
    const pasteItem = item('paste', { onSelect: () => paste(world) });
    const hasGuides = rulerGuidesRef.current.x.length > 0 || rulerGuidesRef.current.y.length > 0;

    const entries: MenuEntry[] = hasSel
      ? [
          ...items('cut', 'copy'),
          pasteItem,
          ...items(
            'duplicate', 'separator',
            'group', 'ungroup', 'lock', 'separator',
            'center', 'mirrorH', 'mirrorV', 'rotate90', 'separator',
            'union', 'subtract', 'offset', 'toPath', 'trace', 'mask', 'hole', 'dedupe', 'separator',
            'otherMode', 'delete'
          ),
        ]
      : [
          pasteItem,
          item('selectAll'),
          'separator',
          ...items('import', 'templates', 'generators', 'separator', 'fit', 'snap'),
          ...(hasGuides
            ? [
                'separator' as const,
                {
                  label: 'Ryd hjælpelinjer',
                  icon: <Trash2 size={16} />,
                  onSelect: () => {
                    rulerGuidesRef.current = { x: [], y: [] };
                    scheduleDraw();
                  },
                },
              ]
            : []),
        ];
    setContextMenu({ kind: 'canvas', x: clientX, y: clientY, world, entries });
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = 0;
    }
    longPressStartRef.current = null;
  };

  const cancelActiveDrag = () => {
    dragRef.current = null;
    previewShapesRef.current = null;
    draftShapeRef.current = null;
    marqueeRef.current = null;
    smartGuidesRef.current = {};
    scheduleDraw();
  };

  const updateCursor = (screenPt: Point) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (dragRef.current?.kind === 'pan' || dragRef.current?.kind === 'pinch') {
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (spaceHeldRef.current) {
      canvas.style.cursor = 'grab';
      return;
    }
    if (screenPt.y < RULER && screenPt.x >= RULER) {
      canvas.style.cursor = 'col-resize';
      return;
    }
    if (screenPt.x < RULER && screenPt.y >= RULER) {
      canvas.style.cursor = 'row-resize';
      return;
    }
    if (screenPt.x < RULER && screenPt.y < RULER) {
      canvas.style.cursor = 'pointer';
      return;
    }
    const curTool = stateRef.current.tool;
    if (curTool === 'select') {
      const hg = hoveredGripRef.current;
      if (hg) {
        const frame = selectionFrame(currentShapes(), stateRef.current.selected);
        canvas.style.cursor = gripCursor(hg.id, frame?.angle ?? 0);
        return;
      }
      const guide = hoveredGuideRef.current;
      if (guide) {
        canvas.style.cursor = guide.axis === 'x' ? 'ew-resize' : 'ns-resize';
        return;
      }
      canvas.style.cursor = 'default';
      return;
    }
    if (curTool === 'node') {
      canvas.style.cursor = hoveredNodeRef.current ? 'move' : hoveredSegRef.current ? 'copy' : 'default';
      return;
    }
    canvas.style.cursor = 'crosshair';
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (contextMenu) setContextMenu(null);
    if (e.button === 2) return;
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const screenPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const rawMm = toMm(viewRef.current, screenPt);
    cursorScreenRef.current = screenPt;
    cursorMmRef.current = rawMm;

    pointersRef.current.set(e.pointerId, screenPt);
    canvas.setPointerCapture(e.pointerId);

    // To fingre: skift til knib-zoom og panorering
    if (pointersRef.current.size === 2) {
      clearLongPress();
      cancelActiveDrag();
      const [p1, p2] = Array.from(pointersRef.current.values());
      const startMid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const startDist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      dragRef.current = { kind: 'pinch', startMid, startDist, origView: { ...viewRef.current } };
      return;
    }
    if (pointersRef.current.size > 2) return;

    // Langt tryk på touch åbner højrekliksmenu
    if (e.pointerType === 'touch' && e.button === 0 && screenPt.x >= RULER && screenPt.y >= RULER) {
      clearLongPress();
      longPressStartRef.current = { id: e.pointerId, screen: screenPt, client: { x: e.clientX, y: e.clientY } };
      longPressTimerRef.current = window.setTimeout(() => {
        const lp = longPressStartRef.current;
        if (!lp) return;
        clearLongPress();
        cancelActiveDrag();
        openCanvasContextMenu(lp.client.x, lp.client.y, lp.screen);
      }, 520);
    }

    // Mellem-mus eller Space -> panorering
    if (e.button === 1 || spaceHeldRef.current) {
      clearLongPress();
      dragRef.current = { kind: 'pan', startScreen: screenPt, origView: { ...viewRef.current } };
      updateCursor(screenPt);
      return;
    }
    if (e.button !== 0) return;

    // Linealer: opret eller flyt hjælpelinje (dobbeltklik rydder i onDoubleClick)
    if (screenPt.y < RULER && screenPt.x >= RULER) {
      if (e.detail >= 2) return;
      const existing = rulerGuidesRef.current.x.findIndex(
        (gx) => Math.abs(viewRef.current.x + gx * viewRef.current.scale - screenPt.x) <= 6
      );
      if (existing >= 0) {
        dragRef.current = { kind: 'guide', axis: 'x', index: existing, isNew: false, origValue: rulerGuidesRef.current.x[existing] };
      } else {
        const val = Number(rawMm.x.toFixed(1));
        rulerGuidesRef.current = { ...rulerGuidesRef.current, x: [...rulerGuidesRef.current.x, val] };
        dragRef.current = { kind: 'guide', axis: 'x', index: rulerGuidesRef.current.x.length - 1, isNew: true, origValue: val };
      }
      scheduleDraw();
      return;
    }
    if (screenPt.x < RULER && screenPt.y >= RULER) {
      if (e.detail >= 2) return;
      const existing = rulerGuidesRef.current.y.findIndex(
        (gy) => Math.abs(viewRef.current.y + gy * viewRef.current.scale - screenPt.y) <= 6
      );
      if (existing >= 0) {
        dragRef.current = { kind: 'guide', axis: 'y', index: existing, isNew: false, origValue: rulerGuidesRef.current.y[existing] };
      } else {
        const val = Number(rawMm.y.toFixed(1));
        rulerGuidesRef.current = { ...rulerGuidesRef.current, y: [...rulerGuidesRef.current.y, val] };
        dragRef.current = { kind: 'guide', axis: 'y', index: rulerGuidesRef.current.y.length - 1, isNew: true, origValue: val };
      }
      scheduleDraw();
      return;
    }
    if (screenPt.x < RULER && screenPt.y < RULER) return;

    const { tool: curTool, mode: curMode, bed: curBed, shapes: list, selected: curSel } = stateRef.current;

    if (curTool === 'move-laser' && curMode === 'laser') {
      clearLongPress();
      const machX = rawMm.x;
      const machY = curBed.height - rawMm.y;
      if (machX < 0 || machX > curBed.width || machY < 0 || machY > curBed.height) {
        notify('Punktet ligger uden for laserens bord.', 'warn');
        return;
      }
      void moveLaserTo(Number(machX.toFixed(2)), Number(machY.toFixed(2)));
      return;
    }

    if (curTool === 'measure') {
      clearLongPress();
      const pt = snapIfOn(rawMm).point;
      if (measureRef.current?.awaitingSecond) {
        measureRef.current = { a: measureRef.current.a, b: pt, awaitingSecond: false };
        scheduleDraw();
        return;
      }
      measureRef.current = { a: pt, b: pt, awaitingSecond: false };
      dragRef.current = { kind: 'measure', startScreen: screenPt, startMm: pt, moved: false };
      scheduleDraw();
      return;
    }

    if (curTool === 'text') {
      clearLongPress();
      canvas.releasePointerCapture(e.pointerId);
      pointersRef.current.delete(e.pointerId);
      const pt = snapIfOn(rawMm).point;
      void promptDialog({
        title: 'Skriv tekst',
        confirm: 'Indsæt',
        input: { label: 'Tekst', value: '', placeholder: 'Skriv din tekst her' },
      }).then((entered) => {
        if (!entered || !entered.trim()) return;
        const w = work();
        const layerId = layerForNew('text', curMode, w.activeLayer, w.layers);
        const shape = { ...newText(pt, layerId), text: entered, name: textName(entered) };
        editShapes([...w.shapes, shape], { select: [shape.id] });
        setTool('select');
      });
      return;
    }

    if (curTool === 'pen') {
      clearLongPress();
      if (e.detail >= 2) return; // afsluttes i onDoubleClick
      const pts = penPointsRef.current;
      if (pts.length >= 3) {
        const startSp = toScreen(viewRef.current, pts[0]);
        if (Math.hypot(screenPt.x - startSp.x, screenPt.y - startSp.y) <= (isCoarsePointer() ? 18 : 10)) {
          finishPen(true);
          return;
        }
      }
      let next = snapIfOn(rawMm).point;
      if (e.shiftKey && pts.length > 0) next = constrainAngle(pts[pts.length - 1], next, 45);
      penPointsRef.current = [...pts, next];
      scheduleDraw();
      return;
    }

    if (curTool === 'node') {
      const node = findNodeAt(screenPt, list);
      if (node) {
        selectedNodeRef.current = { shapeId: node.shape.id, index: node.index };
        const others = visibleShapesOf(list)
          .filter((s) => s.id !== node.shape.id)
          .map((s) => boundsOf(s));
        dragRef.current = {
          kind: 'node-move',
          shapeId: node.shape.id,
          shapeKind: node.shape.kind,
          nodeIndex: node.index,
          origShapes: list,
          basePath: node.shape.kind === 'path' ? node.shape : undefined,
          guides: buildGuides(others, curBed, rulerGuidesRef.current),
          moved: false,
        };
        scheduleDraw();
        return;
      }

      const seg = findSegmentAt(rawMm, list);
      if (seg && e.detail === 1) {
        const inserted = insertNode(seg.shape, seg.index);
        const placed = moveNode(inserted, seg.index + 1, seg.point);
        const nextShapes = list.map((s) => (s.id === seg.shape.id ? placed : s));
        previewShapesRef.current = nextShapes;
        selectedNodeRef.current = { shapeId: seg.shape.id, index: seg.index + 1 };
        const others = visibleShapesOf(list)
          .filter((s) => s.id !== seg.shape.id)
          .map((s) => boundsOf(s));
        dragRef.current = {
          kind: 'node-insert',
          shapeId: seg.shape.id,
          shapeKind: 'path',
          nodeIndex: seg.index + 1,
          origShapes: list,
          basePath: inserted,
          guides: buildGuides(others, curBed, rulerGuidesRef.current),
          moved: true,
        };
        scheduleDraw();
        return;
      }

      const hit = findShapeAt(rawMm, list);
      selectedNodeRef.current = null;
      select(hit ? expandSelection(list, [hit.id]) : []);
      scheduleDraw();
      return;
    }

    if (curTool === 'select') {
      const selShapes = list.filter((s) => curSel.includes(s.id));
      const free = selShapes.filter((s) => !s.locked);
      const frame = free.length ? selectionFrame(list, curSel) : null;
      if (frame) {
        const singleLine = free.length === 1 && free[0].kind === 'line' ? free[0] : null;
        const grips = gripsFor(frame, singleLine, viewRef.current, isCoarsePointer());
        const b = frame.box;
        const local = rotatePoint(rawMm, frame.center, -frame.angle);
        const insideFrame =
          local.x >= b.minX && local.x <= b.maxX && local.y >= b.minY && local.y <= b.maxY;
        const gId = gripAt(grips, screenPt, isCoarsePointer() ? 22 : 11, insideFrame);
        if (gId) {
          clearLongPress();
          if (gId === 'rotate') {
            dragRef.current = {
              kind: 'rotate',
              center: frame.center,
              startAngle: Math.atan2(rawMm.y - frame.center.y, rawMm.x - frame.center.x),
              baseRotation: selectionRotation(list, curSel),
              origShapes: list,
              selectIds: curSel,
              deltaDeg: 0,
              moved: false,
            };
          } else if ((gId === 'p1' || gId === 'p2') && singleLine) {
            const others = visibleShapesOf(list)
              .filter((s) => s.id !== singleLine.id)
              .map((s) => boundsOf(s));
            dragRef.current = {
              kind: 'line-end',
              lineId: singleLine.id,
              endIndex: gId === 'p1' ? 0 : 1,
              origShapes: list,
              selectIds: curSel,
              guides: buildGuides(others, curBed, rulerGuidesRef.current),
              moved: false,
            };
          } else {
            dragRef.current = {
              kind: 'resize',
              handle: gId as Handle,
              origShapes: list,
              selectIds: curSel,
              moved: false,
            };
          }
          return;
        }
      }

      const hit = findShapeAt(rawMm, list);
      if (hit) {
        const groupIds = expandSelection(list, [hit.id]);
        if (e.shiftKey) {
          const allIn = groupIds.every((id) => curSel.includes(id));
          const nextSel = allIn
            ? curSel.filter((id) => !groupIds.includes(id))
            : Array.from(new Set([...curSel, ...groupIds]));
          select(nextSel);
          return;
        }
        const nextSel = curSel.includes(hit.id) ? curSel : groupIds;
        if (nextSel !== curSel) select(nextSel);

        const movingSet = new Set(nextSel);
        const lockedGroups = new Set(
          list.filter((s) => movingSet.has(s.id) && s.locked && s.groupId).map((s) => s.groupId)
        );
        const canMove = list.some(
          (s) => movingSet.has(s.id) && !s.locked && !(s.groupId && lockedGroups.has(s.groupId))
        );
        const origBox = selectionBox(list, nextSel);
        if (canMove && origBox) {
          const others = visibleShapesOf(list)
            .filter((s) => !movingSet.has(s.id))
            .map((s) => boundsOf(s));
          dragRef.current = {
            kind: 'move',
            startMm: rawMm,
            origShapes: list,
            origBox,
            selectIds: nextSel,
            guides: buildGuides(others, curBed, rulerGuidesRef.current),
            moved: false,
          };
        }
        return;
      }

      // Hvis der ikke rammes et håndtag eller en figur: tjek om brugeren tager fat i en hjælpelinje
      const guide = findGuideAt(screenPt);
      if (guide) {
        clearLongPress();
        const val = guide.axis === 'x' ? rulerGuidesRef.current.x[guide.index] : rulerGuidesRef.current.y[guide.index];
        dragRef.current = { kind: 'guide', axis: guide.axis, index: guide.index, isNew: false, origValue: val };
        return;
      }

      if (!e.shiftKey) select([]);
      marqueeRef.current = { a: rawMm, b: rawMm };
      dragRef.current = {
        kind: 'marquee',
        startMm: rawMm,
        currMm: rawMm,
        origSelected: e.shiftKey ? curSel : [],
        additive: e.shiftKey,
      };
      scheduleDraw();
      return;
    }

    // Tegneværktøjer: rect, ellipse, polygon, line
    if (isDrawTool(curTool)) {
      clearLongPress();
      const startMm = snapIfOn(rawMm).point;
      dragRef.current = { kind: 'draw', tool: curTool, startMm };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const screenPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const rawMm = toMm(viewRef.current, screenPt);
    cursorScreenRef.current = screenPt;
    cursorMmRef.current = rawMm;

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, screenPt);
    }
    if (longPressStartRef.current?.id === e.pointerId) {
      const moved = Math.hypot(
        screenPt.x - longPressStartRef.current.screen.x,
        screenPt.y - longPressStartRef.current.screen.y
      );
      if (moved > 8) clearLongPress();
    }

    const drag = dragRef.current;

    // To-finger knib-zoom + panorering på iPad
    if (drag?.kind === 'pinch' && pointersRef.current.size >= 2) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const panView: View = {
        ...drag.origView,
        x: drag.origView.x + (mid.x - drag.startMid.x),
        y: drag.origView.y + (mid.y - drag.startMid.y),
      };
      viewRef.current = zoomAt(panView, mid, dist / drag.startDist);
      scheduleDraw();
      updateReadout();
      return;
    }

    if (!drag) {
      // Opdatér hover-tilstande (håndtag, knudepunkter, linjestykker, hjælpelinjer)
      const { tool: curTool, selected: curSel } = stateRef.current;
      let dirty = false;
      if (curTool === 'select') {
        const list = currentShapes();
        const selShapes = list.filter((s) => curSel.includes(s.id));
        const free = selShapes.filter((s) => !s.locked);
        const frame = free.length ? selectionFrame(list, curSel) : null;
        let nextGrip: Grip | null = null;
        if (frame) {
          const singleLine = free.length === 1 && free[0].kind === 'line' ? free[0] : null;
          const grips = gripsFor(frame, singleLine, viewRef.current, isCoarsePointer());
          const gId = gripAt(grips, screenPt, isCoarsePointer() ? 22 : 11, false);
          nextGrip = grips.find((g) => g.id === gId) ?? null;
        }
        if (nextGrip?.id !== hoveredGripRef.current?.id) {
          hoveredGripRef.current = nextGrip;
          dirty = true;
        }
        const nextGuide = nextGrip ? null : findGuideAt(screenPt);
        if (nextGuide?.axis !== hoveredGuideRef.current?.axis || nextGuide?.index !== hoveredGuideRef.current?.index) {
          hoveredGuideRef.current = nextGuide;
          dirty = true;
        }
      } else if (curTool === 'node') {
        const node = findNodeAt(screenPt);
        const nextNode = node ? { shapeId: node.shape.id, index: node.index } : null;
        if (nextNode?.shapeId !== hoveredNodeRef.current?.shapeId || nextNode?.index !== hoveredNodeRef.current?.index) {
          hoveredNodeRef.current = nextNode;
          dirty = true;
        }
        const seg = nextNode ? null : findSegmentAt(rawMm);
        const nextSeg = seg ? { shapeId: seg.shape.id, index: seg.index, point: seg.point } : null;
        if (
          nextSeg?.shapeId !== hoveredSegRef.current?.shapeId ||
          nextSeg?.index !== hoveredSegRef.current?.index ||
          (nextSeg && hoveredSegRef.current && Math.hypot(nextSeg.point.x - hoveredSegRef.current.point.x, nextSeg.point.y - hoveredSegRef.current.point.y) > 0.2)
        ) {
          hoveredSegRef.current = nextSeg;
          dirty = true;
        }
      }
      if (curTool === 'pen' && penPointsRef.current.length > 0) {
        let next = snapIfOn(rawMm).point;
        if (e.shiftKey) next = constrainAngle(penPointsRef.current[penPointsRef.current.length - 1], next, 45);
        cursorMmRef.current = next;
        dirty = true;
      } else if (curTool === 'measure' && measureRef.current?.awaitingSecond) {
        measureRef.current = { ...measureRef.current, b: snapIfOn(rawMm).point };
        dirty = true;
      } else if (curTool === 'move-laser') {
        dirty = true;
      }
      updateCursor(screenPt);
      updateReadout();
      if (dirty) scheduleDraw();
      return;
    }

    if (drag.kind === 'pan') {
      viewRef.current = {
        ...drag.origView,
        x: drag.origView.x + (screenPt.x - drag.startScreen.x),
        y: drag.origView.y + (screenPt.y - drag.startScreen.y),
      };
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'guide') {
      const list = [...rulerGuidesRef.current[drag.axis]];
      list[drag.index] = Number((drag.axis === 'x' ? rawMm.x : rawMm.y).toFixed(1));
      rulerGuidesRef.current = { ...rulerGuidesRef.current, [drag.axis]: list };
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'measure') {
      const pt = snapIfOn(rawMm).point;
      if (Math.hypot(screenPt.x - drag.startScreen.x, screenPt.y - drag.startScreen.y) >= 4) drag.moved = true;
      measureRef.current = { a: drag.startMm, b: pt, awaitingSecond: false };
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'marquee') {
      drag.currMm = rawMm;
      marqueeRef.current = { a: drag.startMm, b: rawMm };
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'move') {
      let dx = rawMm.x - drag.startMm.x;
      let dy = rawMm.y - drag.startMm.y;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) drag.moved = true;
      if (stateRef.current.snapGrid && !e.altKey) {
        const view = viewRef.current;
        const snapped = snapMove(drag.origBox, dx, dy, drag.guides, {
          tolerance: (isCoarsePointer() ? 10 : 6) / view.scale,
          grid: gridStepFor(view.scale),
        });
        dx = snapped.dx;
        dy = snapped.dy;
        smartGuidesRef.current = { x: snapped.gx, y: snapped.gy };
      } else {
        smartGuidesRef.current = {};
      }
      previewShapesRef.current = moveSelection(drag.origShapes, drag.selectIds, dx, dy);
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'resize') {
      const pt = stateRef.current.snapGrid && !e.altKey ? snapIfOn(rawMm, drag.origShapes, new Set(drag.selectIds)).point : rawMm;
      const keepAspect = e.shiftKey ? !stateRef.current.lockAspect : stateRef.current.lockAspect;
      drag.moved = true;
      previewShapesRef.current = resizeFromHandle(drag.origShapes, drag.selectIds, drag.handle, pt, {
        lockAspect: keepAspect,
        fromCenter: e.altKey,
      });
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'rotate') {
      const angle = Math.atan2(rawMm.y - drag.center.y, rawMm.x - drag.center.x);
      let deltaDeg = ((angle - drag.startAngle) * 180) / Math.PI;
      if (e.shiftKey) {
        const snappedTotal = Math.round((drag.baseRotation + deltaDeg) / 15) * 15;
        deltaDeg = snappedTotal - drag.baseRotation;
      }
      drag.deltaDeg = deltaDeg;
      if (Math.abs(deltaDeg) > 0.05) drag.moved = true;
      previewShapesRef.current = rotateSelection(drag.origShapes, drag.selectIds, deltaDeg, drag.center);
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'line-end') {
      const origLine = drag.origShapes.find((s): s is LineShape => s.id === drag.lineId && s.kind === 'line');
      if (!origLine) return;
      const other = lineEnds(origLine)[drag.endIndex === 0 ? 1 : 0];
      let target = rawMm;
      if (stateRef.current.snapGrid && !e.altKey) {
        const s = snapPoint(rawMm, drag.guides, {
          tolerance: (isCoarsePointer() ? 10 : 6) / viewRef.current.scale,
          grid: gridStepFor(viewRef.current.scale),
        });
        target = s.point;
        smartGuidesRef.current = { x: s.gx, y: s.gy };
      } else {
        smartGuidesRef.current = {};
      }
      if (e.shiftKey) target = constrainAngle(other, target, 45);
      drag.moved = true;
      previewShapesRef.current = drag.origShapes.map((s) =>
        s.id === origLine.id ? lineWithWorldEnd(origLine, drag.endIndex, target) : s
      );
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'node-move' || drag.kind === 'node-insert') {
      let target = rawMm;
      if (stateRef.current.snapGrid && !e.altKey) {
        const s = snapPoint(rawMm, drag.guides, {
          tolerance: (isCoarsePointer() ? 10 : 6) / viewRef.current.scale,
          grid: gridStepFor(viewRef.current.scale),
        });
        target = s.point;
        smartGuidesRef.current = { x: s.gx, y: s.gy };
      } else {
        smartGuidesRef.current = {};
      }
      drag.moved = true;
      if (drag.shapeKind === 'path' && drag.basePath) {
        const updated = moveNode(drag.basePath, drag.nodeIndex, target);
        previewShapesRef.current = drag.origShapes.map((s) => (s.id === drag.shapeId ? updated : s));
      } else if (drag.shapeKind === 'line') {
        const origLine = drag.origShapes.find((s): s is LineShape => s.id === drag.shapeId && s.kind === 'line');
        if (origLine) {
          const endIdx = drag.nodeIndex === 0 ? 0 : 1;
          if (e.shiftKey) target = constrainAngle(lineEnds(origLine)[endIdx === 0 ? 1 : 0], target, 45);
          previewShapesRef.current = drag.origShapes.map((s) =>
            s.id === origLine.id ? lineWithWorldEnd(origLine, endIdx, target) : s
          );
        }
      }
      scheduleDraw();
      updateReadout();
      return;
    }

    if (drag.kind === 'draw') {
      const endMm = snapIfOn(rawMm).point;
      const { activeLayer: al, layers: ls, mode: m } = stateRef.current;
      const layerId = layerForNew(drag.tool, m, al, ls);
      draftShapeRef.current = newShape(drag.tool, drag.startMm, endMm, { square: e.shiftKey, fromCenter: e.altKey }, layerId);
      scheduleDraw();
      updateReadout();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPress();
    pointersRef.current.delete(e.pointerId);
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pinch') {
      if (pointersRef.current.size === 0) dragRef.current = null;
      return;
    }
    dragRef.current = null;
    smartGuidesRef.current = {};

    const rect = canvasRef.current!.getBoundingClientRect();
    const screenPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    if (drag.kind === 'guide') {
      const offRuler = drag.axis === 'x' ? screenPt.x < RULER : screenPt.y < RULER;
      if (offRuler) {
        const nextList = rulerGuidesRef.current[drag.axis].filter((_, i) => i !== drag.index);
        rulerGuidesRef.current = { ...rulerGuidesRef.current, [drag.axis]: nextList };
      }
      scheduleDraw();
      return;
    }

    if (drag.kind === 'measure') {
      if (!drag.moved && measureRef.current) {
        measureRef.current = { ...measureRef.current, awaitingSecond: true };
      }
      scheduleDraw();
      return;
    }

    if (drag.kind === 'marquee') {
      const rectMm: Bounds = {
        minX: Math.min(drag.startMm.x, drag.currMm.x),
        minY: Math.min(drag.startMm.y, drag.currMm.y),
        maxX: Math.max(drag.startMm.x, drag.currMm.x),
        maxY: Math.max(drag.startMm.y, drag.currMm.y),
        width: Math.abs(drag.currMm.x - drag.startMm.x),
        height: Math.abs(drag.currMm.y - drag.startMm.y),
      };
      const visible = visibleShapesOf(stateRef.current.shapes);
      const hitIds = marqueeHits(visible, rectMm, boundsOf);
      const expanded = expandSelection(stateRef.current.shapes, hitIds);
      const nextSel = drag.additive ? Array.from(new Set([...drag.origSelected, ...expanded])) : expanded;
      marqueeRef.current = null;
      select(nextSel);
      scheduleDraw();
      return;
    }

    if (
      drag.kind === 'move' ||
      drag.kind === 'resize' ||
      drag.kind === 'rotate' ||
      drag.kind === 'line-end' ||
      drag.kind === 'node-move' ||
      drag.kind === 'node-insert'
    ) {
      const finalShapes = previewShapesRef.current;
      previewShapesRef.current = null;
      if (finalShapes && (drag.moved || drag.kind === 'node-insert')) {
        const nextSel = 'selectIds' in drag ? drag.selectIds : stateRef.current.selected;
        editShapes(finalShapes, { select: nextSel });
      }
      scheduleDraw();
      return;
    }

    if (drag.kind === 'draw') {
      const created = draftShapeRef.current;
      draftShapeRef.current = null;
      if (created) {
        editShapes([...stateRef.current.shapes, created], { select: [created.id] });
        setTool('select');
      }
      scheduleDraw();
      return;
    }

    updateCursor(screenPt);
    scheduleDraw();
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPress();
    pointersRef.current.delete(e.pointerId);
    cancelActiveDrag();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const screenPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    // Dobbeltklik på lineal eller hjørne rydder hjælpelinjer
    if (screenPt.x < RULER && screenPt.y < RULER) {
      rulerGuidesRef.current = { x: [], y: [] };
      scheduleDraw();
      return;
    }
    if (screenPt.y < RULER && screenPt.x >= RULER) {
      rulerGuidesRef.current = { ...rulerGuidesRef.current, x: [] };
      scheduleDraw();
      return;
    }
    if (screenPt.x < RULER && screenPt.y >= RULER) {
      rulerGuidesRef.current = { ...rulerGuidesRef.current, y: [] };
      scheduleDraw();
      return;
    }

    const curTool = stateRef.current.tool;
    if (curTool === 'pen' && penPointsRef.current.length >= 2) {
      finishPen(false);
      return;
    }

    if (curTool === 'select') {
      const rawMm = toMm(viewRef.current, screenPt);
      const hit = findShapeAt(rawMm);
      if (!hit || hit.locked) return;
      if (hit.kind === 'text') {
        void openTextEditor(hit);
      } else if (hit.kind === 'path' || hit.kind === 'polygon' || hit.kind === 'line') {
        select(expandSelection(stateRef.current.shapes, [hit.id]));
        setTool('node');
      }
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const screenPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    openCanvasContextMenu(e.clientX, e.clientY, screenPt);
  };

  // Tilbud om konvertering i node-værktøj, når en figur uden løse punkter er markeret
  const selectedConvertible =
    tool === 'node'
      ? shapes.find((s) => selected.includes(s.id) && !s.hidden && !s.locked && s.kind !== 'path' && s.kind !== 'line')
      : undefined;

  const commitMultiline = () => {
    if (!multilineEdit) return;
    const text = multilineEdit.text;
    if (text.trim()) {
      editShapes(
        work().shapes.map((s) => {
          if (s.id !== multilineEdit.shapeId || s.kind !== 'text') return s;
          return { ...s, text, name: hasAutoName(s) ? textName(text) : s.name };
        }),
        { select: [multilineEdit.shapeId] }
      );
    }
    setMultilineEdit(null);
  };

  return (
    <div ref={wrapRef} className="cad-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="cad-canvas"
        aria-label="Tegneflade"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={() => {
          cursorScreenRef.current = null;
          if (stateRef.current.tool === 'move-laser') scheduleDraw();
        }}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      />

      {selectedConvertible && (
        <div className="cad-canvas-banner" role="status">
          <span>
            {selectedConvertible.kind === 'image'
              ? 'Billeder har ingen punkter at rette.'
              : 'Figuren skal laves om til streger, før punkterne kan rettes.'}
          </span>
          <Button
            size="sm"
            variant="primary"
            onClick={() => (selectedConvertible.kind === 'image' ? openModal('trace') : void toPath())}
          >
            {selectedConvertible.kind === 'image' ? 'Spor billede' : 'Lav om til streger'}
          </Button>
        </div>
      )}

      {multilineEdit && (
        <div
          className="cad-text-editor"
          style={{ left: multilineEdit.left, top: multilineEdit.top }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setMultilineEdit(null);
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) commitMultiline();
          }}
        >
          <textarea
            autoFocus
            value={multilineEdit.text}
            aria-label="Ret tekst"
            onChange={(e) => setMultilineEdit((prev) => (prev ? { ...prev, text: e.target.value } : null))}
          />
          <div className="cad-text-editor-actions">
            <Button size="sm" onClick={() => setMultilineEdit(null)}>Fortryd</Button>
            <Button size="sm" variant="primary" onClick={commitMultiline}>Gem</Button>
          </div>
        </div>
      )}

      <div className="stage-readout" aria-live="off">
        <span>X {formatNumber(readout.x, 1)} mm</span>
        <span>Y {formatNumber(readout.y, 1)} mm</span>
        <span>{formatNumber(readout.zoom, 0)} %</span>
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={contextMenu.entries}
          label={contextMenu.kind === 'node' ? 'Punkt' : 'Tegneflade'}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
