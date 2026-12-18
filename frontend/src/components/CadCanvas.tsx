import React, { useEffect, useRef, useState } from 'react';
import {
  CadShape,
  CameraCalibration,
  LaserJobOptions,
  LaserView,
  LayerConfig,
  MachineMode,
  Point,
  ToolId,
  VinylConfig,
} from '../types';
import { getDitheredPreviewCanvas, warpCameraImageWithQuad } from '../imaging';
import {
  getOriginPoint,
  getSelectionBounds,
  getShapeBounds,
  moveShape,
  scaleShapeFromBounds,
  shapeToPolylines,
  uid,
} from '../geometry';

interface Props {
  mode: MachineMode;
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  selectedIds: string[];
  activeTool: ToolId;
  activeLayerId: number;
  snapGrid: boolean;
  cameraOverlay: boolean;
  cameraCalibration: CameraCalibration;
  laser: LaserView | null;
  laserOptions: LaserJobOptions;
  vinyl: VinylConfig;
  zoomFitNonce: number;
  onSelectIds: (ids: string[]) => void;
  onAddShape: (shape: CadShape) => void;
  onCommitShapes: (next: CadShape[]) => void;
  onPreviewShapes: (next: CadShape[]) => void;
  onFinishTool: () => void;
  onMoveLaserTo: (mm: Point) => void;
  onContextMenu: (screenX: number, screenY: number, mm: Point) => void;
}

const RULER = 24;

