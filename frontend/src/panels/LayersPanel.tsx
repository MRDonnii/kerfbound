import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Circle,
  Eye,
  EyeOff,
  Hexagon,
  Image as ImageIcon,
  Lock,
  Minus,
  Plus,
  Power,
  Spline,
  Square,
  Trash2,
  Type,
  Unlock,
  Upload,
} from 'lucide-react';
import { api } from '../api';
import { getShapeBounds, uid } from '../geometry';
import { layerColor } from '../layerColor';
import { assignLayer, selectedShapes, updateSelected } from '../state/actions';
import { edit, editShapes, select, setActiveLayer, setNotes, undo, updateLayer, useWork, work } from '../state/doc';
import { chooseFiles } from '../state/files';
import { machine, useMachine } from '../state/machine';
import { notify, notifyError, openModal, promptDialog, useUi } from '../state/ui';
import { resolveVectorizedShapes } from '../textVector';
import { CadShape, DitherMode, ImageShape, LayerConfig, LayerMode, MaterialPreset, SubLayerOp, TextShape } from '../types';
import {
  Button,
  cx,
  Empty,
  Field,
  formatNumber,
  IconButton,
  MenuButton,
  NumberField,
  Section,
  Segmented,
  Select,
  Switch,
  TextInput,
} from '../ui';
import './panels.css';

const MODE_OPTIONS: { value: LayerMode; label: string }[] = [
  { value: 'line', label: 'Skær streger' },
  { value: 'fill', label: 'Udfyld flade' },
  { value: 'offset-fill', label: 'Kontur-udfyld' },
  { value: 'image', label: 'Billede' },
];

const MODE_SHORT: Record<LayerMode, string> = {
  line: 'Skær',
  fill: 'Udfyld',
  'offset-fill': 'Kontur',
  image: 'Billede',
};

const DITHER_OPTIONS: { value: DitherMode; label: string }[] = [
  { value: 'jarvis', label: 'Jarvis (foto)' },
  { value: 'stucki', label: 'Stucki (skarp foto)' },
  { value: 'atkinson', label: 'Atkinson (høj kontrast)' },
  { value: 'floyd', label: 'Floyd-Steinberg' },
  { value: 'halftone', label: 'Halftone (rasterprikker)' },
  { value: 'threshold', label: 'Sort/hvid-grænse' },
  { value: 'grayscale', label: 'Gråtoner (M4)' },
];

const FAVORITE_MATCHERS = [
  { label: 'Birkefiner 3 mm', test: (m: MaterialPreset) => /birk/i.test(m.material) && /3/.test(m.thickness) && m.mode === 'line' },
  { label: 'Akryl 3 mm', test: (m: MaterialPreset) => /akryl/i.test(m.material) && /3/.test(m.thickness) },
  { label: 'Læder', test: (m: MaterialPreset) => /læder/i.test(m.material) },
  { label: 'Skifer', test: (m: MaterialPreset) => /skifer/i.test(m.material) },
];

function shapeIcon(kind: CadShape['kind']) {
  switch (kind) {
    case 'rect': return <Square size={13} />;
    case 'ellipse': return <Circle size={13} />;
    case 'polygon': return <Hexagon size={13} />;
    case 'line': return <Minus size={13} />;
    case 'path': return <Spline size={13} />;
    case 'text': return <Type size={13} />;
    case 'image': return <ImageIcon size={13} />;
  }
}

/** Sorterer figurer på skærelag så huller og indvendige former skæres før yderkonturen. */
function sortCutShapesInsideOut(shapes: CadShape[], layers: Record<number, LayerConfig>): { shapes: CadShape[]; changed: boolean } {
  const isCut = (s: CadShape) => layers[s.layerId]?.mode === 'line' && !layers[s.layerId]?.isTool;
  const cutIndices: number[] = [];
  shapes.forEach((s, i) => {
    if (isCut(s)) cutIndices.push(i);
  });
  if (cutIndices.length < 2) return { shapes, changed: false };

  const meta = cutIndices.map((idx) => {
    const s = shapes[idx];
    const b = getShapeBounds(s);
    const area = Math.max(0, b.width * b.height);
    return { s, idx, b, area };
  });

  const sorted = [...meta].sort((a, b) => {
    if (a.s.layerId !== b.s.layerId) return a.s.layerId - b.s.layerId;
    const aInsideB = a.b.minX >= b.b.minX && a.b.maxX <= b.b.maxX && a.b.minY >= b.b.minY && a.b.maxY <= b.b.maxY;
    const bInsideA = b.b.minX >= a.b.minX && b.b.maxX <= a.b.maxX && b.b.minY >= a.b.minY && b.b.maxY <= a.b.maxY;
    if (aInsideB && !bInsideA) return -1;
    if (bInsideA && !aInsideB) return 1;
    return a.area - b.area;
  });

  const changed = sorted.some((entry, i) => entry.s.id !== meta[i].s.id);
  if (!changed) return { shapes, changed: false };

  const next = [...shapes];
  cutIndices.forEach((targetIdx, i) => {
    next[targetIdx] = sorted[i].s;
  });
  return { shapes: next, changed: true };
}

