import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Camera, Flame, Layers, Scissors, Sparkles, Terminal } from 'lucide-react';
import { api } from './api';
import {
  DEFAULT_LASER_OPTIONS,
  DEFAULT_MATERIALS,
  DEFAULT_VINYL_CONFIG,
  createDefaultLayers,
} from './layers';
import {
  autoNestShapes,
  convertToPath,
  createBlockShadow,
  createMultiOutline,
  createOffsetShape,
  distributeShapes,
  exportShapesToDxf,
  exportShapesToSvg,
  generateFrameGcode,
  generateLaserGcode,
  generateRegistrationMarks,
  generateTestCutSvg,
  generateTileGuides,
  generateVinylPreview,
  getSelectionBounds,
  mirrorShape,
  moveShape,
  parseSvgToShapes,
  scaleShapeFromBounds,
  shapeToPolylines,
  uid,
} from './geometry';
import { loadImageAsync, maskImageWithPolylines } from './imaging';
import { parseDxfToShapes } from './dxf';
import { BooleanOp, performBoolean } from './boolean';
import { resolveVectorizedShapes } from './textVector';
import { parseGcodeToShapes, parseHpglToShapes, parseLbrnToProject } from './importers';
import { DEFAULT_MACHINES, matchLaserProfile } from './machines';
import {
  CadShape,
  CameraCalibration,
  ImageShape,
  KerfboundProject,
  LaserJobOptions,
  LaserView,
  LayerConfig,
  MachineMode,
  MachineProfile,
  MaterialPreset,
  NetworkInfo,
  ParkedVinylJob,
  PathShape,
  SystemStatus,
  TextShape,
  ToolId,
  ToolsStatus,
  VinylConfig,
} from './types';
import { TopBar } from './components/TopBar';
import { TransformBar } from './components/TransformBar';
import { ToolRail } from './components/ToolRail';
import { CadCanvas } from './components/CadCanvas';
import { LayerPalette } from './components/LayerPalette';
import { CutsLayersPanel } from './components/CutsLayersPanel';
import { LaserControlPanel } from './components/LaserControlPanel';
import { ConsoleEntry, ConsolePanel } from './components/ConsolePanel';
import { VinylPanel } from './components/VinylPanel';
import { PreviewModal } from './components/PreviewModal';
import { VinylPreviewModal } from './components/VinylPreviewModal';
import { NetworkModal } from './components/NetworkModal';
import { ShapePropertiesCard } from './components/ShapePropertiesCard';
import { LibraryPanel } from './components/LibraryPanel';
import { CameraPanel } from './components/CameraPanel';
import { GeneratorsModal } from './components/GeneratorsModal';
import { ImageTraceModal } from './components/ImageTraceModal';
import { AiPanel } from './components/AiPanel';
import { CommandPalette, CommandItem } from './components/CommandPalette';
import { PreflightModal } from './components/PreflightModal';
import { ProjectsModal } from './components/ProjectsModal';
import { StatusBar } from './components/StatusBar';
import { HelpModal } from './components/HelpModal';
import { SettingsModal } from './components/SettingsModal';
import { CanvasContextMenu, ContextMenuState } from './components/CanvasContextMenu';
import { OutlinerPanel } from './components/OutlinerPanel';
import { MobileRemoteView } from './components/MobileRemoteView';
import { PricingModal } from './components/PricingModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TemplatesModal } from './components/TemplatesModal';

type RightTab = 'layers' | 'laser' | 'library' | 'camera' | 'console' | 'ai';

const DEFAULT_CAM_CAL: CameraCalibration = {
  opacity: 0.45,
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  flipX: false,
  flipY: false,
};