export const CadCanvas: React.FC<Props> = ({
  mode,
  shapes,
  layers,
  selectedIds,
  activeTool,
  activeLayerId,
  snapGrid,
  cameraOverlay,
  cameraCalibration,
  laser,
  laserOptions,
  vinyl,
  zoomFitNonce,
  onSelectIds,
  onAddShape,
  onCommitShapes,
  onPreviewShapes,
  onFinishTool,
  onMoveLaserTo,
  onContextMenu,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camImgRef = useRef<HTMLImageElement | null>(null);

  const bedW = mode === 'laser' ? laserOptions.bedWidth : vinyl.areaX;
  const bedH = mode === 'laser' ? laserOptions.bedHeight : Math.min(vinyl.areaY, 1500);

  const [view, setView] = useState({ offsetX: 60, offsetY: 50, scale: 1.0 });
  const [cursorMm, setCursorMm] = useState<Point>({ x: 0, y: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [imgRedrawNonce, setImgRedrawNonce] = useState(0);

  const dragRef = useRef<{
    kind:
      | 'pan'
      | 'move'
      | 'draw'
      | 'marquee'
      | 'resize'
      | 'node'
      | 'measure';
    startScreen: Point;
    startMm: Point;
    currMm: Point;
    origView?: { offsetX: number; offsetY: number; scale: number };
    origShapes?: CadShape[];
    origBounds?: ReturnType<typeof getSelectionBounds>;
    handle?: string;
    nodeShapeId?: string;
    nodeIndex?: number;
  } | null>(null);

  const [marquee, setMarquee] = useState<{ a: Point; b: Point } | null>(null);
  const [draftShape, setDraftShape] = useState<CadShape | null>(null);
  const [measureLine, setMeasureLine] = useState<{ a: Point; b: Point } | null>(null);

  // Camera overlay refresh
  useEffect(() => {
    if (!cameraOverlay || mode !== 'laser') {
      camImgRef.current = null;
      return;
    }
    let alive = true;
    const loadFrame = () => {
      const img = new Image();
      img.onload = () => {
        if (alive) camImgRef.current = img;
      };
      img.src = `/api/laser/camera?ts=${Date.now()}`;
    };
    loadFrame();
    const timer = window.setInterval(loadFrame, 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [cameraOverlay, mode]);

  // Fit workspace in viewport
  const fitWorkspace = () => {
    const el = wrapRef.current;
    if (!el) return;
    const w = el.clientWidth - RULER - 48;
    const h = el.clientHeight - RULER - 48;
    if (w <= 0 || h <= 0) return;
    const scale = Math.min(w / bedW, h / bedH);
    const offsetX = RULER + (el.clientWidth - RULER - bedW * scale) / 2;
    const offsetY = RULER + (el.clientHeight - RULER - bedH * scale) / 2;
    setView({ offsetX, offsetY, scale });
  };

  useEffect(() => {
    fitWorkspace();
  }, [zoomFitNonce, mode, bedW, bedH]);

  // Spacebar panning
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && document.activeElement?.tagName !== 'INPUT') {
        setSpaceHeld(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const screenToMm = (sx: number, sy: number): Point => ({
    x: (sx - view.offsetX) / view.scale,
    y: (sy - view.offsetY) / view.scale,
  });

  const mmToScreen = (p: Point): Point => ({
    x: p.x * view.scale + view.offsetX,
    y: p.y * view.scale + view.offsetY,
  });

  const snap = (p: Point): Point => {
    if (!snapGrid) return p;
    const step = view.scale > 4 ? 1 : 5;
    return {
      x: Math.round(p.x / step) * step,
      y: Math.round(p.y / step) * step,
    };
  };

  const hitTestShape = (mm: Point): CadShape | null => {
    const tol = 6 / view.scale;
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      if (s.hidden || !layers[s.layerId]?.show) continue;
      const b = getShapeBounds(s);
      if (
        mm.x >= b.minX - tol &&
        mm.x <= b.maxX + tol &&
        mm.y >= b.minY - tol &&
        mm.y <= b.maxY + tol
      ) {
        return s;
      }
    }
    return null;
  };

  const getResizeHandles = () => {
    const selShapes = shapes.filter((s) => selectedIds.includes(s.id));
    const b = getSelectionBounds(selShapes);
    if (!b) return [];
    return [
      { id: 'nw', x: b.minX, y: b.minY },
      { id: 'ne', x: b.maxX, y: b.minY },
      { id: 'se', x: b.maxX, y: b.maxY },
      { id: 'sw', x: b.minX, y: b.maxY },
    ];
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextScale = Math.max(0.15, Math.min(40, view.scale * factor));
    const ratio = nextScale / view.scale;
    setView({
      scale: nextScale,
      offsetX: sx - (sx - view.offsetX) * ratio,
      offsetY: sy - (sy - view.offsetY) * ratio,
    });
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const rawMm = screenToMm(sx, sy);
    const mm = snap(rawMm);
    canvasRef.current!.setPointerCapture(e.pointerId);

    // Middle button or Space -> Pan
    if (e.button === 1 || spaceHeld) {
      dragRef.current = {
        kind: 'pan',
        startScreen: { x: sx, y: sy },
        startMm: rawMm,
        currMm: rawMm,
        origView: { ...view },
      };
      return;
    }

    if (e.button !== 0) return;

    if (activeTool === 'move-laser' && mode === 'laser') {
      onMoveLaserTo(rawMm);
      return;
    }

    if (activeTool === 'measure') {
      dragRef.current = { kind: 'measure', startScreen: { x: sx, y: sy }, startMm: rawMm, currMm: rawMm };
      setMeasureLine({ a: rawMm, b: rawMm });
      return;
    }

    if (activeTool === 'text') {
      const txt = window.prompt('Indtast tekst:', 'Kerfbound');
      if (txt && txt.trim()) {
        const shape: CadShape = {
          id: uid(),
          name: `Tekst "${txt.trim()}"`,
          kind: 'text',
          layerId: activeLayerId,
          rotation: 0,
          x: mm.x,
          y: mm.y,
          text: txt.trim(),
          fontSize: 24,
          fontFamily: 'sans-serif',
          letterSpacing: 0,
        };
        onAddShape(shape);
        onFinishTool();
      }
      return;
    }

    if (activeTool === 'node') {
      const tol = 8 / view.scale;
      for (const s of shapes) {
        if (!selectedIds.includes(s.id) || s.kind !== 'path') continue;
        for (let idx = 0; idx < s.points.length; idx++) {
          const p = s.points[idx];
          if (Math.hypot(p.x - rawMm.x, p.y - rawMm.y) <= tol) {
            dragRef.current = {
              kind: 'node',
              startScreen: { x: sx, y: sy },
              startMm: rawMm,
              currMm: rawMm,
              origShapes: shapes,
              nodeShapeId: s.id,
              nodeIndex: idx,
            };
            return;
          }
        }
      }
      const hit = hitTestShape(rawMm);
      onSelectIds(hit ? [hit.id] : []);
      return;
    }

    if (activeTool === 'select') {
      // Check resize handles first
      const handles = getResizeHandles();
      for (const h of handles) {
        const hp = mmToScreen(h);
        if (Math.hypot(hp.x - sx, hp.y - sy) <= 8) {
          const selShapes = shapes.filter((s) => selectedIds.includes(s.id));
          dragRef.current = {
            kind: 'resize',
            startScreen: { x: sx, y: sy },
            startMm: rawMm,
            currMm: rawMm,
            origShapes: shapes,
            origBounds: getSelectionBounds(selShapes),
            handle: h.id,
          };
          return;
        }
      }

      const hit = hitTestShape(rawMm);
      if (hit) {
        if (hit.locked) {
          onSelectIds([hit.id]);
          return;
        }
        const groupMembers = hit.groupId
          ? shapes.filter((s) => s.groupId === hit.groupId).map((s) => s.id)
          : [hit.id];
        let nextSel = selectedIds;
        if (e.shiftKey) {
          nextSel = selectedIds.includes(hit.id)
            ? selectedIds.filter((id) => !groupMembers.includes(id))
            : Array.from(new Set([...selectedIds, ...groupMembers]));
          onSelectIds(nextSel);
        } else if (!selectedIds.includes(hit.id)) {
          nextSel = groupMembers;
          onSelectIds(nextSel);
        }
        dragRef.current = {
          kind: 'move',
          startScreen: { x: sx, y: sy },
          startMm: mm,
          currMm: mm,
          origShapes: shapes,
        };
      } else {
        if (!e.shiftKey) onSelectIds([]);
        dragRef.current = {
          kind: 'marquee',
          startScreen: { x: sx, y: sy },
          startMm: rawMm,
          currMm: rawMm,
        };
        setMarquee({ a: rawMm, b: rawMm });
      }
      return;
    }

    // Drawing tools: rect, ellipse, polygon, line
    dragRef.current = {
      kind: 'draw',
      startScreen: { x: sx, y: sy },
      startMm: mm,
      currMm: mm,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const rawMm = screenToMm(sx, sy);
    const mm = snap(rawMm);
    setCursorMm(rawMm);

    const drag = dragRef.current;
    if (!drag) return;
    drag.currMm = mm;

    if (drag.kind === 'pan' && drag.origView) {
      setView({
        ...drag.origView,
        offsetX: drag.origView.offsetX + (sx - drag.startScreen.x),
        offsetY: drag.origView.offsetY + (sy - drag.startScreen.y),
      });
      return;
    }

    if (drag.kind === 'measure') {
      setMeasureLine({ a: drag.startMm, b: rawMm });
      return;
    }

    if (drag.kind === 'marquee') {
      setMarquee({ a: drag.startMm, b: rawMm });
      return;
    }

    if (drag.kind === 'move' && drag.origShapes) {
      const dx = mm.x - drag.startMm.x;
      const dy = mm.y - drag.startMm.y;
      const next = drag.origShapes.map((s) =>
        selectedIds.includes(s.id) && !s.locked ? moveShape(s, dx, dy) : s
      );
      onPreviewShapes(next);
      return;
    }

    if (drag.kind === 'node' && drag.origShapes && drag.nodeShapeId != null && drag.nodeIndex != null) {
      const next = drag.origShapes.map((s) => {
        if (s.id !== drag.nodeShapeId || s.kind !== 'path') return s;
        const pts = s.points.map((p, i) => (i === drag.nodeIndex ? mm : p));
        return { ...s, points: pts };
      });
      onPreviewShapes(next);
      return;
    }

    if (drag.kind === 'resize' && drag.origShapes && drag.origBounds && drag.handle) {
      const ob = drag.origBounds;
      let { minX, minY, maxX, maxY } = ob;
      if (drag.handle.includes('w')) minX = Math.min(maxX - 1, mm.x);
      if (drag.handle.includes('e')) maxX = Math.max(minX + 1, mm.x);
      if (drag.handle.includes('n')) minY = Math.min(maxY - 1, mm.y);
      if (drag.handle.includes('s')) maxY = Math.max(minY + 1, mm.y);
      const nb = { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
      const next = drag.origShapes.map((s) =>
        selectedIds.includes(s.id) ? scaleShapeFromBounds(s, ob, nb) : s
      );
      onPreviewShapes(next);
      return;
    }

    if (drag.kind === 'draw') {
      const x1 = drag.startMm.x;
      const y1 = drag.startMm.y;
      let x2 = mm.x;
      let y2 = mm.y;
      if (e.shiftKey) {
        const d = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
        x2 = x1 + Math.sign(x2 - x1 || 1) * d;
        y2 = y1 + Math.sign(y2 - y1 || 1) * d;
      }
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const w = Math.abs(x2 - x1);
      const h = Math.abs(y2 - y1);

      if (activeTool === 'rect') {
        setDraftShape({
          id: 'draft',
          name: 'Rektangel',
          kind: 'rect',
          layerId: activeLayerId,
          rotation: 0,
          x: minX,
          y: minY,
          width: w,
          height: h,
          cornerRadius: 0,
        });
      } else if (activeTool === 'ellipse') {
        setDraftShape({
          id: 'draft',
          name: 'Ellipse',
          kind: 'ellipse',
          layerId: activeLayerId,
          rotation: 0,
          cx: minX + w / 2,
          cy: minY + h / 2,
          rx: w / 2,
          ry: h / 2,
        });
      } else if (activeTool === 'polygon') {
        setDraftShape({
          id: 'draft',
          name: 'Polygon',
          kind: 'polygon',
          layerId: activeLayerId,
          rotation: 0,
          cx: x1,
          cy: y1,
          radius: Math.hypot(x2 - x1, y2 - y1),
          sides: 6,
        });
      } else if (activeTool === 'line') {
        setDraftShape({
          id: 'draft',
          name: 'Linje',
          kind: 'line',
          layerId: activeLayerId,
          rotation: 0,
          x1,
          y1,
          x2,
          y2,
        });
      }
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;

    if (drag.kind === 'marquee' && marquee) {
      const minX = Math.min(marquee.a.x, marquee.b.x);
      const maxX = Math.max(marquee.a.x, marquee.b.x);
      const minY = Math.min(marquee.a.y, marquee.b.y);
      const maxY = Math.max(marquee.a.y, marquee.b.y);
      const hits = shapes
        .filter((s) => {
          if (s.hidden || !layers[s.layerId]?.show) return false;
          const b = getShapeBounds(s);
          return b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY;
        })
        .map((s) => s.id);
      onSelectIds(hits);
      setMarquee(null);
      return;
    }

    if (drag.kind === 'move' || drag.kind === 'resize' || drag.kind === 'node') {
      onCommitShapes(shapes);
      return;
    }

    if (drag.kind === 'draw' && draftShape) {
      const b = getShapeBounds(draftShape);
      if (b.width > 0.5 || b.height > 0.5) {
        onAddShape({ ...draftShape, id: uid() });
      }
      setDraftShape(null);
      onFinishTool();
    }
  };

  // Render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = wrap.clientWidth;
    const ch = wrap.clientHeight;
    canvas.width = Math.max(1, Math.floor(cw * dpr));
    canvas.height = Math.max(1, Math.floor(ch * dpr));
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#090c11';
    ctx.fillRect(0, 0, cw, ch);

    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, RULER, cw - RULER, ch - RULER);
    ctx.clip();

    // Workspace bed
    const bx = view.offsetX;
    const by = view.offsetY;
    const bw = bedW * view.scale;
    const bh = bedH * view.scale;

    ctx.fillStyle = mode === 'laser' ? '#10151e' : '#0e171c';
    ctx.fillRect(bx, by, bw, bh);

    // Optional live camera overlay inside bed (with 4-point perspective warp or offset/scale)
    if (cameraOverlay && mode === 'laser' && camImgRef.current) {
      ctx.save();
      ctx.globalAlpha = cameraCalibration.opacity;
      if (cameraCalibration.quad && cameraCalibration.quad.length === 4) {
        const warped = warpCameraImageWithQuad(camImgRef.current, cameraCalibration.quad);
        ctx.drawImage(warped, bx, by, bw, bh);
      } else {
        const cx = bx + (bedW / 2 + cameraCalibration.offsetX) * view.scale;
        const cy = by + (bedH / 2 + cameraCalibration.offsetY) * view.scale;
        const dw = bw * cameraCalibration.scaleX;
        const dh = bh * cameraCalibration.scaleY;
        ctx.translate(cx, cy);
        ctx.scale(cameraCalibration.flipX ? -1 : 1, cameraCalibration.flipY ? -1 : 1);
        ctx.drawImage(camImgRef.current, -dw / 2, -dh / 2, dw, dh);
      }
      ctx.restore();
    }

    // Adaptive grid
    const gridMm = view.scale > 3 ? 5 : view.scale > 0.9 ? 10 : 50;
    const majorMm = gridMm * 5;
    ctx.lineWidth = 1;
    for (let x = 0; x <= bedW; x += gridMm) {
      const sx = bx + x * view.scale;
      ctx.strokeStyle = x % majorMm === 0 ? 'rgba(148,163,184,0.16)' : 'rgba(148,163,184,0.06)';
      ctx.beginPath();
      ctx.moveTo(sx, by);
      ctx.lineTo(sx, by + bh);
      ctx.stroke();
    }
    for (let y = 0; y <= bedH; y += gridMm) {
      const sy = by + y * view.scale;
      ctx.strokeStyle = y % majorMm === 0 ? 'rgba(148,163,184,0.16)' : 'rgba(148,163,184,0.06)';
      ctx.beginPath();
      ctx.moveTo(bx, sy);
      ctx.lineTo(bx + bw, sy);
      ctx.stroke();
    }

    // Bed border
    ctx.strokeStyle = mode === 'laser' ? 'rgba(249,115,22,0.55)' : 'rgba(6,182,212,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bw, bh);

    // Draw shapes
    const drawOne = (s: CadShape, isDraft = false) => {
      const layer = layers[s.layerId];
      if (!isDraft && (s.hidden || (mode === 'laser' && !layer?.show))) return;
      const color = mode === 'vinyl' ? '#38bdf8' : layer?.color || '#f8fafc';
      const isSelected = selectedIds.includes(s.id);

      if (s.kind === 'image') {
        const tl = mmToScreen({ x: s.x, y: s.y });
        const preview = getDitheredPreviewCanvas(s, () => setImgRedrawNonce((n) => n + 1));
        if (preview) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(preview, tl.x, tl.y, s.width * view.scale, s.height * view.scale);
          ctx.restore();
        }
        ctx.strokeStyle = isSelected ? '#38bdf8' : 'rgba(148,163,184,0.35)';
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.strokeRect(tl.x, tl.y, s.width * view.scale, s.height * view.scale);
      } else if (s.kind === 'text') {
        const p = mmToScreen({ x: s.x, y: s.y + s.fontSize * 0.85 });
        ctx.save();
        ctx.fillStyle = color;
        ctx.font = `600 ${Math.max(8, s.fontSize * view.scale)}px ${s.fontFamily}`;
        ctx.fillText(s.text, p.x, p.y);
        ctx.restore();
      } else {
        const polys = shapeToPolylines(s);
        for (const poly of polys) {
          if (poly.points.length < 2) continue;
          ctx.beginPath();
          poly.points.forEach((pt, i) => {
            const sp = mmToScreen(pt);
            if (i === 0) ctx.moveTo(sp.x, sp.y);
            else ctx.lineTo(sp.x, sp.y);
          });
          if (poly.closed) ctx.closePath();

          if (mode === 'laser' && layer?.mode === 'fill' && !layer?.isTool && poly.closed) {
            ctx.fillStyle = color + '33';
            ctx.fill();
          }
          ctx.strokeStyle = color;
          ctx.lineWidth = isSelected ? 2 : 1.3;
          if (isDraft || (mode === 'laser' && layer?.isTool)) ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Node handles when Node tool is active
      if (activeTool === 'node' && isSelected && s.kind === 'path') {
        for (const pt of s.points) {
          const sp = mmToScreen(pt);
          ctx.fillStyle = '#0d1016';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.fillRect(sp.x - 4, sp.y - 4, 8, 8);
          ctx.strokeRect(sp.x - 4, sp.y - 4, 8, 8);
        }
      }
    };

    shapes.forEach((s) => drawOne(s));
    if (draftShape) drawOne(draftShape, true);

    // Selection box & resize handles
    const selShapes = shapes.filter((s) => selectedIds.includes(s.id));
    const selBounds = getSelectionBounds(selShapes);
    if (selBounds && activeTool !== 'node') {
      const tl = mmToScreen({ x: selBounds.minX, y: selBounds.minY });
      const br = mmToScreen({ x: selBounds.maxX, y: selBounds.maxY });
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.setLineDash([]);

      for (const h of getResizeHandles()) {
        const hp = mmToScreen(h);
        ctx.fillStyle = '#e2e8f0';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.fillRect(hp.x - 4, hp.y - 4, 8, 8);
        ctx.strokeRect(hp.x - 4, hp.y - 4, 8, 8);
      }
    }

    // Job Origin marker (LightBurn green square)
    if (mode === 'laser' && shapes.length > 0 && laserOptions.startFrom !== 'absolute') {
      const allB = getSelectionBounds(shapes);
      if (allB) {
        const orig = getOriginPoint(allB, laserOptions.originAnchor);
        const sp = mmToScreen(orig);
        ctx.fillStyle = '#22c55e';
        ctx.fillRect(sp.x - 5, sp.y - 5, 10, 10);
      }
    }

    // Live laser head crosshair
    if (mode === 'laser' && laser?.position) {
      const lx = laser.position.machine[0];
      const ly = bedH - laser.position.machine[1];
      const sp = mmToScreen({ x: lx, y: ly });
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 7, 0, Math.PI * 2);
      ctx.moveTo(sp.x - 12, sp.y);
      ctx.lineTo(sp.x + 12, sp.y);
      ctx.moveTo(sp.x, sp.y - 12);
      ctx.lineTo(sp.x, sp.y + 12);
      ctx.stroke();
    }

    // Marquee selection
    if (marquee) {
      const a = mmToScreen(marquee.a);
      const b = mmToScreen(marquee.b);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }

    // Measure overlay
    if (measureLine) {
      const a = mmToScreen(measureLine.a);
      const b = mmToScreen(measureLine.b);
      const dist = Math.hypot(measureLine.b.x - measureLine.a.x, measureLine.b.y - measureLine.a.y);
      const angle = (Math.atan2(measureLine.b.y - measureLine.a.y, measureLine.b.x - measureLine.a.x) * 180) / Math.PI;
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.font = '600 11px monospace';
      ctx.fillText(`${dist.toFixed(2)} mm (${angle.toFixed(1)}°)`, (a.x + b.x) / 2 + 8, (a.y + b.y) / 2 - 6);
    }

    ctx.restore();

    // Rulers (top & left)
    ctx.fillStyle = '#141922';
    ctx.fillRect(0, 0, cw, RULER);
    ctx.fillRect(0, 0, RULER, ch);
    ctx.strokeStyle = '#252f40';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER);
    ctx.lineTo(cw, RULER);
    ctx.moveTo(RULER, 0);
    ctx.lineTo(RULER, ch);
    ctx.stroke();

    const stepMm = view.scale > 4 ? 10 : view.scale > 1.2 ? 25 : view.scale > 0.5 ? 50 : 100;
    ctx.fillStyle = '#8b9bb4';
    ctx.font = '10px monospace';
    const startX = Math.floor(-view.offsetX / view.scale / stepMm) * stepMm;
    const endX = Math.ceil((cw - view.offsetX) / view.scale / stepMm) * stepMm;
    for (let x = startX; x <= endX; x += stepMm) {
      const sx = view.offsetX + x * view.scale;
      if (sx < RULER) continue;
      ctx.beginPath();
      ctx.moveTo(sx, RULER - 6);
      ctx.lineTo(sx, RULER);
      ctx.stroke();
      ctx.fillText(String(x), sx + 3, 12);
    }

    const startY = Math.floor(-view.offsetY / view.scale / stepMm) * stepMm;
    const endY = Math.ceil((ch - view.offsetY) / view.scale / stepMm) * stepMm;
    for (let y = startY; y <= endY; y += stepMm) {
      const sy = view.offsetY + y * view.scale;
      if (sy < RULER) continue;
      ctx.beginPath();
      ctx.moveTo(RULER - 6, sy);
      ctx.lineTo(RULER, sy);
      ctx.stroke();
      ctx.save();
      ctx.translate(11, sy + 3);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(String(y), 0, 0);
      ctx.restore();
    }

    ctx.fillStyle = '#5c6b82';
    ctx.fillText('mm', 4, 15);
  }, [
    shapes,
    draftShape,
    selectedIds,
    view,
    layers,
    mode,
    bedW,
    bedH,
    activeTool,
    marquee,
    measureLine,
    laser,
    laserOptions,
    cameraOverlay,
    cameraCalibration,
    imgRedrawNonce,
  ]);

  return (
    <div ref={wrapRef} className="canvas-wrap">
      <canvas
        ref={canvasRef}
        style={{
          cursor: spaceHeld
            ? 'grab'
            : activeTool === 'select'
            ? 'default'
            : activeTool === 'node'
            ? 'pointer'
            : 'crosshair',
        }}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onContextMenu={(e) => {
          e.preventDefault();
          const rect = canvasRef.current!.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const rawMm = screenToMm(sx, sy);
          const hit = hitTestShape(rawMm);
          if (hit && !selectedIds.includes(hit.id)) {
            const groupMembers = hit.groupId
              ? shapes.filter((s) => s.groupId === hit.groupId).map((s) => s.id)
              : [hit.id];
            onSelectIds(groupMembers);
          }
          onContextMenu(e.clientX, e.clientY, rawMm);
        }}
      />
      <div className="canvas-hud">
        <span>X: {cursorMm.x.toFixed(1)} mm</span>
        <span>Y: {cursorMm.y.toFixed(1)} mm</span>
        <span>Zoom: {Math.round(view.scale * 100)}%</span>
        <span>Objekter: {shapes.length}</span>
      </div>
    </div>
  );
};