export const LayersPanel = () => {
  const { shapes, layers, pinnedLayers, activeLayer, selected, notes } = useWork((w) => ({
    shapes: w.shapes,
    layers: w.layers,
    pinnedLayers: w.pinnedLayers,
    activeLayer: w.activeLayer,
    selected: w.selected,
    notes: w.notes,
  }));
  const materials = useMachine((s) => s.materials);
  const fonts = useMachine((s) => s.fonts);
  const theme = useUi((s) => s.shownTheme);
  const [uploadingFont, setUploadingFont] = useState(false);
  const [vectorizing, setVectorizing] = useState(false);

  const usedIds = useMemo(() => new Set(shapes.map((s) => s.layerId)), [shapes]);
  const visibleLayers = useMemo(() => {
    const ids = new Set<number>([...pinnedLayers, ...usedIds]);
    return Array.from(ids)
      .map((id) => layers[id])
      .filter((l): l is LayerConfig => Boolean(l))
      .sort((a, b) => {
        const oa = a.order ?? a.id;
        const ob = b.order ?? b.id;
        return oa === ob ? a.id - b.id : oa - ob;
      });
  }, [layers, pinnedLayers, usedIds]);

  const favorites = useMemo(() => {
    const picked: { label: string; preset: MaterialPreset }[] = [];
    const usedPresetIds = new Set<string>();
    for (const f of FAVORITE_MATCHERS) {
      const hit = materials.find((m) => f.test(m) && !usedPresetIds.has(m.id));
      if (hit) {
        usedPresetIds.add(hit.id);
        picked.push({ label: f.label, preset: hit });
      }
    }
    for (const m of materials) {
      if (picked.length >= 4) break;
      if (!usedPresetIds.has(m.id)) {
        usedPresetIds.add(m.id);
        picked.push({ label: `${m.material} ${m.thickness}`.trim(), preset: m });
      }
    }
    return picked;
  }, [materials]);

  const current = layers[activeLayer];
  const pickedShapes = useMemo(() => selectedShapes(), [shapes, selected]);
  const singleShape = pickedShapes.length === 1 ? pickedShapes[0] : null;

  const applyMaterial = (preset: MaterialPreset) => {
    if (!current) return;
    updateLayer(current.id, {
      name: `${preset.material} ${preset.thickness}`.trim(),
      mode: preset.mode,
      speed: preset.speed,
      power: preset.power,
      passes: preset.passes,
      lineInterval: preset.lineInterval,
      airAssist: preset.airAssist,
    });
    notify(`»${preset.material}« lagt på ${current.code}.`);
  };

  const addLayer = (kind: 'cut' | 'engrave' | 'fine') => {
    const shown = new Set([...pinnedLayers, ...usedIds]);
    const freeId = Array.from({ length: 30 }, (_, i) => i).find((id) => !shown.has(id));
    if (freeId === undefined) {
      notify('Alle 30 lag er allerede i brug.', 'warn');
      return;
    }
    const maxOrder = visibleLayers.reduce((m, l) => Math.max(m, l.order ?? l.id), 0);
    const patch: Partial<LayerConfig> =
      kind === 'cut'
        ? { name: 'Skæring', mode: 'line', speed: 350, power: 85, passes: 1, airAssist: true, order: maxOrder + 1 }
        : kind === 'fine'
        ? { name: 'Fin gravering', mode: 'fill', speed: 3500, power: 25, passes: 1, lineInterval: 0.08, airAssist: false, order: maxOrder + 1 }
        : { name: 'Gravering', mode: 'fill', speed: 3000, power: 35, passes: 1, lineInterval: 0.14, airAssist: false, order: maxOrder + 1 };
    edit({
      layers: { ...layers, [freeId]: { ...layers[freeId], ...patch, output: true, show: true } },
      pinnedLayers: Array.from(new Set([...pinnedLayers, freeId])),
    });
    setActiveLayer(freeId);
  };

  const moveLayer = (id: number, dir: -1 | 1) => {
    const idx = visibleLayers.findIndex((l) => l.id === id);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= visibleLayers.length) return;
    const reordered = [...visibleLayers];
    const [item] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, item);
    const nextLayers = { ...layers };
    reordered.forEach((l, i) => {
      nextLayers[l.id] = { ...nextLayers[l.id], order: i };
    });
    edit({ layers: nextLayers });
  };

  const removeLayer = (id: number) => {
    if (usedIds.has(id)) {
      notify('Laget har figurer på bordet. Flyt eller slet dem først.', 'warn');
      return;
    }
    const nextPinned = pinnedLayers.filter((p) => p !== id);
    edit({ pinnedLayers: nextPinned });
    if (activeLayer === id) {
      const next = visibleLayers.find((l) => l.id !== id);
      if (next) setActiveLayer(next.id);
    }
  };

  const handleSortInsideOut = () => {
    const result = sortCutShapesInsideOut(shapes, layers);
    if (!result.changed) {
      notify('Skærefigurerne ligger allerede inde → ude.', 'info');
      return;
    }
    editShapes(result.shapes);
    notify('Skærefigurerne er sorteret inde → ude, så huller skæres først.');
  };

  const addSubLayer = () => {
    if (!current) return;
    const sub: SubLayerOp = {
      id: uid(),
      mode: current.mode === 'fill' ? 'line' : 'fill',
      speed: current.mode === 'fill' ? 1200 : 3500,
      power: current.mode === 'fill' ? 60 : 30,
      passes: 1,
      lineInterval: 0.12,
      fillAngle: 0,
      overscan: 3,
      kerf: 0,
      airAssist: current.mode === 'fill',
    };
    updateLayer(current.id, { subLayers: [...(current.subLayers ?? []), sub] });
  };

  const updateSubLayer = (subId: string, patch: Partial<SubLayerOp>) => {
    if (!current) return;
    updateLayer(current.id, {
      subLayers: (current.subLayers ?? []).map((s) => (s.id === subId ? { ...s, ...patch } : s)),
    });
  };

  const removeSubLayer = (subId: string) => {
    if (!current) return;
    updateLayer(current.id, {
      subLayers: (current.subLayers ?? []).filter((s) => s.id !== subId),
    });
  };

  const handleUploadFont = () => {
    chooseFiles(
      '.ttf,.otf,.ttc',
      async (files) => {
        const file = files[0];
        if (!file) return;
        setUploadingFont(true);
        try {
          const nextFonts = await api.uploadFont(file);
          if (Array.isArray(nextFonts)) machine.set({ fonts: nextFonts });
          notify(`Skrifttypen »${file.name}« er lagt ind.`);
        } catch (err) {
          notifyError(err);
        } finally {
          setUploadingFont(false);
        }
      },
      false
    );
  };

  const handleVectorizeText = async (txt: TextShape) => {
    setVectorizing(true);
    try {
      const converted = await resolveVectorizedShapes([txt]);
      const rest = work().shapes.filter((s) => s.id !== txt.id);
      editShapes([...rest, ...converted], { select: converted.map((s) => s.id) });
      notify('Teksten er lavet om til streger.');
    } catch (err) {
      notifyError(err);
    } finally {
      setVectorizing(false);
    }
  };

  const renameShape = async (shape: CadShape) => {
    const next = await promptDialog({
      title: 'Omdøb figur',
      confirm: 'Omdøb',
      input: { label: 'Navn', value: shape.name },
    });
    if (next?.trim()) {
      editShapes(work().shapes.map((s) => (s.id === shape.id ? { ...s, name: next.trim() } : s)));
    }
  };

  const deleteSingleShape = (shapeId: string) => {
    const next = work().shapes.filter((s) => s.id !== shapeId);
    editShapes(next, { select: work().selected.filter((id) => id !== shapeId) });
    notify('Figuren er slettet.', 'info', { label: 'Fortryd', run: undo });
  };

  const isFillMode = current?.mode === 'fill' || current?.mode === 'offset-fill' || current?.mode === 'image';

  return (
    <div className="panel-stack">
      <Section
        title="Hurtigvalg"
        actions={
          <Button size="sm" icon={<ArrowUpDown size={14} />} onClick={handleSortInsideOut} title="Sortér huller før yderkontur på skærelag">
            Inde → Ude
          </Button>
        }
      >
        <div className="panel-actions-scroll">
          {favorites.map((fav) => (
            <button
              key={fav.preset.id}
              type="button"
              className="chip-btn"
              disabled={!current}
              onClick={() => applyMaterial(fav.preset)}
              title={`Brug ${fav.preset.material} (${fav.preset.thickness}) på det valgte lag`}
            >
              {fav.label}
            </button>
          ))}
        </div>
      </Section>

      <Section
        title="Lag"
        actions={
          <MenuButton
            label="Tilføj lag"
            icon={<Plus size={14} />}
            variant="default"
            align="right"
            entries={[
              { label: 'Skæring (streger)', onSelect: () => addLayer('cut') },
              { label: 'Gravering (udfyld)', onSelect: () => addLayer('engrave') },
              { label: 'Fin gravering (tæt)', onSelect: () => addLayer('fine') },
            ]}
          />
        }
      >
        {visibleLayers.length === 0 ? (
          <Empty title="Ingen lag endnu" action={<Button onClick={() => addLayer('cut')}>Tilføj et lag</Button>}>
            Tilføj et lag til skæring eller gravering.
          </Empty>
        ) : (
          <ul className="list">
            {visibleLayers.map((l, idx) => {
              const hasObjects = usedIds.has(l.id);
              const extra = l.subLayers?.length ?? 0;
              const isSelected = l.id === activeLayer;
              return (
                <li
                  key={l.id}
                  className={cx('layer-item', isSelected && 'is-selected', !l.show && 'is-dim')}
                >
                  <span className="swatch" style={{ background: layerColor(l, theme) }} />
                  <button
                    type="button"
                    className="list-main"
                    onClick={() => setActiveLayer(l.id)}
                  >
                    <span className="layer-item-name">
                      {l.name}
                      {extra > 0 ? ` (+${extra})` : ''}
                    </span>
                    <span className="layer-item-meta">
                      {MODE_SHORT[l.mode]} · {formatNumber(l.speed, 0)} mm/min · {formatNumber(l.power, 0)} %
                      {l.passes > 1 ? ` · ${l.passes}×` : ''}
                    </span>
                  </button>
                  <div className="layer-item-controls">
                    <IconButton
                      size="sm"
                      label="Flyt op"
                      disabled={idx === 0}
                      onClick={() => moveLayer(l.id, -1)}
                    >
                      <ArrowUp size={13} />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label="Flyt ned"
                      disabled={idx === visibleLayers.length - 1}
                      onClick={() => moveLayer(l.id, 1)}
                    >
                      <ArrowDown size={13} />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label={l.output ? 'Slå skæring fra' : 'Slå skæring til'}
                      pressed={l.output}
                      onClick={() => updateLayer(l.id, { output: !l.output })}
                    >
                      <Power size={13} />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label={l.show ? 'Skjul lag' : 'Vis lag'}
                      onClick={() => updateLayer(l.id, { show: !l.show })}
                    >
                      {l.show ? <Eye size={13} /> : <EyeOff size={13} />}
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {current && (
        <Section
          title={
            <span className="row">
              <span className="swatch" style={{ background: layerColor(current, theme) }} />
              <span>{current.code} · {current.name}</span>
            </span>
          }
          actions={
            !usedIds.has(current.id) && visibleLayers.length > 1 ? (
              <IconButton
                size="sm"
                variant="danger"
                label="Fjern tomt lag"
                onClick={() => removeLayer(current.id)}
              >
                <Trash2 size={13} />
              </IconButton>
            ) : undefined
          }
        >
          {selected.length > 0 && (
            <Button
              block
              onClick={() => {
                assignLayer(current.id);
                notify(`Flyttede det markerede til ${current.code}.`);
              }}
            >
              Flyt {selected.length} markerede til {current.code}
            </Button>
          )}

          <div className="grid-2">
            <Field label="Lagnavn">
              {({ id }) => (
                <TextInput
                  id={id}
                  lazy
                  value={current.name}
                  onChange={(name) => updateLayer(current.id, { name })}
                />
              )}
            </Field>
            <Field label="Tilstand">
              {({ id }) => (
                <Select
                  id={id}
                  value={current.mode}
                  options={MODE_OPTIONS}
                  onChange={(mode) => updateLayer(current.id, { mode })}
                />
              )}
            </Field>
            <NumberField
              label="Fart"
              unit="mm/min"
              min={10}
              max={20000}
              step={50}
              digits={0}
              value={current.speed}
              onChange={(speed) => updateLayer(current.id, { speed })}
            />
            <NumberField
              label="Styrke"
              unit="%"
              min={0}
              max={100}
              step={1}
              digits={0}
              value={current.power}
              onChange={(power) => updateLayer(current.id, { power })}
            />
            <NumberField
              label="Gennemløb"
              min={1}
              max={50}
              step={1}
              digits={0}
              value={current.passes}
              onChange={(passes) => updateLayer(current.id, { passes })}
            />
            <Field label="Skær laget">
              {() => (
                <Switch
                  checked={current.output}
                  onChange={(output) => updateLayer(current.id, { output })}
                  label={current.output ? 'Aktiv' : 'Fra'}
                />
              )}
            </Field>
          </div>

          <Switch
            checked={current.airAssist}
            onChange={(airAssist) => updateLayer(current.id, { airAssist })}
            label="Luft (M8)"
          />
        </Section>
      )}

      {current && (
        <Section title="Flere lagindstillinger" foldKey="layers.more" defaultOpen={false}>
            <div className="grid-2">
              <NumberField
                label="Min. styrke"
                unit="%"
                min={0}
                max={100}
                step={1}
                digits={0}
                value={current.minPower}
                onChange={(minPower) => updateLayer(current.id, { minPower })}
              />
              <NumberField
                label="Snitbredde (kerf)"
                unit="mm"
                min={-2}
                max={2}
                step={0.02}
                digits={2}
                value={current.kerf}
                onChange={(kerf) => updateLayer(current.id, { kerf })}
              />
              <NumberField
                label="Indløb (lead-in)"
                unit="mm"
                min={0}
                max={20}
                step={0.5}
                digits={1}
                value={current.leadIn ?? 0}
                onChange={(leadIn) => updateLayer(current.id, { leadIn })}
              />
              <NumberField
                label="Z-trin pr. gennemløb"
                unit="mm"
                min={-20}
                max={20}
                step={0.5}
                digits={2}
                value={current.zStep}
                onChange={(zStep) => updateLayer(current.id, { zStep })}
              />
            </div>

            {isFillMode && (
              <div className="grid-2">
                <NumberField
                  label="Linjeafstand"
                  unit="mm"
                  min={0.04}
                  max={5}
                  step={0.02}
                  digits={2}
                  value={current.lineInterval}
                  onChange={(lineInterval) => updateLayer(current.id, { lineInterval })}
                />
                <NumberField
                  label="Vinkel"
                  unit="°"
                  min={0}
                  max={180}
                  step={15}
                  digits={0}
                  value={current.fillAngle}
                  onChange={(fillAngle) => updateLayer(current.id, { fillAngle })}
                />
                <NumberField
                  label="Overscan"
                  unit="%"
                  min={0}
                  max={20}
                  step={0.5}
                  digits={1}
                  value={current.overscan}
                  onChange={(overscan) => updateLayer(current.id, { overscan })}
                />
              </div>
            )}

            <Switch
              checked={current.tabsEnabled}
              onChange={(tabsEnabled) => updateLayer(current.id, { tabsEnabled })}
              label="Holdebroer (tabs)"
              hint="Små uafbrudte stykker, så emnet ikke falder ud."
            />

            {current.tabsEnabled && (
              <div className="grid-2">
                <NumberField
                  label="Afstand"
                  unit="mm"
                  min={5}
                  max={500}
                  step={5}
                  digits={0}
                  value={current.tabSpacing}
                  onChange={(tabSpacing) => updateLayer(current.id, { tabSpacing })}
                />
                <NumberField
                  label="Brobredde"
                  unit="mm"
                  min={0.2}
                  max={10}
                  step={0.1}
                  digits={1}
                  value={current.tabSize}
                  onChange={(tabSize) => updateLayer(current.id, { tabSize })}
                />
                <NumberField
                  label="Mindste antal"
                  min={1}
                  max={20}
                  step={1}
                  digits={0}
                  value={current.tabCount ?? 2}
                  onChange={(tabCount) => updateLayer(current.id, { tabCount })}
                />
              </div>
            )}

            <div className="stack">
              <div className="row spread">
                <strong className="muted">Ekstra trin</strong>
                <Button size="sm" icon={<Plus size={13} />} onClick={addSubLayer}>
                  Tilføj trin
                </Button>
              </div>
              {(current.subLayers ?? []).map((sub, idx) => (
                <div key={sub.id} className="sublayer-row">
                  <div className="row spread">
                    <strong>Trin {idx + 2}</strong>
                    <IconButton size="sm" variant="danger" label="Fjern trin" onClick={() => removeSubLayer(sub.id)}>
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                  <div className="grid-2">
                    <Field label="Tilstand">
                      {({ id }) => (
                        <Select
                          id={id}
                          value={sub.mode}
                          options={MODE_OPTIONS.filter((o) => o.value !== 'image')}
                          onChange={(mode) => updateSubLayer(sub.id, { mode })}
                        />
                      )}
                    </Field>
                    <NumberField
                      label="Gennemløb"
                      min={1}
                      max={50}
                      digits={0}
                      value={sub.passes}
                      onChange={(passes) => updateSubLayer(sub.id, { passes })}
                    />
                    <NumberField
                      label="Fart"
                      unit="mm/min"
                      min={10}
                      max={20000}
                      step={50}
                      digits={0}
                      value={sub.speed}
                      onChange={(speed) => updateSubLayer(sub.id, { speed })}
                    />
                    <NumberField
                      label="Styrke"
                      unit="%"
                      min={0}
                      max={100}
                      digits={0}
                      value={sub.power}
                      onChange={(power) => updateSubLayer(sub.id, { power })}
                    />
                  </div>
                  <Switch
                    checked={sub.airAssist}
                    onChange={(airAssist) => updateSubLayer(sub.id, { airAssist })}
                    label="Luft (M8)"
                  />
                </div>
              ))}
            </div>
        </Section>
      )}

      {pickedShapes.length > 0 && (
        <Section title={singleShape ? `Valgt figur · ${singleShape.name}` : `Valgte figurer (${pickedShapes.length})`} foldKey="layers.selected" defaultOpen={true}>
          {!singleShape ? (
            <p className="muted">
              {pickedShapes.length} figurer er markeret. Vælg én figur for at rette tekst, hjørner eller billede.
            </p>
          ) : singleShape.kind === 'text' ? (
            <div className="stack">
              <Field label="Tekst">
                {({ id }) => (
                  <textarea
                    id={id}
                    rows={3}
                    value={singleShape.text}
                    onChange={(e) => {
                      const text = e.target.value;
                      updateSelected(
                        (s) => (s.id === singleShape.id ? { ...s, text, name: `Tekst "${text.split('\n')[0]}"` } : s),
                        `text-${singleShape.id}`
                      );
                    }}
                  />
                )}
              </Field>
              <Field label="Skrifttype">
                {({ id }) => (
                  <div className="row">
                    <Select
                      id={id}
                      className="grow"
                      value={singleShape.fontFamily}
                      options={[
                        { value: 'sans-serif', label: 'Sans-serif' },
                        { value: 'serif', label: 'Serif' },
                        { value: 'monospace', label: 'Monospace' },
                        ...fonts.map((f) => ({ value: f, label: f })),
                      ]}
                      onChange={(fontFamily) => updateSelected((s) => (s.id === singleShape.id ? { ...s, fontFamily } : s))}
                    />
                    <IconButton label="Upload skrift" busy={uploadingFont} onClick={handleUploadFont}>
                      <Upload size={15} />
                    </IconButton>
                  </div>
                )}
              </Field>
              <div className="grid-2">
                <NumberField
                  label="Skriftstørrelse"
                  unit="mm"
                  min={2}
                  max={400}
                  step={1}
                  digits={1}
                  value={singleShape.fontSize}
                  onChange={(fontSize) => updateSelected((s) => (s.id === singleShape.id ? { ...s, fontSize } : s))}
                />
                <NumberField
                  label="Bogstavafstand"
                  unit="mm"
                  min={-5}
                  max={50}
                  step={0.2}
                  digits={1}
                  value={singleShape.letterSpacing}
                  onChange={(letterSpacing) => updateSelected((s) => (s.id === singleShape.id ? { ...s, letterSpacing } : s))}
                />
                <NumberField
                  label="Linjehøjde"
                  min={0.7}
                  max={3}
                  step={0.05}
                  digits={2}
                  value={singleShape.lineHeight ?? 1.2}
                  onChange={(lineHeight) => updateSelected((s) => (s.id === singleShape.id ? { ...s, lineHeight } : s))}
                />
              </div>
              <Segmented
                label="Justering"
                value={singleShape.align ?? 'left'}
                onChange={(align) => updateSelected((s) => (s.id === singleShape.id ? { ...s, align } : s))}
                options={[
                  { value: 'left', label: 'Venstre' },
                  { value: 'center', label: 'Midt' },
                  { value: 'right', label: 'Højre' },
                ]}
              />
              <div className="row-wrap">
                <button
                  type="button"
                  className="chip-btn"
                  aria-pressed={Boolean(singleShape.bold)}
                  onClick={() => updateSelected((s) => (s.id === singleShape.id && s.kind === 'text' ? { ...s, bold: !s.bold } : s))}
                >
                  Fed
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  aria-pressed={Boolean(singleShape.italic)}
                  onClick={() => updateSelected((s) => (s.id === singleShape.id && s.kind === 'text' ? { ...s, italic: !s.italic } : s))}
                >
                  Kursiv
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  aria-pressed={Boolean(singleShape.mirrored)}
                  onClick={() => updateSelected((s) => (s.id === singleShape.id && s.kind === 'text' ? { ...s, mirrored: !s.mirrored } : s))}
                >
                  Spejlvendt
                </button>
              </div>
              <Button icon={<Spline size={15} />} busy={vectorizing} onClick={() => handleVectorizeText(singleShape)}>
                Lav om til streger
              </Button>
            </div>
          ) : singleShape.kind === 'rect' ? (
            <div className="grid-2">
              <NumberField
                label="Hjørnerunding"
                unit="mm"
                min={0}
                max={200}
                step={0.5}
                digits={1}
                value={singleShape.cornerRadius}
                onChange={(cornerRadius) => updateSelected((s) => (s.id === singleShape.id ? { ...s, cornerRadius } : s))}
              />
              <Field label="Navn">
                {({ id }) => (
                  <TextInput
                    id={id}
                    lazy
                    value={singleShape.name}
                    onChange={(name) => updateSelected((s) => (s.id === singleShape.id ? { ...s, name } : s))}
                  />
                )}
              </Field>
            </div>
          ) : singleShape.kind === 'polygon' ? (
            <div className="grid-2">
              <NumberField
                label="Antal kanter"
                min={3}
                max={24}
                step={1}
                digits={0}
                value={singleShape.sides}
                onChange={(sides) => updateSelected((s) => (s.id === singleShape.id ? { ...s, sides } : s))}
              />
              <NumberField
                label="Radius"
                unit="mm"
                min={1}
                max={1000}
                step={0.5}
                digits={1}
                value={singleShape.radius}
                onChange={(radius) => updateSelected((s) => (s.id === singleShape.id ? { ...s, radius } : s))}
              />
            </div>
          ) : singleShape.kind === 'image' ? (
            <ImageControls shape={singleShape} />
          ) : (
            <Field label="Navn">
              {({ id }) => (
                <TextInput
                  id={id}
                  lazy
                  value={singleShape.name}
                  onChange={(name) => updateSelected((s) => (s.id === singleShape.id ? { ...s, name } : s))}
                />
              )}
            </Field>
          )}
        </Section>
      )}

      <Section title={`Figurer på bordet (${shapes.length})`} foldKey="layers.shapes" defaultOpen={false}>
        {shapes.length === 0 ? (
          <p className="muted">Bordet er tomt. Tegn en figur eller importér en fil.</p>
        ) : (
          <ul className="list">
            {[...shapes].reverse().map((s) => {
              const isSel = selected.includes(s.id);
              const b = getShapeBounds(s);
              return (
                <li key={s.id} className={cx('shape-row', isSel && 'is-selected', s.hidden && 'is-hidden')}>
                  <span className="shape-row-icon" style={{ color: layerColor(layers[s.layerId], theme) }}>
                    {shapeIcon(s.kind)}
                  </span>
                  <button
                    type="button"
                    className="list-main"
                    onClick={(e) => {
                      if (e.shiftKey) {
                        select(isSel ? selected.filter((id) => id !== s.id) : [...selected, s.id]);
                      } else {
                        select([s.id]);
                      }
                    }}
                    onDoubleClick={() => renameShape(s)}
                    title="Klik for at vælge · Dobbeltklik for at omdøbe"
                  >
                    <span className="ellipsis">{s.name}</span>
                    <small className="num-text">{formatNumber(b.width, 0)} × {formatNumber(b.height, 0)} mm</small>
                  </button>
                  <div className="shape-row-actions">
                    <IconButton
                      size="sm"
                      label={s.locked ? 'Lås op' : 'Lås'}
                      pressed={Boolean(s.locked)}
                      onClick={() => editShapes(work().shapes.map((item) => (item.id === s.id ? { ...item, locked: !item.locked } : item)))}
                    >
                      {s.locked ? <Lock size={13} /> : <Unlock size={13} />}
                    </IconButton>
                    <IconButton
                      size="sm"
                      label={s.hidden ? 'Vis figur' : 'Skjul figur'}
                      onClick={() => editShapes(work().shapes.map((item) => (item.id === s.id ? { ...item, hidden: !item.hidden } : item)))}
                    >
                      {s.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
                    </IconButton>
                    <IconButton size="sm" variant="danger" label="Slet figur" onClick={() => deleteSingleShape(s.id)}>
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Projektnoter" foldKey="layers.notes" defaultOpen={false}>
        <Field label="Noter til projektet" hint="Gemmes sammen med projektfilen.">
          {({ id, describedBy }) => (
            <textarea
              id={id}
              aria-describedby={describedBy}
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Fx malertape på overfladen, fokus -1 mm …"
            />
          )}
        </Field>
      </Section>
    </div>
  );
};

const ImageControls = ({ shape }: { shape: ImageShape }) => {
  const patch = (next: Partial<ImageShape>, key?: string) =>
    updateSelected((s) => (s.id === shape.id && s.kind === 'image' ? { ...s, ...next } : s), key);

  return (
    <div className="stack">
      <div className="grid-2">
        <Field label="Raster-metode">
          {({ id }) => (
            <Select
              id={id}
              value={shape.dither}
              options={DITHER_OPTIONS}
              onChange={(dither) => patch({ dither })}
            />
          )}
        </Field>
        <NumberField
          label="Opløsning"
          unit="DPI"
          min={72}
          max={318}
          step={10}
          digits={0}
          value={shape.dpi}
          onChange={(dpi) => patch({ dpi })}
        />
      </div>

      <Button
        onClick={() => {
          patch({ dither: 'jarvis', contrast: 25, brightness: 5, gamma: 1.15 });
          notify('Billedet er indstillet til skarpt portræt.');
        }}
      >
        Auto-forbedr portræt
      </Button>

      <div className="stack">
        <div className="slider-head">
          <label htmlFor={`img-contrast-${shape.id}`}>Kontrast</label>
          <strong>{formatNumber(shape.contrast, 0)}</strong>
        </div>
        <input
          id={`img-contrast-${shape.id}`}
          type="range"
          min={-100}
          max={100}
          value={shape.contrast}
          onChange={(e) => patch({ contrast: Number(e.target.value) }, `img-c-${shape.id}`)}
        />

        <div className="slider-head">
          <label htmlFor={`img-bright-${shape.id}`}>Lysstyrke</label>
          <strong>{formatNumber(shape.brightness, 0)}</strong>
        </div>
        <input
          id={`img-bright-${shape.id}`}
          type="range"
          min={-100}
          max={100}
          value={shape.brightness}
          onChange={(e) => patch({ brightness: Number(e.target.value) }, `img-b-${shape.id}`)}
        />

        <div className="slider-head">
          <label htmlFor={`img-gamma-${shape.id}`}>Gamma</label>
          <strong>{formatNumber(shape.gamma, 2)}</strong>
        </div>
        <input
          id={`img-gamma-${shape.id}`}
          type="range"
          min={0.2}
          max={3}
          step={0.05}
          value={shape.gamma}
          onChange={(e) => patch({ gamma: Number(e.target.value) }, `img-g-${shape.id}`)}
        />

        <div className="slider-head">
          <label htmlFor={`img-thresh-${shape.id}`}>Tærskel</label>
          <strong>{formatNumber(shape.threshold, 0)}</strong>
        </div>
        <input
          id={`img-thresh-${shape.id}`}
          type="range"
          min={0}
          max={255}
          value={shape.threshold}
          disabled={shape.dither !== 'threshold'}
          onChange={(e) => patch({ threshold: Number(e.target.value) }, `img-t-${shape.id}`)}
        />
      </div>

      <Switch checked={shape.invert} onChange={(invert) => patch({ invert })} label="Invertér (til skifer eller glas)" />
      <Switch checked={Boolean(shape.flipX)} onChange={(flipX) => patch({ flipX })} label="Spejl vandret" />
      <Switch checked={Boolean(shape.flipY)} onChange={(flipY) => patch({ flipY })} label="Spejl lodret" />

      <Button icon={<Spline size={15} />} onClick={() => openModal('trace')}>
        Lav billede om til streger …
      </Button>
    </div>
  );
};