export const App: React.FC = () => {
  const [version, setVersion] = useState('2.0.0');
  const [mode, setMode] = useState<MachineMode>('laser');
  const [projectName, setProjectName] = useState('Unavngivet projekt');
  const [projectNotes, setProjectNotes] = useState<string>(() => {
    try { return localStorage.getItem('kerfbound.notes') || ''; } catch { return ''; }
  });
  const [activeTool, setActiveTool] = useState<ToolId>('select');
  const [activeLayerId, setActiveLayerId] = useState(0);
  const [rightTab, setRightTab] = useState<RightTab>('layers');
  const [snapGrid, setSnapGrid] = useState(true);
  const [lockAspect, setLockAspect] = useState(true);
  const [cameraOverlay, setCameraOverlay] = useState(false);
  const [cameraSnapshotNonce, setCameraSnapshotNonce] = useState(() => Date.now());
  const [cameraLiveRefresh, setCameraLiveRefresh] = useState(false);
  const [zoomFitNonce, setZoomFitNonce] = useState(0);

  // Shapes + Undo/Redo (auto-restored from localStorage)
  const [shapes, setShapes] = useState<CadShape[]>(() => {
    try {
      const saved = localStorage.getItem('kerfbound-autosave-v2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [
      {
        id: uid(),
        name: 'Eksempelramme',
        kind: 'rect',
        layerId: 0,
        rotation: 0,
        x: 40,
        y: 40,
        width: 120,
        height: 70,
        cornerRadius: 6,
      },
      {
        id: uid(),
        name: 'Titeltekst',
        kind: 'text',
        layerId: 1,
        rotation: 0,
        x: 62,
        y: 64,
        text: 'Kerfbound',
        fontSize: 18,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      },
    ];
  });
  const [history, setHistory] = useState<CadShape[][]>([]);
  const [future, setFuture] = useState<CadShape[][]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [layers, setLayers] = useState<Record<number, LayerConfig>>(() => createDefaultLayers());
  const [pinnedLayerIds, setPinnedLayerIds] = useState<number[]>([1, 0]);
  const [vinylConfig, setVinylConfig] = useState<VinylConfig>(DEFAULT_VINYL_CONFIG);
  const [laserOptions, setLaserOptions] = useState<LaserJobOptions>(DEFAULT_LASER_OPTIONS);
  const [materials, setMaterials] = useState<MaterialPreset[]>(DEFAULT_MATERIALS);
  const [machines, setMachines] = useState<MachineProfile[]>(DEFAULT_MACHINES);
  const [activeMachineId, setActiveMachineId] = useState<string>(DEFAULT_MACHINES[0].id);
  const lastDetectedLaserRef = useRef<string>('');
  const [fontFamilies, setFontFamilies] = useState<string[]>([]);

  // Live hardware states
  const [laser, setLaser] = useState<LaserView | null>(null);
  const [vinylStatus, setVinylStatus] = useState<SystemStatus | null>(null);
  const [parkedVinylJobs, setParkedVinylJobs] = useState<ParkedVinylJob[]>([]);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [networkOpen, setNetworkOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('kerfbound.theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [remoteMode, setRemoteMode] = useState<boolean>(() => window.innerWidth < 820);
  const [generatorsOpen, setGeneratorsOpen] = useState(false);
  const [traceTarget, setTraceTarget] = useState<ImageShape | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [helpState, setHelpState] = useState<{ open: boolean; topicId: string | null }>({
    open: false,
    topicId: null,
  });
  const openHelp = useCallback((topicId?: string) => {
    setHelpState({ open: true, topicId: topicId ?? null });
  }, []);
  const [cameraCalibration, setCameraCalibration] = useState<CameraCalibration>(() => {
    try {
      const saved = localStorage.getItem('kerfbound-cam-cal');
      return saved ? { ...DEFAULT_CAM_CAL, ...JSON.parse(saved) } : DEFAULT_CAM_CAL;
    } catch {
      return DEFAULT_CAM_CAL;
    }
  });
  const [busy, setBusy] = useState(false);
  const [consoleLog, setConsoleLog] = useState<ConsoleEntry[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [vinylPreviewOpen, setVinylPreviewOpen] = useState(false);
  const [resolvedGcode, setResolvedGcode] = useState<ReturnType<typeof generateLaserGcode> | null>(null);
  const [resolvedVinylPreview, setResolvedVinylPreview] = useState<ReturnType<typeof generateVinylPreview> | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const commitShapes = useCallback(
    (next: CadShape[]) => {
      setHistory((h) => [...h.slice(-79), shapes]);
      setFuture([]);
      setShapes(next);
    },
    [shapes]
  );

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setFuture((f) => [shapes, ...f]);
      setShapes(prev);
      return h.slice(0, -1);
    });
  }, [shapes]);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const [next, ...rest] = f;
      setHistory((h) => [...h, shapes]);
      setShapes(next);
      return rest;
    });
  }, [shapes]);

  // Auto-save vector shapes to localStorage
  useEffect(() => {
    try {
      const compact = shapes.filter((s) => s.kind !== 'image' || s.dataUrl.length < 300_000);
      localStorage.setItem('kerfbound-autosave-v2', JSON.stringify(compact));
    } catch {
      // ignore quota
    }
  }, [shapes]);

  // Initial load + polling
  const refreshHardware = useCallback(async () => {
    try {
      const [st, ls, tl] = await Promise.all([
        api.getStatus().catch(() => null),
        api.getLaser().catch(() => null),
        api.getTools().catch(() => null),
      ]);
      if (st) setVinylStatus(st);
      if (ls) {
        setLaser(ls);
        const w = ls.profile?.settings?.['130'];
        const h = ls.profile?.settings?.['131'];
        const maxS = ls.profile?.settings?.['30'];
        if (w && h) {
          setLaserOptions((prev) => ({
            ...prev,
            bedWidth: w,
            bedHeight: h,
            maxS: maxS || prev.maxS,
          }));
        }
      }
      if (tl) setTools(tl);
    } catch {
      // ignore offline dev errors
    }
  }, []);

  useEffect(() => {
    api.getVersion().then((v) => setVersion(v.version)).catch(() => {});
    api.getNetwork().then(setNetwork).catch(() => {});
    api.getFonts().then((f) => {
      if (Array.isArray(f)) setFontFamilies(f);
      else if (Array.isArray(f?.families)) setFontFamilies(f.families);
    }).catch(() => {});
    api.getVinylArchive().then((jobs) => {
      if (Array.isArray(jobs)) setParkedVinylJobs(jobs);
    }).catch(() => {});
    api.getMaterials().then((m) => {
      if (Array.isArray(m) && m.length > 0) setMaterials(m);
    }).catch(() => {});
    api.getMachines().then((list) => {
      if (Array.isArray(list) && list.length > 0) {
        setMachines(list);
        setActiveMachineId(list[0].id);
      }
    }).catch(() => {});
    refreshHardware();
    const id = window.setInterval(refreshHardware, 2500);
  return () => window.clearInterval(id);
  }, [refreshHardware]);

  // Keyboard shortcuts (LightBurn-style)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        openHelp();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.key === '?') {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          setShortcutsOpen((v) => !v);
          return;
        }
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        handleDuplicate();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedIds(shapes.map((s) => s.id));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) handleUngroup();
        else handleGroup();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          commitShapes(shapes.filter((s) => !selectedIds.includes(s.id)));
          setSelectedIds([]);
        }
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && selectedIds.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        commitShapes(shapes.map((s) => (selectedIds.includes(s.id) ? moveShape(s, dx, dy) : s)));
        return;
      }

      const keyMap: Record<string, ToolId> = {
        v: 'select',
        n: 'node',
        r: 'rect',
        e: 'ellipse',
        p: 'polygon',
        l: 'line',
        k: 'pen',
        t: 'text',
        m: 'measure',
        g: 'move-laser',
      };
      const tool = keyMap[e.key.toLowerCase()];
      if (tool) setActiveTool(tool);
    };
    window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
  }, [shapes, selectedIds, handleUndo, handleRedo, commitShapes]);

  const selectedShapes = useMemo(
    () => shapes.filter((s) => selectedIds.includes(s.id)),
    [shapes, selectedIds]
  );
  const selBounds = useMemo(() => getSelectionBounds(selectedShapes), [selectedShapes]);
  const usedLayerIds = useMemo(() => new Set(shapes.map((s) => s.layerId)), [shapes]);
  const visibleLayerIds = useMemo(() => {
    const set = new Set<number>(pinnedLayerIds);
    usedLayerIds.forEach((id) => set.add(id));
    return Array.from(set);
  }, [pinnedLayerIds, usedLayerIds]);

  const handleAddLayer = (preset: 'cut' | 'engrave' | 'fine' = 'cut') => {
    const usedOrPinned = new Set(visibleLayerIds);
    let nextId = -1;
    for (let i = 0; i < 30; i++) {
      if (!usedOrPinned.has(i)) {
        nextId = i;
        break;
      }
    }
    if (nextId === -1) {
      notify('Alle 30 lag (C00–C29) er allerede i listen.');
      return;
    }
    const maxOrder = visibleLayerIds.reduce(
      (acc, id) => Math.max(acc, layers[id]?.order ?? id),
      -1
    );
    const patch: Partial<LayerConfig> =
      preset === 'engrave'
        ? { name: 'Gravering', mode: 'fill', speed: 3000, power: 40, lineInterval: 0.15, airAssist: false, order: maxOrder + 1 }
        : preset === 'fine'
        ? { name: 'Fin gravering', mode: 'fill', speed: 4000, power: 22, lineInterval: 0.10, airAssist: false, order: maxOrder + 1 }
        : { name: 'Gennemskæring', mode: 'line', speed: 320, power: 90, passes: 1, airAssist: true, order: maxOrder + 1 };

    setLayers((prev) => ({ ...prev, [nextId]: { ...prev[nextId], ...patch } }));
    setPinnedLayerIds((prev) => [...prev, nextId]);
    setActiveLayerId(nextId);
    if (selectedIds.length > 0) {
      commitShapes(shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, layerId: nextId } : s)));
      notify(`Tilføjede ${layers[nextId].code} (${patch.name}) og tildelte ${selectedIds.length} objekt(er)`);
    } else {
      notify(`Tilføjede nyt lag ${layers[nextId].code} (${patch.name})`);
    }
  };

  const handleMoveLayer = (id: number, dir: -1 | 1) => {
    const ordered = [...visibleLayerIds].sort((a, b) => {
      const oa = layers[a]?.order ?? a;
      const ob = layers[b]?.order ?? b;
      return oa === ob ? a - b : oa - ob;
    });
    const idx = ordered.indexOf(id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= ordered.length) return;
    [ordered[idx], ordered[target]] = [ordered[target], ordered[idx]];
    setLayers((prev) => {
      const next = { ...prev };
      ordered.forEach((lid, orderIdx) => {
        next[lid] = { ...next[lid], order: orderIdx };
      });
      return next;
    });
  };

  const handleRemoveLayer = (id: number) => {
    const remaining = visibleLayerIds.filter((lid) => lid !== id);
    if (remaining.length === 0) return;
    const fallbackId = remaining[0];
    const countOnLayer = shapes.filter((s) => s.layerId === id).length;
    if (countOnLayer > 0) {
      const ok = window.confirm(
        `Lag ${layers[id].code} bruges af ${countOnLayer} objekt(er).\nVil du fjerne laget fra listen og flytte objekterne til ${layers[fallbackId].code}?`
      );
      if (!ok) return;
      commitShapes(shapes.map((s) => (s.layerId === id ? { ...s, layerId: fallbackId } : s)));
    }
    setPinnedLayerIds((prev) => prev.filter((lid) => lid !== id));
    if (activeLayerId === id) setActiveLayerId(fallbackId);
    notify(`Fjernede lag ${layers[id].code}`);
  };

  const handleSelectLayerPalette = (layerId: number) => {
    setActiveLayerId(layerId);
    if (selectedIds.length > 0) {
      commitShapes(
        shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, layerId } : s))
      );
      notify(`Tildelte lag ${layers[layerId].code} til ${selectedIds.length} objekt(er)`);
    }
  };

  const handleUpdateBounds = (patch: Partial<{ x: number; y: number; w: number; h: number }>) => {
    if (!selBounds) return;
    let { minX, minY, width, height } = selBounds;
    if (patch.x !== undefined) minX = patch.x;
    if (patch.y !== undefined) minY = patch.y;
    if (patch.w !== undefined) {
      if (lockAspect && width > 0.001) height = (height / width) * patch.w;
      width = patch.w;
    }
    if (patch.h !== undefined) {
      if (lockAspect && height > 0.001) width = (width / height) * patch.h;
      height = patch.h;
    }
    const nextBounds = { minX, minY, maxX: minX + width, maxY: minY + height, width, height };
    commitShapes(
      shapes.map((s) =>
        selectedIds.includes(s.id) ? scaleShapeFromBounds(s, selBounds, nextBounds) : s
      )
    );
  };

  const handleUpdateRotation = (deg: number) => {
    commitShapes(
      shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, rotation: deg } : s))
    );
  };

  const handleMirror = (axis: 'h' | 'v') => {
    if (!selBounds) return;
    const pivot = {
      x: selBounds.minX + selBounds.width / 2,
      y: selBounds.minY + selBounds.height / 2,
    };
    commitShapes(
      shapes.map((s) => (selectedIds.includes(s.id) ? mirrorShape(s, axis, pivot) : s))
    );
  };

  const handleAlign = (dir: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom') => {
    if (!selBounds) return;
    const refBounds =
      selectedShapes.length === 1
        ? {
            minX: 0,
            minY: 0,
            maxX: mode === 'laser' ? laserOptions.bedWidth : vinylConfig.areaX,
            maxY: mode === 'laser' ? laserOptions.bedHeight : vinylConfig.areaY,
            width: mode === 'laser' ? laserOptions.bedWidth : vinylConfig.areaX,
            height: mode === 'laser' ? laserOptions.bedHeight : vinylConfig.areaY,
          }
        : selBounds;

    commitShapes(
      shapes.map((s) => {
        if (!selectedIds.includes(s.id)) return s;
        const b = getSelectionBounds([s])!;
        let dx = 0;
        let dy = 0;
        if (dir === 'left') dx = refBounds.minX - b.minX;
        if (dir === 'right') dx = refBounds.maxX - b.maxX;
        if (dir === 'cx') dx = refBounds.minX + refBounds.width / 2 - (b.minX + b.width / 2);
        if (dir === 'top') dy = refBounds.minY - b.minY;
        if (dir === 'bottom') dy = refBounds.maxY - b.maxY;
        if (dir === 'cy') dy = refBounds.minY + refBounds.height / 2 - (b.minY + b.height / 2);
        return moveShape(s, dx, dy);
      })
    );
  };

  const handleOffset = () => {
    const raw = window.prompt('Offset-afstand i mm (positiv = udad, negativ = indad):', '3');
    if (raw === null) return;
    const dist = parseFloat(raw);
    if (!isFinite(dist) || dist === 0) return;
    const created = selectedShapes.map((s) => createOffsetShape(s, dist));
    commitShapes([...shapes, ...created]);
    setSelectedIds(created.map((c) => c.id));
    notify(`Oprettede ${created.length} offset-kontur(er) (${dist} mm)`);
  };

  const handleBoolean = (op: BooleanOp) => {
    if (selectedShapes.length < 2) return;
    const res = performBoolean(selectedShapes, op, activeLayerId);
    if (res.length === 0) {
      notify('Ingen resulterende kontur (tjek at formerne overlapper).');
      return;
    }
    commitShapes([...shapes.filter((s) => !selectedIds.includes(s.id)), ...res]);
    setSelectedIds(res.map((r) => r.id));
    notify(`Boolean ${op} oprettede ${res.length} kontur(er)`);
  };

  const handleWeld = () => handleBoolean('union');

  const handleVectorizeText = async (txt: TextShape) => {
    try {
      const family = fontFamilies.includes(txt.fontFamily)
        ? txt.fontFamily
        : fontFamilies[0] || txt.fontFamily;
      const res = await api.textToPaths(txt.text, family, false, false);
      if (!res.paths || res.paths.length === 0) {
        notify('Kunne ikke vektorisere teksten.');
        return;
      }
      const scale = txt.fontSize / Math.max(1, res.height);
      const gid = uid();
      const paths: PathShape[] = res.paths
        .filter((pts) => pts.length >= 2)
        .map((pts, idx) => ({
          id: uid(),
          name: `${txt.text} #${idx + 1}`,
          kind: 'path',
          layerId: txt.layerId,
          groupId: gid,
          rotation: txt.rotation,
          points: pts.map(([x, y]) => ({ x: txt.x + x * scale, y: txt.y + y * scale })),
          closed: true,
        }));
      commitShapes([...shapes.filter((s) => s.id !== txt.id), ...paths]);
      setSelectedIds(paths.map((p) => p.id));
      notify(`Konverterede "${txt.text}" til ${paths.length} ægte TrueType vektor-stier!`);
    } catch (err) {
      notify(`Vektor-tekst fejlede: ${(err as Error).message}`);
    }
  };

  const handleMoveLaserTo = (mm: { x: number; y: number }) =>
    withBusy(async () => {
      const mx = Math.max(0, Math.min(laserOptions.bedWidth, mm.x));
      const my = Math.max(0, Math.min(laserOptions.bedHeight, laserOptions.bedHeight - mm.y));
      await api.consoleLaser(`G90\nG0 X${mx.toFixed(2)} Y${my.toFixed(2)}`);
      notify(`Kørte laserhoved til X:${mx.toFixed(1)} Y:${my.toFixed(1)} mm`);
    });

  const handleGroup = () => {
    if (selectedIds.length < 2) return;
    const gid = uid();
    commitShapes(shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, groupId: gid } : s)));
    notify(`Grupperede ${selectedIds.length} objekter`);
  };

  const handleUngroup = () => {
    if (selectedIds.length === 0) return;
    commitShapes(shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, groupId: undefined } : s)));
    notify('Opløste gruppe');
  };

  const handleQuickMode = (preset: 'cut' | 'engrave' | 'fine' | 'outline') => {
    if (selectedIds.length === 0) return;
    const targetId = preset === 'cut' ? 0 : preset === 'engrave' ? 1 : preset === 'outline' ? 2 : 3;
    const patch: Partial<LayerConfig> =
      preset === 'cut'
        ? { name: 'Gennemskæring', mode: 'line', speed: 320, power: 90, airAssist: true }
        : preset === 'engrave'
        ? { name: 'Gravering', mode: 'fill', speed: 3000, power: 40, lineInterval: 0.15, airAssist: false }
        : preset === 'outline'
        ? { name: 'Omrids / Markering', mode: 'line', speed: 1500, power: 28, airAssist: false }
        : { name: 'Fin gravering', mode: 'fill', speed: 4000, power: 22, lineInterval: 0.10, airAssist: false };

    setLayers((prev) => ({ ...prev, [targetId]: { ...prev[targetId], ...patch } }));
    setPinnedLayerIds((prev) => (prev.includes(targetId) ? prev : [...prev, targetId]));
    setActiveLayerId(targetId);
    commitShapes(shapes.map((s) => (selectedIds.includes(s.id) ? { ...s, layerId: targetId } : s)));
    notify(`Satte ${selectedIds.length} objekt(er) til ${patch.name} (${layers[targetId].code})`);
  };

  const handleCreateCutOutline = (offsetMm: number) => {
    if (selectedShapes.length === 0) return;
    const created = selectedShapes.map((s) => ({
      ...createOffsetShape(s, offsetMm),
      layerId: 0, // Gennemskæring (C00)
    }));
    setPinnedLayerIds((prev) => (prev.includes(0) ? prev : [...prev, 0]));
    commitShapes([...shapes, ...created]);
    setSelectedIds(created.map((c) => c.id));
    notify(`Oprettede udskærings-omrids (+${offsetMm} mm) på lag C00`);
  };

  const handleQuickAddAt = (kind: 'text' | 'rect' | 'ellipse', mm: { x: number; y: number }) => {
    if (kind === 'text') {
      const txt = window.prompt('Indtast tekst:', 'Kerfbound');
      if (!txt || !txt.trim()) return;
      const s: CadShape = {
        id: uid(),
        name: `Tekst "${txt.trim()}"`,
        kind: 'text',
        layerId: activeLayerId,
        rotation: 0,
        x: mm.x,
        y: mm.y,
        text: txt.trim(),
        fontSize: 22,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      };
      commitShapes([...shapes, s]);
      setSelectedIds([s.id]);
    } else if (kind === 'rect') {
      const s: CadShape = {
        id: uid(),
        name: 'Rektangel',
        kind: 'rect',
        layerId: activeLayerId,
        rotation: 0,
        x: mm.x - 30,
        y: mm.y - 20,
        width: 60,
        height: 40,
        cornerRadius: 4,
      };
      commitShapes([...shapes, s]);
      setSelectedIds([s.id]);
    } else {
      const s: CadShape = {
        id: uid(),
        name: 'Cirkel',
        kind: 'ellipse',
        layerId: activeLayerId,
        rotation: 0,
        cx: mm.x,
        cy: mm.y,
        rx: 25,
        ry: 25,
      };
      commitShapes([...shapes, s]);
      setSelectedIds([s.id]);
    }
  };

  const handleConvertToPath = () => {
    commitShapes(
      shapes.map((s) => (selectedIds.includes(s.id) ? convertToPath(s) : s))
    );
    setActiveTool('node');
    notify('Konverteret til sti — træk i punkterne for at redigere');
  };

  const handleDuplicate = () => {
    if (selectedShapes.length === 0) return;
    const clones = selectedShapes.map((s) => moveShape({ ...s, id: uid() }, 10, 10));
    commitShapes([...shapes, ...clones]);
    setSelectedIds(clones.map((c) => c.id));
  };

  // Project IO
  const handleSaveProject = () => {
    const proj: KerfboundProject = {
      format: 'kerfbound-v2',
      name: projectName,
      mode,
      shapes,
      layers,
      vinyl: vinylConfig,
      laserOptions,
      notes: projectNotes || undefined,
    };
    const blob = new Blob([JSON.stringify(proj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${projectName.replace(/\s+/g, '-')}.kerfbound`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleOpenProject = async (file: File) => {
    try {
      const data = JSON.parse(await file.text()) as KerfboundProject;
      if (data.format !== 'kerfbound-v2' || !Array.isArray(data.shapes)) {
        throw new Error('Ugyldig projektfil');
      }
      setProjectName(data.name || file.name.replace(/\.kerfbound$/i, ''));
      setMode(data.mode || 'laser');
      commitShapes(data.shapes);
      if (data.layers) setLayers(data.layers);
      if (data.vinyl) setVinylConfig(data.vinyl);
      if (data.laserOptions) setLaserOptions(data.laserOptions);
      setProjectNotes(data.notes || '');
      try { localStorage.setItem('kerfbound.notes', data.notes || ''); } catch { /* ignore */ }
      setSelectedIds([]);
      setZoomFitNonce((n) => n + 1);
      notify(`Åbnede projekt: ${data.name}`);
    } catch (err) {
      notify(`Kunne ikke åbne projekt: ${(err as Error).message}`);
    }
  };

  const handleImportSvg = async (file: File) => {
    const text = await file.text();
    const lower = file.name.toLowerCase();

    if (lower.endsWith('.lbrn2') || lower.endsWith('.lbrn')) {
      const { shapes: imported, layerPatches } = parseLbrnToProject(text);
      if (imported.length === 0) {
        notify('Ingen vektorformer fundet i LightBurn-filen');
        return;
      }
      const patchIds = Object.keys(layerPatches).map(Number);
      if (patchIds.length > 0) {
        setLayers((prev) => {
          const next = { ...prev };
          for (const lid of patchIds) {
            next[lid] = { ...next[lid], ...layerPatches[lid] };
          }
          return next;
        });
        setPinnedLayerIds((prev) => Array.from(new Set([...prev, ...patchIds])));
      }
      commitShapes([...shapes, ...imported]);
      setSelectedIds(imported.map((s) => s.id));
      setZoomFitNonce((n) => n + 1);
      notify(`Importerede ${imported.length} objekt(er) & ${patchIds.length} lag fra LightBurn (${file.name})`);
      return;
    }

    const isDxf = lower.endsWith('.dxf');
    const isHpgl = lower.endsWith('.plt') || lower.endsWith('.hpgl');
    const isGcode = lower.endsWith('.gcode') || lower.endsWith('.nc') || lower.endsWith('.gc');
    const label = isDxf ? 'DXF' : isHpgl ? 'HPGL/PLT' : isGcode ? 'G-code' : 'SVG';

    const imported = isDxf
      ? parseDxfToShapes(text, activeLayerId)
      : isHpgl
      ? parseHpglToShapes(text, activeLayerId)
      : isGcode
      ? parseGcodeToShapes(text, activeLayerId)
      : parseSvgToShapes(text, activeLayerId);

    if (imported.length === 0) {
      notify(`Ingen vektorformer fundet i ${label}-filen`);
      return;
    }
    commitShapes([...shapes, ...imported]);
    setSelectedIds(imported.map((s) => s.id));
    setZoomFitNonce((n) => n + 1);
    notify(`Importerede ${imported.length} objekt(er) fra ${label} (${file.name})`);
  };

  const handleImportImage = async (file: File) => {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('Kunne ikke læse billedfil'));
        r.readAsDataURL(file);
      });
      const img = await loadImageAsync(dataUrl);
      const maxW = 140;
      const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
      const w = aspect >= 1 ? maxW : maxW * aspect;
      const h = aspect >= 1 ? maxW / aspect : maxW;
      const shape: ImageShape = {
        id: uid(),
        name: file.name,
        kind: 'image',
        layerId: activeLayerId,
        rotation: 0,
        x: 40,
        y: 40,
        width: w,
        height: h,
        dataUrl,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        dither: 'jarvis',
        dpi: 200,
        contrast: 0,
        brightness: 0,
        gamma: 1.0,
        invert: false,
        threshold: 128,
      };
      commitShapes([...shapes, shape]);
      setSelectedIds([shape.id]);
      notify(`Importerede billede (${Math.round(w)}×${Math.round(h)} mm) — vælg Dither eller Spor → Vektor`);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const updateCameraCal = (patch: Partial<CameraCalibration>) => {
    setCameraCalibration((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem('kerfbound-cam-cal', JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  // G-code generation & laser actions
  const gcodeShapes = useMemo(
    () => (laserOptions.cutSelectedOnly && selectedShapes.length > 0 ? selectedShapes : shapes),
    [laserOptions.cutSelectedOnly, selectedShapes, shapes]
  );
  const gcodeResult = useMemo(
    () => generateLaserGcode(gcodeShapes, layers, laserOptions),
    [gcodeShapes, layers, laserOptions]
  );

  const vinylPreviewResult = useMemo(
    () => (vinylPreviewOpen ? generateVinylPreview(shapes, vinylConfig) : null),
    [vinylPreviewOpen, shapes, vinylConfig]
  );

  const handleOpenPreview = async () => {
    if (mode === 'laser') {
      const resolved = await resolveVectorizedShapes(gcodeShapes, fontFamilies);
      setResolvedGcode(generateLaserGcode(resolved, layers, laserOptions));
      setPreviewOpen(true);
    } else {
      const resolved = await resolveVectorizedShapes(shapes, fontFamilies);
      setResolvedVinylPreview(generateVinylPreview(resolved, vinylConfig));
      setVinylPreviewOpen(true);
    }
  };

  const applyMachineProfile = useCallback((m: MachineProfile, silent = false) => {
    setActiveMachineId(m.id);
    setMode(m.kind);
    try {
      localStorage.setItem(`kerfbound.lastMachine.${m.kind}`, m.id);
    } catch { /* ignore */ }
    if (m.kind === 'laser') {
      setLaserOptions((prev) => ({
        ...prev,
        bedWidth: m.widthMm,
        bedHeight: m.heightMm,
        maxS: m.maxS ?? prev.maxS,
        useM4: m.useM4 ?? prev.useM4,
      }));
    } else {
      setVinylConfig((prev) => ({
        ...prev,
        machineWidth: m.widthMm,
        areaX: Math.min(prev.areaX, m.widthMm),
      }));
    }
    setZoomFitNonce((n) => n + 1);
    if (!silent) notify(`Skiftede til ${m.name}`);
  }, [notify]);

  const handleSelectMachine = useCallback((m: MachineProfile) => {
    applyMachineProfile(m, false);
  }, [applyMachineProfile]);

  // Auto-detect connected laser model from GRBL $$ settings/firmware and jump to matching library profile
  useEffect(() => {
    const isConnected = Boolean(laser?.connected);
    if (!isConnected) {
      lastDetectedLaserRef.current = '';
      return;
    }
    const settings = laser?.profile?.settings;
    const widthMm = settings?.['130'];
    const heightMm = settings?.['131'];
    const maxS = settings?.['30'];
    const maxSpeedMmMin = settings?.['110'];
    const firmware = laser?.profile?.firmware ?? '';
    const fingerprint = `${widthMm ?? ''}x${heightMm ?? ''}:${maxS ?? ''}:${maxSpeedMmMin ?? ''}:${firmware}`;
    if (lastDetectedLaserRef.current === fingerprint) return;

    const matched = matchLaserProfile(machines, {
      widthMm,
      heightMm,
      maxS,
      maxSpeedMmMin,
      firmware,
    });
    lastDetectedLaserRef.current = fingerprint;

    if (matched) {
      applyMachineProfile(matched, true);
      const dims = widthMm && heightMm ? ` (${Math.round(widthMm)}×${Math.round(heightMm)} mm)` : '';
      notify(`Genkendte laser: ${matched.name}${dims}`);
    }
  }, [laser, machines, applyMachineProfile, notify]);

  const handleUploadFont = async (file: File) => {
    try {
      const families = await api.uploadFont(file);
      if (Array.isArray(families)) setFontFamilies(families);
      notify(`Uploadet skrifttype: ${file.name}`);
    } catch (err) {
      notify(`Font-upload fejlede: ${(err as Error).message}`);
      throw err;
    }
  };

  const handleExportSvg = async () => {
    const resolved = await resolveVectorizedShapes(shapes, fontFamilies);
    const svg = exportShapesToSvg(resolved, false, false, false);
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${projectName.replace(/\s+/g, '-')}.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify('Eksporterede ren .svg fil med ægte vektor-tekst');
  };

  const handleExportDxf = async () => {
    const resolved = await resolveVectorizedShapes(shapes, fontFamilies);
    const dxf = exportShapesToDxf(resolved);
    const blob = new Blob([dxf], { type: 'application/dxf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${projectName.replace(/\s+/g, '-')}.dxf`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify('Eksporterede CAD .dxf fil med ægte vektor-tekst');
  };

  const handleMaskImage = async () => {
    const img = selectedShapes.find((s) => s.kind === 'image') as ImageShape | undefined;
    const mask = selectedShapes.find((s) => s.kind !== 'image');
    if (!img || !mask) return;
    try {
      const clippedUrl = await maskImageWithPolylines(img, shapeToPolylines(mask));
      const updatedImg: ImageShape = { ...img, dataUrl: clippedUrl, name: `${img.name} (Klippet)` };
      commitShapes(shapes.map((s) => (s.id === img.id ? updatedImg : s)));
      setSelectedIds([img.id]);
      notify('Klippede billede efter formen (Image Mask)!');
    } catch (err) {
      notify(`Image Mask fejlede: ${(err as Error).message}`);
    }
  };

  const handleDropFiles = async (files: FileList) => {
    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.kerfbound') || lower.endsWith('.json')) {
        await handleOpenProject(file);
      } else if (/\.(svg|dxf|lbrn2|lbrn|plt|hpgl|gcode|nc|gc)$/i.test(lower)) {
        await handleImportSvg(file);
      } else if (/\.(png|jpe?g|webp|bmp)$/i.test(lower)) {
        await handleImportImage(file);
      }
    }
  };
  const handleExportGcode = async () => {
    const resolved = await resolveVectorizedShapes(gcodeShapes, fontFamilies);
    const built = generateLaserGcode(resolved, layers, laserOptions);
    const blob = new Blob([built.gcode], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${projectName.replace(/\s+/g, '-')}.gcode`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSendConsole = async (command: string) => {
    setConsoleLog((l) => [...l, { dir: 'tx', text: command }]);
    try {
      const resp = await api.consoleLaser(command);
      setLaser(resp.laser);
      setConsoleLog((l) => [
        ...l,
        ...(resp.lines.length ? resp.lines : ['ok']).map((text) => ({ dir: 'rx' as const, text })),
      ]);
    } catch (err) {
      setConsoleLog((l) => [...l, { dir: 'err', text: (err as Error).message }]);
    }
  };

  const handleRunLaserJob = () =>
    withBusy(async () => {
      setPreviewOpen(false);
      const t0 = Date.now();
      notify('Klargør og sender G-code job til laseren…');
      const resolved = await resolveVectorizedShapes(gcodeShapes, fontFamilies);
      const built = generateLaserGcode(resolved, layers, laserOptions);
      const res = await api.runLaserGcode(built.gcode);
      setLaser(res.laser);
      api
        .addJobHistory({
          id: uid(),
          machine: 'laser',
          name: projectName,
          timestamp: Date.now(),
          durationSec: (Date.now() - t0) / 1000,
          status: res.stopped ? 'stopped' : 'done',
        })
        .catch(() => {});
      notify(res.stopped ? 'Laserjob stoppet' : 'Laserjob færdigt!');
    });

  const handleSendVinyl = () =>
    withBusy(async () => {
      if (shapes.length === 0) throw new Error('Tegn eller importér noget først.');
      const resolved = await resolveVectorizedShapes(shapes, fontFamilies);
      const svg = exportShapesToSvg(
        resolved,
        vinylConfig.mirrorX,
        Boolean(vinylConfig.weedingLines),
        Boolean(vinylConfig.weedingVertical)
      );
      const design = await api.importDesign(svg);
      await api.addVinylJob({
        name: projectName,
        design,
        settings: {
          machine_width: vinylConfig.machineWidth,
          area_x: vinylConfig.areaX,
          area_y: vinylConfig.areaY,
          copies: vinylConfig.copies,
          columns: vinylConfig.columns,
          spacing: vinylConfig.spacing,
          weed: vinylConfig.weed,
          overcut: vinylConfig.overcut,
          inside_first: vinylConfig.insideFirst,
          return_to_origin: vinylConfig.returnToOrigin,
        },
      });
      await refreshHardware();
      api
        .addJobHistory({
          id: uid(),
          machine: 'vinyl',
          name: projectName,
          timestamp: Date.now(),
          durationSec: 0,
          status: 'queued',
        })
        .catch(() => {});
      try {
        const b = getSelectionBounds(shapes.filter((s) => !s.hidden && s.kind !== 'image'));
        const addM = b ? Math.max(0.05, ((b.height * vinylConfig.copies) / Math.max(1, vinylConfig.columns)) / 1000) : 0.1;
        const prevM = Number(localStorage.getItem('kerfbound.vinylMeters')) || 0;
        localStorage.setItem('kerfbound.vinylMeters', String(prevM + addM));
      } catch { /* ignore */ }
      notify('Lagt i Megacut skærekø!');
    });

  const handleVinylTestCut = () =>
    withBusy(async () => {
      const svg = generateTestCutSvg();
      const design = await api.importDesign(svg);
      await api.addVinylJob({
        name: 'Test Cut (15×15 mm)',
        design,
        settings: {
          machine_width: vinylConfig.machineWidth,
          area_x: vinylConfig.areaX,
          area_y: vinylConfig.areaY,
          copies: 1,
          columns: 1,
          spacing: 5,
          weed: 0,
          overcut: vinylConfig.overcut,
          inside_first: true,
          return_to_origin: true,
        },
      });
      await refreshHardware();
      notify('Test Cut (15×15 mm) lagt i Megacut-køen!');
    });

  const handleParkVinylJob = async () => {
    const suggested = projectName === 'Unavngivet projekt' ? `Vinyl-opgave ${parkedVinylJobs.length + 1}` : projectName;
    const name = window.prompt('Navn på parkeret vinyl-opgave:', suggested);
    if (!name || !name.trim()) return;
    try {
      const updated = await api.saveVinylArchive({
        id: uid(),
        name: name.trim(),
        savedAt: Date.now(),
        shapes,
        config: vinylConfig,
      });
      setParkedVinylJobs(updated);
      notify(`Parkerede "${name.trim()}" på Raspberry Pi’en`);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  if (remoteMode) {
    return (
      <>
        <MobileRemoteView
          mode={mode}
          laser={laser}
          vinyl={vinylStatus}
          tools={tools}
          busy={busy}
          onModeChange={setMode}
          onExitRemote={() => setRemoteMode(false)}
          onHome={() =>
            withBusy(async () => {
              setLaser(await api.homeLaser());
              notify('Laser kørt til hjemmeposition');
            })
          }
          onJog={(x, y, step) =>
            withBusy(async () => {
              setLaser(await api.jogLaser(x, y, step));
            })
          }
          onFire={(on, power) =>
            withBusy(async () => {
              setLaser(await api.fireLaser(on, power));
            })
          }
          onFrame={(firePct) =>
            withBusy(async () => {
              const gcode = generateFrameGcode(shapes, laserOptions, firePct);
              if (!gcode) throw new Error('Ingen objekter at indramme.');
              const res = await api.runLaserGcode(gcode);
              setLaser(res.laser);
            })
          }
          onRealtime={(action) =>
            withBusy(async () => {
              setLaser(await api.realtimeLaser(action));
            })
          }
          onStopLaser={() =>
            withBusy(async () => {
              await api.stopLaserFrame().catch(() => {});
              await api.realtimeLaser('reset').catch(() => {});
              notify('Laser stoppet');
            })
          }
          onToggleTool={(name, on) =>
            withBusy(async () => {
              setTools(await api.setTool(name, on));
            })
          }
          onTestCut={handleVinylTestCut}
          onStartVinylJob={(id) =>
            withBusy(async () => {
              await api.startVinylJob(id);
              await refreshHardware();
            })
          }
          onStopVinylJob={(id) =>
            withBusy(async () => {
              await api.stopVinylJob(id);
              await refreshHardware();
            })
          }
        />
        {toast && <div className="toast">{toast}</div>}
      </>
    );
  }

  return (
    <div
      className="studio-root"
      data-mode={mode}
      data-theme={theme}
      onDragOver={(e) => {
        e.preventDefault();
        if (!draggingFile) setDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingFile(false);
        if (e.dataTransfer.files?.length) handleDropFiles(e.dataTransfer.files);
      }}
    >
      <TopBar
        mode={mode}
        machines={machines}
        activeMachineId={activeMachineId}
        onSelectMachine={handleSelectMachine}
        onModeChange={(nextMode) => {
          setMode(nextMode);
          const match = machines.find((x) => x.kind === nextMode);
          if (match) handleSelectMachine(match);
        }}
        projectName={projectName}
        onNewProject={() => setTemplatesOpen(true)}
        onOpenProject={handleOpenProject}
        onOpenPiProjects={() => setProjectsOpen(true)}
        onOpenPreflight={() => setPreflightOpen(true)}
        onSaveProject={handleSaveProject}
        onImportSvg={handleImportSvg}
        onImportImage={handleImportImage}
        onOpenGenerators={() => setGeneratorsOpen(true)}
        onExportSvg={handleExportSvg}
        onExportDxf={handleExportDxf}
        onExportGcode={handleExportGcode}
        onOpenPreview={handleOpenPreview}
        cameraOverlay={cameraOverlay}
        onToggleCameraOverlay={() => {
          setCameraOverlay((v) => {
            if (!v) setCameraSnapshotNonce(Date.now());
            return !v;
          });
        }}
        onRefreshCameraSnapshot={() => {
          setCameraSnapshotNonce(Date.now());
          notify('Opdaterede kamera-baggrund');
        }}
        laser={laser}
        vinyl={vinylStatus}
        network={network}
        onOpenNetwork={() => setNetworkOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenPricing={() => setPricingOpen(true)}
        onOpenRemote={() => setRemoteMode(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenHelp={openHelp}
        theme={theme}
        onToggleTheme={() => {
          const next = theme === 'dark' ? 'light' : 'dark';
          setTheme(next);
          try { localStorage.setItem('kerfbound.theme', next); } catch { /* ignore */ }
        }}
        version={version}
      />

      <TransformBar
        selectionCount={selectedIds.length}
        bounds={selBounds}
        rotation={selectedShapes[0]?.rotation ?? 0}
        lockAspect={lockAspect}
        onToggleLockAspect={() => setLockAspect((v) => !v)}
        onUpdateBounds={handleUpdateBounds}
        onUpdateRotation={handleUpdateRotation}
        onMirror={handleMirror}
        onAlign={handleAlign}
        onDistribute={(axis) => commitShapes(distributeShapes(shapes, selectedIds, axis))}
        onOffset={handleOffset}
        onWeld={handleWeld}
        onGroup={handleGroup}
        onUngroup={handleUngroup}
        onConvertToPath={handleConvertToPath}
        onDuplicate={handleDuplicate}
        onDelete={() => {
          commitShapes(shapes.filter((s) => !selectedIds.includes(s.id)));
          setSelectedIds([]);
        }}
        canUndo={history.length > 0}
        canRedo={future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        snapGrid={snapGrid}
        onToggleSnapGrid={() => setSnapGrid((v) => !v)}
        onZoomFit={() => setZoomFitNonce((n) => n + 1)}
      />

      <div className="studio-body">
        <ToolRail mode={mode} activeTool={activeTool} onSelectTool={setActiveTool} />

        <div className="canvas-column" style={{ position: 'relative' }}>
          {shapes.length === 0 && (
            <div
              style={{
                position: 'absolute',
                bottom: 54,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                borderRadius: 999,
                background: 'rgba(15, 23, 42, 0.88)',
                border: '1px solid var(--border)',
                backdropFilter: 'blur(8px)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
                fontSize: 12,
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ opacity: 0.72, marginRight: 2 }}>Hurtigstart:</span>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setActiveTool('text')}>
                Tekst
              </button>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setTemplatesOpen(true)}>
                Skabeloner
              </button>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setGeneratorsOpen(true)}>
                Generatorer
              </button>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setProjectsOpen(true)}>
                Pi-bibliotek
              </button>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setPaletteOpen(true)} title="Hurtigsøg (Ctrl+K)">
                Ctrl+K
              </button>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '4px 8px' }} onClick={() => setRightTab('ai')}>
                <Sparkles size={12} /> AI-hjælp
              </button>
            </div>
          )}
          <CadCanvas
            mode={mode}
            shapes={shapes}
            layers={layers}
            selectedIds={selectedIds}
            activeTool={activeTool}
            activeLayerId={activeLayerId}
            snapGrid={snapGrid}
            cameraOverlay={cameraOverlay}
            cameraSnapshotNonce={cameraSnapshotNonce}
            cameraLiveRefresh={cameraLiveRefresh}
            cameraCalibration={cameraCalibration}
            laser={laser}
            laserOptions={laserOptions}
            vinyl={vinylConfig}
            zoomFitNonce={zoomFitNonce}
            onSelectIds={setSelectedIds}
            onAddShape={(s) => {
              commitShapes([...shapes, s]);
              setSelectedIds([s.id]);
            }}
            onCommitShapes={commitShapes}
            onPreviewShapes={setShapes}
            onFinishTool={() => setActiveTool('select')}
            onMoveLaserTo={handleMoveLaserTo}
            onContextMenu={(screenX, screenY, mm) => setContextMenu({ screenX, screenY, mm })}
          />

          {mode === 'laser' && (
            <LayerPalette
              layers={layers}
              activeLayerId={activeLayerId}
              usedLayerIds={usedLayerIds}
              onSelectLayer={handleSelectLayerPalette}
            />
          )}
        </div>

        <aside className="right-dock">
          {mode === 'laser' ? (
            <>
              <div className="dock-tabs">
                <button
                  className={`dock-tab ${rightTab === 'layers' ? 'active' : ''}`}
                  onClick={() => setRightTab('layers')}
                  title="Skære- og graveringslag"
                >
                  <Layers size={13} /> Lag
                </button>
                <button
                  className={`dock-tab ${rightTab === 'laser' ? 'active' : ''}`}
                  onClick={() => setRightTab('laser')}
                  title="Laser & maskinstyring"
                >
                  <Flame size={13} /> Laser
                </button>
                <button
                  className={`dock-tab ${rightTab === 'library' ? 'active' : ''}`}
                  onClick={() => setRightTab('library')}
                  title="Materialebibliotek"
                >
                  <BookOpen size={13} /> Bib.
                </button>
                <button
                  className={`dock-tab ${rightTab === 'camera' ? 'active' : ''}`}
                  onClick={() => setRightTab('camera')}
                  title="Kamera & kalibrering"
                >
                  <Camera size={13} /> Kam
                </button>
                <button
                  className={`dock-tab ${rightTab === 'console' ? 'active' : ''}`}
                  onClick={() => setRightTab('console')}
                  title="GRBL Konsol"
                >
                  <Terminal size={13} /> GRBL
                </button>
                <button
                  className={`dock-tab ${rightTab === 'ai' ? 'active' : ''}`}
                  onClick={() => setRightTab('ai')}
                  title="AI Værksteds-hjælper (Ollama / Gemini / ChatGPT)"
                >
                  <Sparkles size={13} /> AI
                </button>
              </div>

              <div className="dock-scroll">
                {selectedShapes.length === 1 && (
                  <ShapePropertiesCard
                    shape={selectedShapes[0]}
                    fontFamilies={fontFamilies}
                    onUpdate={(patch) =>
                      commitShapes(
                        shapes.map((s) =>
                          s.id === selectedShapes[0].id ? ({ ...s, ...patch } as CadShape) : s
                        )
                      )
                    }
                    onVectorizeText={handleVectorizeText}
                    onUploadFont={handleUploadFont}
                    onOpenTrace={(img) => setTraceTarget(img)}
                    onOpenHelp={openHelp}
                  />
                )}

                {rightTab === 'layers' && (
                  <>
                    <CutsLayersPanel
                      layers={layers}
                      visibleLayerIds={visibleLayerIds}
                      usedLayerIds={usedLayerIds}
                      activeLayerId={activeLayerId}
                      selectedCount={selectedIds.length}
                      materials={materials}
                      onSelectLayer={setActiveLayerId}
                      onAddLayer={handleAddLayer}
                      onMoveLayer={handleMoveLayer}
                      onRemoveLayer={handleRemoveLayer}
                      onAssignSelectedToLayer={handleSelectLayerPalette}
                      onUpdateLayer={(id, patch) =>
                        setLayers((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
                      }
                      onSortInsideOut={() => {
                        const sorted = [...shapes].sort((a, b) => {
                          const ba = getSelectionBounds([a]);
                          const bb = getSelectionBounds([b]);
                          return ((ba?.width ?? 0) * (ba?.height ?? 0)) - ((bb?.width ?? 0) * (bb?.height ?? 0));
                        });
                        commitShapes(sorted);
                        notify('Sorterede objekter: mindste/indvendige først → yderkontur sidst!');
                      }}
                      onOpenHelp={openHelp}
                    />
                    <OutlinerPanel
                      mode={mode}
                      shapes={shapes}
                      layers={layers}
                      selectedIds={selectedIds}
                      onSelectIds={setSelectedIds}
                      onUpdateShape={(id, patch) =>
                        commitShapes(shapes.map((s) => (s.id === id ? ({ ...s, ...patch } as CadShape) : s)))
                      }
                      onDeleteShape={(id) => {
                        commitShapes(shapes.filter((s) => s.id !== id));
                        setSelectedIds((prev) => prev.filter((x) => x !== id));
                      }}
                      projectNotes={projectNotes}
                      onChangeProjectNotes={(next) => {
                        setProjectNotes(next);
                        try { localStorage.setItem('kerfbound.notes', next); } catch { /* ignore */ }
                      }}
                    />
                  </>
                )}
                {rightTab === 'laser' && (
                  <LaserControlPanel
                    laser={laser}
                    tools={tools}
                    options={laserOptions}
                    busy={busy}
                    onUpdateOptions={(patch) => setLaserOptions((prev) => ({ ...prev, ...patch }))}
                    onHome={() =>
                      withBusy(async () => {
                        setLaser(await api.homeLaser());
                        notify('Laser kørt til hjemmeposition');
                      })
                    }
                    onJog={(x, y, step) =>
                      withBusy(async () => {
                        setLaser(await api.jogLaser(x, y, step));
                      })
                    }
                    onGotoMachinePos={(x, y) =>
                      withBusy(async () => {
                        await api.consoleLaser(`G90\nG0 X${x.toFixed(2)} Y${y.toFixed(2)}`);
                        notify(`Kørte til X:${x.toFixed(1)} Y:${y.toFixed(1)} mm`);
                      })
                    }
                    onFire={(on, power) =>
                      withBusy(async () => {
                        setLaser(await api.fireLaser(on, power));
                      })
                    }
                    onRealtime={(action) =>
                      withBusy(async () => {
                        setLaser(await api.realtimeLaser(action));
                        notify(`GRBL: ${action}`);
                      })
                    }
                    onUnlock={() =>
                      withBusy(async () => {
                        const resp = await api.consoleLaser('$X');
                        setLaser(resp.laser);
                        notify('GRBL Alarm låst op ($X)');
                      })
                    }
                    onToggleTool={(name, on) =>
                      withBusy(async () => {
                        setTools(await api.setTool(name, on));
                      })
                    }
                    onRunJob={handleRunLaserJob}
                    onFrame={(firePct) =>
                      withBusy(async () => {
                        const gcode = generateFrameGcode(shapes, laserOptions, firePct);
                        if (!gcode) throw new Error('Ingen objekter at indramme.');
                        notify(firePct > 0 ? 'Kører fokus-ramme (1%)…' : 'Kører tør-ramme…');
                        const res = await api.runLaserGcode(gcode);
                        setLaser(res.laser);
                      })
                    }
                    onStopJob={() =>
                      withBusy(async () => {
                        await api.stopLaserFrame().catch(() => {});
                        await api.realtimeLaser('reset').catch(() => {});
                        notify('Laser stoppet');
                      })
                    }
                    onOpenMaterialTest={() => setGeneratorsOpen(true)}
                    onReadProfile={() =>
                      withBusy(async () => {
                        setLaser(await api.readLaserProfile());
                        notify('GRBL-profil indlæst');
                      })
                    }
                    onOpenHelp={openHelp}
                  />
                )}
                {rightTab === 'library' && (
                  <LibraryPanel
                    materials={materials}
                    activeLayerCode={layers[activeLayerId]?.code || 'C00'}
                    onApply={(preset) => {
                      setLayers((prev) => ({
                        ...prev,
                        [activeLayerId]: {
                          ...prev[activeLayerId],
                          mode: preset.mode,
                          speed: preset.speed,
                          power: preset.power,
                          passes: preset.passes,
                          lineInterval: preset.lineInterval,
                          airAssist: preset.airAssist,
                          name: `${preset.material} ${preset.thickness}`,
                        },
                      }));
                      notify(`Anvendte ${preset.material} på lag ${layers[activeLayerId]?.code}`);
                    }}
                    onSaveMaterials={(next) => {
                      setMaterials(next);
                      api.saveMaterials(next).then(() => notify('Materialebibliotek gemt på Pi')).catch(() => {});
                    }}
                    onOpenHelp={openHelp}
                  />
                )}
                {rightTab === 'camera' && (
                  <CameraPanel
                    overlayEnabled={cameraOverlay}
                    liveRefresh={cameraLiveRefresh}
                    calibration={cameraCalibration}
                    onToggleOverlay={() => {
                      setCameraOverlay((v) => {
                        if (!v) setCameraSnapshotNonce(Date.now());
                        return !v;
                      });
                    }}
                    onToggleLiveRefresh={() => setCameraLiveRefresh((v) => !v)}
                    onRefreshSnapshot={() => {
                      setCameraSnapshotNonce(Date.now());
                      notify('Opdaterede kamera-baggrund');
                    }}
                    onUpdateCalibration={updateCameraCal}
                    onResetCalibration={() => updateCameraCal(DEFAULT_CAM_CAL)}
                    onOpenHelp={openHelp}
                  />
                )}
                {rightTab === 'console' && (
                  <ConsolePanel
                    log={consoleLog}
                    onSend={handleSendConsole}
                    onClear={() => setConsoleLog([])}
                    onOpenHelp={openHelp}
                  />
                )}
                {rightTab === 'ai' && (
                  <AiPanel
                    mode={mode}
                    shapes={shapes}
                    layers={layers}
                    laserOptions={laserOptions}
                    vinylConfig={vinylConfig}
                    laser={laser}
                    onApplyVinylPreset={(patch) => {
                      setVinylConfig((prev) => ({ ...prev, ...patch }));
                      setRightTab('layers');
                      notify('Brugte AI-forslag i Vinyl-opsætningen!');
                    }}
                    onApplyLayerPreset={(patch) => {
                      setLayers((prev) => ({
                        ...prev,
                        [activeLayerId]: { ...prev[activeLayerId], ...patch },
                      }));
                      setRightTab('layers');
                      notify(`Brugte AI-forslag på lag C${String(activeLayerId).padStart(2, '0')} (${patch.speed} mm/min · ${patch.power}%)`);
                    }}
                    onApplyMultipleLayers={(presets) => {
                      setLayers((prev) => {
                        const next = { ...prev };
                        presets.forEach((p, idx) => {
                          const targetId = Math.min(29, activeLayerId + idx);
                          next[targetId] = { ...next[targetId], ...p };
                        });
                        return next;
                      });
                      setPinnedLayerIds((prev) => {
                        const next = new Set(prev);
                        presets.forEach((_, idx) => next.add(Math.min(29, activeLayerId + idx)));
                        return Array.from(next);
                      });
                      setRightTab('layers');
                      notify(`Brugte AI-forslag på ${presets.length} lag!`);
                    }}
                    onInsertText={(txt) => {
                      const cx = Math.round(laserOptions.bedWidth / 2);
                      const cy = Math.round(laserOptions.bedHeight / 2);
                      const s: CadShape = {
                        id: uid(),
                        kind: 'text',
                        name: txt.slice(0, 24),
                        layerId: activeLayerId,
                        x: cx - Math.min(80, txt.length * 4),
                        y: cy - 10,
                        text: txt,
                        fontSize: 18,
                        fontFamily: fontFamilies[0] || 'sans-serif',
                        letterSpacing: 0,
                        rotation: 0,
                      };
                      commitShapes([...shapes, s]);
                      setSelectedIds([s.id]);
                      notify(`Indsatte AI-tekst: "${txt}"`);
                    }}
                    onInsertSvg={(svgText, label) => {
                      handleImportSvg(new File([svgText], label, { type: 'image/svg+xml' }));
                    }}
                    onInsertBatchTexts={(texts) => {
                      const cols = 2;
                      const created: CadShape[] = texts.map((txt, idx) => ({
                        id: uid(),
                        kind: 'text',
                        name: txt.slice(0, 22),
                        layerId: activeLayerId,
                        x: 20 + (idx % cols) * 140,
                        y: 25 + Math.floor(idx / cols) * 32,
                        text: txt,
                        fontSize: 16,
                        fontFamily: fontFamilies[0] || 'sans-serif',
                        letterSpacing: 0,
                        rotation: 0,
                      }));
                      commitShapes([...shapes, ...created]);
                      setSelectedIds(created.map((c) => c.id));
                      setZoomFitNonce((n) => n + 1);
                      notify(`Oprettede ${created.length} AI-skilte på canvas!`);
                    }}
                    onOpenAiSettings={() => setSettingsOpen(true)}
                  />
                )}
              </div>
            </>
          ) : (
            <>
              <div className="dock-tabs">
                <button
                  className={`dock-tab ${rightTab !== 'ai' ? 'active' : ''}`}
                  onClick={() => setRightTab('layers')}
                >
                  <Scissors size={14} /> Megacut Vinyl Studio
                </button>
                <button
                  className={`dock-tab ${rightTab === 'ai' ? 'active' : ''}`}
                  onClick={() => setRightTab('ai')}
                  title="AI Værksteds-hjælper (Ollama / Gemini / ChatGPT)"
                >
                  <Sparkles size={13} /> AI
                </button>
              </div>
              {rightTab === 'ai' ? (
                <div className="dock-scroll">
                  <AiPanel
                    mode={mode}
                    shapes={shapes}
                    layers={layers}
                    laserOptions={laserOptions}
                    vinylConfig={vinylConfig}
                    laser={laser}
                    onApplyVinylPreset={(patch) => {
                      setVinylConfig((prev) => ({ ...prev, ...patch }));
                      setRightTab('layers');
                      notify('Brugte AI-forslag i Vinyl-opsætningen!');
                    }}
                    onInsertText={(txt) => {
                      const s: CadShape = {
                        id: uid(),
                        kind: 'text',
                        name: txt.slice(0, 24),
                        layerId: activeLayerId,
                        x: 20,
                        y: 40,
                        text: txt,
                        fontSize: 28,
                        fontFamily: fontFamilies[0] || 'sans-serif',
                        letterSpacing: 0,
                        rotation: 0,
                      };
                      commitShapes([...shapes, s]);
                      setSelectedIds([s.id]);
                      notify(`Indsatte AI-tekst: "${txt}"`);
                    }}
                    onInsertSvg={(svgText, label) => {
                      handleImportSvg(new File([svgText], label, { type: 'image/svg+xml' }));
                    }}
                    onInsertBatchTexts={(texts) => {
                      const cols = 2;
                      const created: CadShape[] = texts.map((txt, idx) => ({
                        id: uid(),
                        kind: 'text',
                        name: txt.slice(0, 22),
                        layerId: activeLayerId,
                        x: 20 + (idx % cols) * 140,
                        y: 25 + Math.floor(idx / cols) * 32,
                        text: txt,
                        fontSize: 16,
                        fontFamily: fontFamilies[0] || 'sans-serif',
                        letterSpacing: 0,
                        rotation: 0,
                      }));
                      commitShapes([...shapes, ...created]);
                      setSelectedIds(created.map((c) => c.id));
                      setZoomFitNonce((n) => n + 1);
                      notify(`Oprettede ${created.length} AI-skilte på canvas!`);
                    }}
                    onOpenAiSettings={() => setSettingsOpen(true)}
                  />
                </div>
              ) : (
              <div className="dock-scroll">
                {selectedShapes.length === 1 && (
                  <ShapePropertiesCard
                    shape={selectedShapes[0]}
                    fontFamilies={fontFamilies}
                    onUpdate={(patch) =>
                      commitShapes(
                        shapes.map((s) =>
                          s.id === selectedShapes[0].id ? ({ ...s, ...patch } as CadShape) : s
                        )
                      )
                    }
                    onVectorizeText={handleVectorizeText}
                    onUploadFont={handleUploadFont}
                    onOpenTrace={(img) => setTraceTarget(img)}
                    onOpenHelp={openHelp}
                  />
                )}
                <VinylPanel
                  config={vinylConfig}
                  shapes={shapes}
                  status={vinylStatus}
                  parkedJobs={parkedVinylJobs}
                  busy={busy}
                  onUpdate={(patch) => setVinylConfig((prev) => ({ ...prev, ...patch }))}
                  onAutoNest={() => {
                    const nested = autoNestShapes(shapes, vinylConfig.areaX, vinylConfig.spacing || 4);
                    commitShapes(nested);
                    setZoomFitNonce((n) => n + 1);
                    notify(`Pakkede ${nested.length} objekt(er) tæt på ${vinylConfig.areaX} mm rulle`);
                  }}
                  onTestCut={handleVinylTestCut}
                  onOpenPreview={handleOpenPreview}
                  onAddRegMarks={() => {
                    const b = getSelectionBounds(selectedShapes.length > 0 ? selectedShapes : shapes);
                    if (!b) return;
                    const marks = generateRegistrationMarks(b, 0);
                    commitShapes([...shapes, ...marks]);
                    notify('Indsatte 4 Print & Cut registreringsmærker');
                  }}
                  onAddTileGuides={() => {
                    const b = getSelectionBounds(shapes);
                    if (!b) return;
                    const guides = generateTileGuides(b, vinylConfig.areaX, 10, 0);
                    if (guides.length === 0) {
                      notify(`Designet (${Math.round(b.width)} mm) er allerede smallere end folierullen (${vinylConfig.areaX} mm).`);
                      return;
                    }
                    commitShapes([...shapes, ...guides]);
                    notify(`Indsatte ${guides.length} bane-delingslinje(r) med 10 mm overlap`);
                  }}
                  onParkJob={handleParkVinylJob}
                  onLoadParkedJob={(job) => {
                    setProjectName(job.name);
                    commitShapes(job.shapes);
                    setVinylConfig(job.config);
                    setSelectedIds([]);
                    setZoomFitNonce((n) => n + 1);
                    notify(`Åbnede parkeret opgave: ${job.name}`);
                  }}
                  onDeleteParkedJob={async (id) => {
                    try {
                      setParkedVinylJobs(await api.deleteVinylArchive(id));
                      notify('Fjernede opgave fra parkering');
                    } catch (err) {
                      notify((err as Error).message);
                    }
                  }}
                  onSendToQueue={handleSendVinyl}
                  onStartJob={(id) =>
                    withBusy(async () => {
                      await api.startVinylJob(id);
                      await refreshHardware();
                    })
                  }
                  onStopJob={(id) =>
                    withBusy(async () => {
                      await api.stopVinylJob(id);
                      await refreshHardware();
                    })
                  }
                  onRemoveJob={(id) =>
                    withBusy(async () => {
                      await api.removeVinylJob(id);
                      await refreshHardware();
                    })
                  }
                  onOpenHelp={openHelp}
                />
                <OutlinerPanel
                  mode={mode}
                  shapes={shapes}
                  layers={layers}
                  selectedIds={selectedIds}
                  onSelectIds={setSelectedIds}
                  onUpdateShape={(id, patch) =>
                    commitShapes(shapes.map((s) => (s.id === id ? ({ ...s, ...patch } as CadShape) : s)))
                  }
                  onDeleteShape={(id) => {
                    commitShapes(shapes.filter((s) => s.id !== id));
                    setSelectedIds((prev) => prev.filter((x) => x !== id));
                  }}
                  projectNotes={projectNotes}
                  onChangeProjectNotes={(next) => {
                    setProjectNotes(next);
                    try { localStorage.setItem('kerfbound.notes', next); } catch { /* ignore */ }
                  }}
                />
              </div>
              )}
            </>
          )}
        </aside>
      </div>

      <StatusBar
        mode={mode}
        activeMachine={machines.find((m) => m.id === activeMachineId)}
        shapes={shapes}
        selectedIds={selectedIds}
        laser={laser}
        vinyl={vinylStatus}
        onPauseLaser={() => {
          api.realtimeLaser('pause').then((res) => { setLaser(res); notify('Pause (Feed Hold) sendt til laser'); }).catch((e: Error) => notify(e.message));
        }}
        onResumeLaser={() => {
          api.realtimeLaser('resume').then((res) => { setLaser(res); notify('Fortsætter laserjob'); }).catch((e: Error) => notify(e.message));
        }}
        onEmergencyStop={() => {
          if (mode === 'laser') {
            api.realtimeLaser('reset').then((res) => { setLaser(res); notify('Nødstop (Soft Reset) sendt til laser!'); }).catch((e: Error) => notify(e.message));
          } else {
            const active = vinylStatus?.jobs?.find((j) => j.stage === 'running' || j.stage === 'starting' || j.stage === 'cutting');
            if (active) {
              api.stopVinylJob(active.id).then(() => { refreshHardware(); notify('Stoppede vinylopgave!'); }).catch((e: Error) => notify(e.message));
            } else {
              notify('Ingen aktiv vinylopgave kører lige nu.');
            }
          }
        }}
      />

      {previewOpen && (
        <PreviewModal
          result={resolvedGcode || gcodeResult}
          bedWidth={laserOptions.bedWidth}
          bedHeight={laserOptions.bedHeight}
          laserConnected={Boolean(laser?.connected)}
          laserHomed={Boolean(laser?.homed)}
          onClose={() => setPreviewOpen(false)}
          onDownload={handleExportGcode}
          onRunOnLaser={handleRunLaserJob}
        />
      )}

      {vinylPreviewOpen && (resolvedVinylPreview || vinylPreviewResult) && (
        <VinylPreviewModal
          result={(resolvedVinylPreview || vinylPreviewResult)!}
          rollWidthMm={vinylConfig.areaX}
          onClose={() => setVinylPreviewOpen(false)}
          onSendToQueue={handleSendVinyl}
        />
      )}

      {networkOpen && (
        <NetworkModal
          initial={network}
          onClose={() => setNetworkOpen(false)}
          onRefresh={() => {
            api.getNetwork().then(setNetwork).catch(() => {});
          }}
          onOpenHelp={openHelp}
        />
      )}

      {generatorsOpen && (
        <GeneratorsModal
          selectedShapes={selectedShapes}
          activeLayerId={activeLayerId}
          laserOptions={laserOptions}
          onAddShapes={(created, label) => {
            commitShapes([...shapes, ...created]);
            setSelectedIds(created.map((c) => c.id));
            notify(`Oprettede: ${label}`);
          }}
          onReplaceShapes={(replaced, label) => {
            const replMap = new Map(replaced.map((r) => [r.id, r]));
            commitShapes(shapes.map((s) => replMap.get(s.id) || s));
            notify(label);
          }}
          onRunMaterialTestGcode={(gcode) =>
            withBusy(async () => {
              notify('Kører Materialetest på laseren…');
              const res = await api.runLaserGcode(gcode);
              setLaser(res.laser);
              notify(res.stopped ? 'Materialetest stoppet' : 'Materialetest færdig!');
            })
          }
          onOpenHelp={openHelp}
          onClose={() => setGeneratorsOpen(false)}
        />
      )}

      {traceTarget && (
        <ImageTraceModal
          image={traceTarget}
          layerId={activeLayerId}
          onAccept={(paths, removeOriginal) => {
            const base = removeOriginal ? shapes.filter((s) => s.id !== traceTarget.id) : shapes;
            commitShapes([...base, ...paths]);
            setSelectedIds(paths.map((p) => p.id));
            notify(`Sporede ${paths.length} vektor-konturer fra billedet`);
          }}
          onClose={() => setTraceTarget(null)}
        />
      )}

      {helpState.open && (
        <HelpModal
          initialTopicId={helpState.topicId}
          onClose={() => setHelpState({ open: false, topicId: null })}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          laser={laser}
          machines={machines}
          activeMachineId={activeMachineId}
          version={version}
          onRefresh={refreshHardware}
          onMachinesUpdated={setMachines}
          onSelectMachine={handleSelectMachine}
          onFontsUpdated={setFontFamilies}
          onUploadFont={handleUploadFont}
          onOpenHelp={openHelp}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {pricingOpen && (
        <PricingModal
          mode={mode}
          bounds={getSelectionBounds(shapes)}
          estimatedSeconds={mode === 'laser' ? gcodeResult.estimatedSeconds : generateVinylPreview(shapes, vinylConfig).estimatedSeconds}
          onClose={() => setPricingOpen(false)}
        />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {preflightOpen && (
        <PreflightModal
          mode={mode}
          shapes={shapes}
          layers={layers}
          laserOptions={laserOptions}
          vinylConfig={vinylConfig}
          laser={laser}
          vinyl={vinylStatus}
          onEnableAirAssist={() => {
            setLayers((prev) => {
              const next = { ...prev };
              const ids = Array.from(new Set(shapes.filter((s) => !s.hidden).map((s) => s.layerId)));
              for (const id of ids) {
                if (next[id] && next[id].mode === 'line' && next[id].power >= 65) {
                  next[id] = { ...next[id], airAssist: true };
                }
              }
              return next;
            });
            notify('Slog Air Assist til på aktive skærelag');
          }}
          onEnableTabs={() => {
            setLayers((prev) => {
              const next = { ...prev };
              const ids = Array.from(new Set(shapes.filter((s) => !s.hidden).map((s) => s.layerId)));
              for (const id of ids) {
                if (next[id] && next[id].mode === 'line' && next[id].power >= 65) {
                  next[id] = { ...next[id], tabsEnabled: true };
                }
              }
              return next;
            });
            notify('Slog Tabs til på aktive skærelag');
          }}
          onToggleMirror={() => setVinylConfig((prev) => ({ ...prev, mirrorX: !prev.mirrorX }))}
          onOpenPreview={handleOpenPreview}
          onClose={() => setPreflightOpen(false)}
        />
      )}

      {projectsOpen && (
        <ProjectsModal
          currentProject={{
            format: 'kerfbound-v2',
            name: projectName,
            mode,
            shapes,
            layers,
            vinyl: vinylConfig,
            laserOptions,
            notes: projectNotes || undefined,
          }}
          onRenameProject={setProjectName}
          onLoadProject={(data) => {
            setProjectName(data.name || 'Projekt');
            setMode(data.mode || 'laser');
            commitShapes(data.shapes || []);
            if (data.layers) setLayers(data.layers);
            if (data.vinyl) setVinylConfig(data.vinyl);
            if (data.laserOptions) setLaserOptions(data.laserOptions);
            setProjectNotes(data.notes || '');
            try { localStorage.setItem('kerfbound.notes', data.notes || ''); } catch { /* ignore */ }
            setSelectedIds([]);
            setZoomFitNonce((n) => n + 1);
            notify(`Åbnede fra Pi: ${data.name}`);
          }}
          onNotify={notify}
          onClose={() => setProjectsOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          items={[
            { id: 'proj-pi', group: 'Projekt', label: 'Åbn / Gem i Pi-bibliotek', hint: 'Synk PC/iPad', run: () => setProjectsOpen(true) },
            { id: 'open-preflight', group: 'Tjek', label: 'Kør Pre-flight kvalitetstjek', run: () => setPreflightOpen(true) },
            { id: 'dxf-dedup', group: 'DXF/SVG', label: 'Fjern duplikat-linjer / dobbelt-objekter', run: () => {
              const seen = new Set<string>();
              const kept: CadShape[] = [];
              for (const s of shapes) {
                const b = getSelectionBounds([s]);
                const key = `${s.kind}:${s.layerId}:${b ? `${b.minX.toFixed(1)},${b.minY.toFixed(1)},${b.width.toFixed(1)},${b.height.toFixed(1)}` : ''}:${s.kind === 'text' ? s.text : ''}:${s.kind === 'path' ? s.points.length : ''}`;
                if (seen.has(key)) continue;
                seen.add(key);
                kept.push(s);
              }
              const removed = shapes.length - kept.length;
              if (removed > 0) {
                commitShapes(kept);
                notify(`Fjernede ${removed} duplikat-linje(r)/objekt(er)!`);
              } else {
                notify('Ingen duplikat-linjer fundet — filen er ren.');
              }
            }},
            { id: 'proj-new', group: 'Projekt', label: 'Nyt projekt / Skabeloner', run: () => setTemplatesOpen(true) },
            { id: 'proj-save', group: 'Projekt', label: 'Download .kerfbound fil', run: handleSaveProject },
            { id: 'open-gen', group: 'Værktøj', label: 'Åbn Generatorer (Box, Test, QR, Stregkode...)', run: () => setGeneratorsOpen(true) },
            { id: 'open-preview', group: 'Kørsel', label: 'Forhåndsvisning / Pre-flight tjek', run: handleOpenPreview },
            { id: 'open-ai', group: 'AI', label: 'Åbn AI Værksteds-hjælper', run: () => setRightTab('ai') },
            { id: 'open-price', group: 'Værksted', label: 'Pris- & Tilbudsberegner', run: () => setPricingOpen(true) },
            { id: 'open-settings', group: 'System', label: 'Indstillinger (Maskiner, AI, GRBL, Kamera)', run: () => setSettingsOpen(true) },
            { id: 'open-net', group: 'System', label: 'Netværk (Fast IP / DHCP)', run: () => setNetworkOpen(true) },
            { id: 'open-help', group: 'Hjælp', label: 'Åbn guide', hint: 'F1', run: () => openHelp() },
            ...machines.map((m): CommandItem => ({
              id: `m-${m.id}`,
              group: m.kind === 'laser' ? 'Laser' : 'Vinyl',
              label: `Skift til ${m.name}`,
              hint: `${m.widthMm}×${m.heightMm} mm`,
              run: () => handleSelectMachine(m),
            })),
          ]}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {templatesOpen && (
        <TemplatesModal
          mode={mode}
          onSelect={(name, nextShapes) => {
            setProjectName(name);
            commitShapes(nextShapes);
            setSelectedIds([]);
            setZoomFitNonce((n) => n + 1);
            notify(nextShapes.length ? `Åbnede skabelon: ${name}` : 'Startede nyt tomt projekt');
          }}
          onClose={() => setTemplatesOpen(false)}
        />
      )}

      {contextMenu && (
        <CanvasContextMenu
          menu={contextMenu}
          mode={mode}
          selectedShapes={selectedShapes}
          layers={layers}
          onClose={() => setContextMenu(null)}
          onQuickMode={handleQuickMode}
          onCreateCutOutline={handleCreateCutOutline}
          onMultiOutline={() => {
            const created = createMultiOutline(selectedShapes, [2, 5], mode === 'laser' ? 0 : activeLayerId);
            commitShapes([...shapes, ...created]);
            setSelectedIds(created.map((c) => c.id));
            notify('Oprettede Multi-Outline (+2 mm & +5 mm)');
          }}
          onBlockShadow={() => {
            const created = createBlockShadow(selectedShapes, 3, 3, activeLayerId);
            commitShapes([...created, ...shapes]);
            setSelectedIds(created.map((c) => c.id));
            notify('Oprettede Block Shadow bag valgte objekter');
          }}
          onCustomOffset={handleOffset}
          onConvertToPath={handleConvertToPath}
          onTraceImage={(img) => setTraceTarget(img)}
          onToggleImageInvert={(img) =>
            commitShapes(
              shapes.map((s) =>
                s.id === img.id && s.kind === 'image' ? { ...s, invert: !s.invert } : s
              )
            )
          }
          onDuplicate={handleDuplicate}
          onDuplicateMirror={() => {
            const b = getSelectionBounds(selectedShapes);
            if (!b) return;
            const copies = selectedShapes.map((s) => {
              const moved = moveShape({ ...s, id: uid(), groupId: undefined }, b.width + 6, 0);
              return mirrorShape(moved, 'h', { x: b.minX + b.width + 6 + b.width / 2, y: b.minY + b.height / 2 });
            });
            commitShapes([...shapes, ...copies]);
            setSelectedIds(copies.map((c) => c.id));
            notify('Oprettede spejlvendt makker ved siden af');
          }}
          onAddHangingHole={() => {
            const b = getSelectionBounds(selectedShapes);
            if (!b) return;
            const hole: CadShape = {
              id: uid(),
              kind: 'ellipse',
              name: 'Ophængningshul Ø4',
              layerId: activeLayerId,
              cx: b.minX + b.width / 2,
              cy: b.minY + 5,
              rx: 2,
              ry: 2,
              rotation: 0,
            };
            commitShapes([...shapes, hole]);
            setSelectedIds([hole.id]);
            notify('Tilføjede centreret Ø4 mm ophængningshul i toppen');
          }}
          onAddCutBox={() => {
            const b = getSelectionBounds(selectedShapes);
            if (!b) return;
            const pad = 5;
            const box: CadShape = {
              id: uid(),
              kind: 'rect',
              name: 'Skæreboks (+5 mm)',
              layerId: mode === 'laser' ? 0 : activeLayerId,
              x: b.minX - pad,
              y: b.minY - pad,
              width: b.width + pad * 2,
              height: b.height + pad * 2,
              cornerRadius: 4,
              rotation: 0,
            };
            commitShapes([...shapes, box]);
            setSelectedIds([box.id]);
            notify('Tilføjede afrundet skæreboks (+5 mm margen)');
          }}
          onRemoveDuplicates={() => {
            const seen = new Set<string>();
            const kept: CadShape[] = [];
            for (const s of shapes) {
              const b = getSelectionBounds([s]);
              const key = `${s.kind}:${s.layerId}:${b ? `${b.minX.toFixed(1)},${b.minY.toFixed(1)},${b.width.toFixed(1)},${b.height.toFixed(1)}` : ''}:${s.kind === 'text' ? s.text : ''}:${s.kind === 'path' ? s.points.length : ''}`;
              if (seen.has(key)) continue;
              seen.add(key);
              kept.push(s);
            }
            const removed = shapes.length - kept.length;
            if (removed > 0) {
              commitShapes(kept);
              notify(`Fjernede ${removed} duplikat-linje(r)/objekt(er)!`);
            } else {
              notify('Ingen duplikat-linjer fundet — filen er ren.');
            }
          }}
          onMirror={handleMirror}
          onRotate90={() =>
            commitShapes(
              shapes.map((s) =>
                selectedIds.includes(s.id) ? { ...s, rotation: (s.rotation + 90) % 360 } : s
              )
            )
          }
          onCenterOnBed={() => {
            handleAlign('cx');
            handleAlign('cy');
          }}
          onGroup={handleGroup}
          onUngroup={handleUngroup}
          onBoolean={handleBoolean}
          onMaskImage={handleMaskImage}
          onVectorizeText={handleVectorizeText}
          onAssignLayer={handleSelectLayerPalette}
          onDelete={() => {
            commitShapes(shapes.filter((s) => !selectedIds.includes(s.id)));
            setSelectedIds([]);
          }}
          onQuickAddAt={handleQuickAddAt}
          onSelectAll={() => setSelectedIds(shapes.map((s) => s.id))}
          onZoomFit={() => setZoomFitNonce((n) => n + 1)}
        />
      )}

      {laser?.frame_running && laser.frame_live && laser.frame_live.total > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: 42,
            right: 374,
            background: '#151b26',
            border: '1px solid var(--accent)',
            borderRadius: 8,
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            zIndex: 150,
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600 }}>Laser kører:</span>
          <div style={{ width: 140, height: 8, background: '#0b0e14', borderRadius: 99, overflow: 'hidden' }}>
            <div
              style={{
                width: `${Math.min(100, Math.round((laser.frame_live.completed / laser.frame_live.total) * 100))}%`,
                height: '100%',
                background: 'var(--accent)',
              }}
            />
          </div>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
            {Math.round((laser.frame_live.completed / laser.frame_live.total) * 100)}%
          </span>
        </div>
      )}

      {draggingFile && (
        <div
          style={{
            position: 'fixed',
            inset: 12,
            border: '2px dashed var(--accent)',
            borderRadius: 12,
            background: 'rgba(13, 16, 22, 0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 18,
            fontWeight: 700,
            color: 'var(--accent)',
            zIndex: 400,
            pointerEvents: 'none',
          }}
        >
          Slip fil her for at importere (.svg, .dxf, .lbrn2, .plt/.hpgl, .gcode/.nc, .png, .jpg, .kerfbound)
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
