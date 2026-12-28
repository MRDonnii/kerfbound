import { useMemo, useState } from 'react';
import {
  BarcodeFormat, BoxMakerParams, centerText, createQuickShape, findFreeSpot, FocusRampParams,
  generateBarcode, generateCircularArray, generateCurvedText, generateFingerBox, generateFocusRamp,
  generateGridArray, generateMaterialTest, generateNameplates, generateQrCode, GenContext,
  MaterialTestParams, measureText, QuickShape, wifiPayload,
} from '../generators';
import { adjustSlotThickness } from '../geometry/effects';
import { getShapeBounds, moveShape, uid } from '../geometry/shapes';
import { insert, selectedShapes } from '../state/actions';
import { useMode, useWork, work } from '../state/doc';
import { bedSize } from '../state/machine';
import { notify } from '../state/ui';
import { CadShape, PathShape, Point, TextShape } from '../types';
import {
  Button, Field, formatNumber, Modal, Notice, NumberField, Section, Segmented, Select, Switch, Tabs, TextInput,
} from '../ui';
import './modals-cam.css';

type GenTab = 'mattest' | 'focus' | 'box' | 'array' | 'batch' | 'curved' | 'qr' | 'barcode' | 'slots' | 'shapes';

const GEN_TABS: readonly { id: GenTab; label: string }[] = [
  { id: 'mattest', label: 'Materialetest' },
  { id: 'focus', label: 'Fokustest' },
  { id: 'box', label: 'Kasse' },
  { id: 'array', label: 'Gitter' },
  { id: 'batch', label: 'Navneskilte' },
  { id: 'curved', label: 'Buet tekst' },
  { id: 'qr', label: 'QR-kode' },
  { id: 'barcode', label: 'Stregkode' },
  { id: 'slots', label: 'Slids-måler' },
  { id: 'shapes', label: 'Former' },
];

const QUICK_SHAPES: readonly { id: string; label: string; desc: string }[] = [
  { id: 'star', label: 'Stjerne', desc: '5-takket stjerne, 60 mm.' },
  { id: 'gear', label: 'Tandhjul', desc: '16 tænder med centerhul.' },
  { id: 'label', label: 'Afrundet skilt', desc: 'Mærkat 90 × 38 mm med ophængshul.' },
  { id: 'arrow', label: 'Pil', desc: 'Retningspil 70 × 44 mm.' },
  { id: 'heart', label: 'Hjerte', desc: 'Klassisk hjerteform.' },
  { id: 'shield', label: 'Skjold', desc: 'Emblem 50 × 62 mm.' },
  { id: 'keychain', label: 'Nøglering', desc: 'Afrundet ramme 60 × 24 mm med hul.' },
];

function isGenTab(v?: string): v is GenTab {
  return Boolean(v && GEN_TABS.some((t) => t.id === v));
}

function buildContext(mode: 'laser' | 'vinyl'): GenContext {
  const { shapes, activeLayer } = work();
  return {
    layers: mode === 'laser'
      ? { cut: 0, engrave: 1, mark: 2 }
      : { cut: activeLayer, engrave: activeLayer, mark: activeLayer },
    bed: bedSize(),
    existing: shapes,
  };
}

function buildSlotComb(
  nominal: number,
  step: number,
  count: number,
  depth: number,
  ctx: GenContext
): CadShape[] {
  const n = Math.max(3, Math.min(13, Math.round(count)));
  const half = Math.floor(n / 2);
  const widths = Array.from({ length: n }, (_, i) => Number((nominal + (i - half) * step).toFixed(2)));
  if (widths.some((w) => w <= 0.2)) {
    throw new Error('En af slidserne bliver for smal. Vælg større tykkelse eller mindre trin.');
  }
  const bridge = 8;
  const sidePad = 6;
  const bodyH = depth + 16;
  const totalW = sidePad * 2 + widths.reduce((sum, w) => sum + w, 0) + (n - 1) * bridge;

  const pts: Point[] = [
    { x: 0, y: bodyH },
    { x: totalW, y: bodyH },
    { x: totalW, y: 0 },
  ];
  let x = totalW - sidePad;
  const labels: TextShape[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const w = widths[i];
    pts.push({ x, y: 0 }, { x, y: depth }, { x: x - w, y: depth }, { x: x - w, y: 0 });
    const txt: TextShape = {
      id: uid(),
      name: `Slids ${formatNumber(w, 2)}`,
      kind: 'text',
      layerId: ctx.layers.engrave,
      rotation: 0,
      x: 0,
      y: 0,
      text: formatNumber(w, 2),
      fontSize: 3.5,
      fontFamily: 'sans-serif',
      letterSpacing: 0,
    };
    labels.push(centerText(txt, { x: x - w / 2, y: depth + 8 }, measureText));
    x -= w + bridge;
  }
  pts.push({ x: 0, y: 0 });

  const groupId = uid();
  const comb: PathShape = {
    id: uid(),
    name: `Slids-måler (${formatNumber(nominal, 1)} mm)`,
    kind: 'path',
    layerId: ctx.layers.cut,
    rotation: 0,
    groupId,
    points: pts,
    closed: true,
  };
  const all: CadShape[] = [comb, ...labels.map((l) => ({ ...l, groupId }))];
  const box = getShapeBounds(comb);
  const occupied = ctx.existing.filter((s) => !s.hidden).map(getShapeBounds);
  const spot = findFreeSpot(occupied, { width: box.width, height: box.height }, ctx.bed);
  if (!spot) {
    throw new Error('Der er ikke ledig plads til slids-måleren på bordet. Flyt eller slet noget først.');
  }
  return all.map((s) => moveShape(s, spot.x - box.minX, spot.y - box.minY));
}

function buildGearShape(teeth: number, outerRadius: number, holeDiameter: number, ctx: GenContext): CadShape[] {
  const n = Math.max(6, Math.min(48, Math.round(teeth)));
  const rOut = Math.max(8, outerRadius);
  const rIn = rOut * 0.82;
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const base = (i / n) * Math.PI * 2;
    const step = (Math.PI * 2) / n;
    pts.push(
      { x: Math.cos(base) * rIn, y: Math.sin(base) * rIn },
      { x: Math.cos(base + step * 0.16) * rOut, y: Math.sin(base + step * 0.16) * rOut },
      { x: Math.cos(base + step * 0.44) * rOut, y: Math.sin(base + step * 0.44) * rOut },
      { x: Math.cos(base + step * 0.6) * rIn, y: Math.sin(base + step * 0.6) * rIn },
    );
  }
  const groupId = uid();
  const gear: PathShape = {
    id: uid(),
    name: `Tandhjul (${n} tænder)`,
    kind: 'path',
    layerId: ctx.layers.cut,
    rotation: 0,
    groupId,
    points: pts,
    closed: true,
  };
  const parts: CadShape[] = [gear];
  if (holeDiameter > 0 && holeDiameter < rIn * 1.6) {
    parts.push({
      id: uid(),
      name: 'Tandhjul · Centerhul',
      kind: 'ellipse',
      layerId: ctx.layers.cut,
      groupId,
      rotation: 0,
      cx: 0,
      cy: 0,
      rx: holeDiameter / 2,
      ry: holeDiameter / 2,
    });
  }
  const occupied = ctx.existing.filter((s) => !s.hidden).map(getShapeBounds);
  const spot = findFreeSpot(occupied, { width: rOut * 2, height: rOut * 2 }, ctx.bed);
  if (!spot) throw new Error('Der er ikke ledig plads til tandhjulet på bordet.');
  return parts.map((s) => moveShape(s, spot.x + rOut, spot.y + rOut));
}

function buildRoundedLabelShape(ctx: GenContext): CadShape[] {
  const w = 90;
  const h = 38;
  const groupId = uid();
  const parts: CadShape[] = [
    {
      id: uid(),
      name: 'Afrundet skilt',
      kind: 'rect',
      layerId: ctx.layers.cut,
      groupId,
      rotation: 0,
      x: 0,
      y: 0,
      width: w,
      height: h,
      cornerRadius: 10,
    },
    {
      id: uid(),
      name: 'Skilt · Ophængshul',
      kind: 'ellipse',
      layerId: ctx.layers.cut,
      groupId,
      rotation: 0,
      cx: 8,
      cy: h / 2,
      rx: 2.5,
      ry: 2.5,
    },
  ];
  const occupied = ctx.existing.filter((s) => !s.hidden).map(getShapeBounds);
  const spot = findFreeSpot(occupied, { width: w, height: h }, ctx.bed);
  if (!spot) throw new Error('Der er ikke ledig plads til skiltet på bordet.');
  return parts.map((s) => moveShape(s, spot.x, spot.y));
}

function buildDownwardCurvedText(text: string, radius: number, fontSize: number, spreadDeg: number, ctx: GenContext): CadShape[] {
  const chars = Array.from(text.trim());
  if (!chars.length) throw new Error('Skriv en tekst først.');
  const groupId = uid();
  const stepDeg = chars.length > 1 ? spreadDeg / (chars.length - 1) : 0;
  const shapes = chars.flatMap((ch, i): CadShape[] => {
    if (!ch.trim()) return [];
    const deg = chars.length > 1 ? spreadDeg / 2 - i * stepDeg : 0;
    const rad = ((deg + 90) * Math.PI) / 180;
    const glyph: TextShape = {
      id: uid(),
      name: `Buetekst »${ch}«`,
      kind: 'text',
      layerId: ctx.layers.engrave,
      rotation: 0,
      x: 0,
      y: 0,
      text: ch,
      fontSize,
      fontFamily: 'sans-serif',
      letterSpacing: 0,
    };
    const at = { x: Math.cos(rad) * radius, y: Math.sin(rad) * radius };
    return [{ ...centerText(glyph, at, measureText), groupId, rotation: (-deg + 360) % 360 }];
  });
  const boxes = shapes.map(getShapeBounds);
  const minX = Math.min(...boxes.map((b) => b.minX));
  const minY = Math.min(...boxes.map((b) => b.minY));
  const width = Math.max(...boxes.map((b) => b.maxX)) - minX;
  const height = Math.max(...boxes.map((b) => b.maxY)) - minY;
  const occupied = ctx.existing.filter((s) => !s.hidden).map(getShapeBounds);
  const spot = findFreeSpot(occupied, { width, height }, ctx.bed);
  if (!spot) throw new Error('Der er ikke ledig plads til bueteksten på bordet.');
  return shapes.map((s) => moveShape(s, spot.x - minX, spot.y - minY));
}

export const GeneratorsModal: React.FC<{ detail?: string; onClose: () => void }> = ({ detail, onClose }) => {
  const mode = useMode();
  const shapes = useWork((w) => w.shapes);
  const selectedIds = useWork((w) => w.selected);
  const activeLayer = useWork((w) => w.activeLayer);
  const selection = useMemo(() => selectedShapes(), [shapes, selectedIds]);

  const [tab, setTab] = useState<GenTab>(isGenTab(detail) ? detail : mode === 'vinyl' ? 'qr' : 'mattest');
  const [error, setError] = useState<string | null>(null);

  // Materialetest
  const [mt, setMt] = useState<MaterialTestParams>({
    rows: 5,
    cols: 5,
    minSpeed: 500,
    maxSpeed: 4000,
    minPower: 15,
    maxPower: 95,
    cellSize: 10,
    gap: 3,
    mode: 'fill',
    lineInterval: 0.15,
    cutBorder: true,
    borderSpeed: 300,
    borderPower: 90,
  });

  // Fokustest
  const [focus, setFocus] = useState<FocusRampParams>({
    lines: 11,
    lengthMm: 60,
    spacingMm: 4,
    speed: 1000,
    power: 35,
  });

  // Kasse
  const [box, setBox] = useState<BoxMakerParams>({
    width: 100,
    depth: 80,
    height: 50,
    thickness: 3,
    fingerWidth: 10,
    kerf: 0.15,
    includeLid: true,
  });

  // Gitter / cirkel
  const [arrKind, setArrKind] = useState<'grid' | 'circle'>('grid');
  const [arr, setArr] = useState({ rows: 3, cols: 4, gapX: 5, gapY: 5 });
  const [circ, setCirc] = useState({ count: 8, radius: 50, rotate: true });

  // Navneskilte
  const [batchText, setBatchText] = useState('Anders\nSofie\nMikkel\nFreja');
  const [batchCols, setBatchCols] = useState(3);
  const [useTemplateSelection, setUseTemplateSelection] = useState(true);

  // Buet tekst
  const [curved, setCurved] = useState({ text: 'KERFBOUND', radius: 55, fontSize: 12, spread: 140, dir: 'up' as 'up' | 'down' });

  // QR-kode
  const [qr, setQr] = useState({ kind: 'url' as 'url' | 'wifi', content: 'https://kerfbound.local', ssid: '', password: '', size: 45 });

  // Stregkode
  const [barcode, setBarcode] = useState<{ text: string; format: BarcodeFormat; height: number; narrow: number }>({
    text: 'KERF-2026',
    format: 'code128',
    height: 22,
    narrow: 0.5,
  });

  // Slids-måler
  const [comb, setComb] = useState({ nominal: 3, step: 0.1, count: 7, depth: 12 });
  const [slotAdjust, setSlotAdjust] = useState({ oldMm: 3, newMm: 3.2 });

  // Former
  const [gear, setGear] = useState({ teeth: 16, radius: 28, hole: 6 });

  const switchTab = (next: GenTab) => {
    setError(null);
    setTab(next);
  };

  const run = (fn: () => void) => {
    setError(null);
    try {
      fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke oprette figurerne.');
    }
  };

  const handleCreate = () => {
    run(() => {
      const ctx = buildContext(mode);
      if (tab === 'mattest') {
        insert(generateMaterialTest(mt, ctx));
      } else if (tab === 'focus') {
        insert(generateFocusRamp(focus, ctx));
      } else if (tab === 'box') {
        insert(generateFingerBox(box, ctx));
      } else if (tab === 'array') {
        const res = arrKind === 'grid'
          ? generateGridArray(shapes, selectedIds, arr.rows, arr.cols, arr.gapX, arr.gapY, ctx.bed)
          : generateCircularArray(shapes, selectedIds, circ.count, circ.radius, circ.rotate, ctx.bed);
        insert(res);
      } else if (tab === 'batch') {
        const names = batchText.split('\n');
        const templateIds = useTemplateSelection && selection.length > 0 ? selectedIds : [];
        insert(generateNameplates(names, templateIds, batchCols, ctx, measureText));
      } else if (tab === 'curved') {
        const res = curved.dir === 'up'
          ? generateCurvedText(curved.text, curved.radius, curved.fontSize, curved.spread, ctx, measureText)
          : { shapes: buildDownwardCurvedText(curved.text, curved.radius, curved.fontSize, curved.spread, ctx) };
        insert(res);
      } else if (tab === 'qr') {
        const payload = qr.kind === 'wifi' ? wifiPayload(qr.ssid, qr.password) : qr.content;
        insert(generateQrCode(payload, qr.size, ctx));
      } else if (tab === 'barcode') {
        insert(generateBarcode(barcode.text, barcode.format, barcode.height, barcode.narrow, ctx, measureText));
      } else if (tab === 'slots') {
        insert({ shapes: buildSlotComb(comb.nominal, comb.step, comb.count, comb.depth, ctx) });
      } else {
        return;
      }
      onClose();
    });
  };

  const handleAdjustSlots = () => {
    run(() => {
      if (!selection.length) throw new Error('Markér først de kassesider eller stier, der skal rettes.');
      const res = adjustSlotThickness(selection, slotAdjust.oldMm, slotAdjust.newMm);
      if (!res.adjustedCount) throw new Error(`Fandt ingen slidser nær ${formatNumber(slotAdjust.oldMm, 2)} mm i det markerede.`);
      insert({ shapes: res.shapes, removeIds: selection.map((s) => s.id) });
      notify(`Rettede ${formatNumber(res.adjustedCount, 0)} slidser fra ${formatNumber(slotAdjust.oldMm, 2)} til ${formatNumber(slotAdjust.newMm, 2)} mm.`);
      onClose();
    });
  };

  const handleQuickShape = (id: string) => {
    run(() => {
      const ctx = buildContext(mode);
      if (id === 'gear') insert({ shapes: buildGearShape(gear.teeth, gear.radius, gear.hole, ctx) });
      else if (id === 'label') insert({ shapes: buildRoundedLabelShape(ctx) });
      else insert(createQuickShape(id as QuickShape, ctx));
      onClose();
    });
  };

  const primaryDisabled = tab === 'array' && selection.length === 0;
  const primaryLabel: Record<GenTab, string> = {
    mattest: 'Indsæt materialetest',
    focus: 'Indsæt fokustest',
    box: 'Indsæt kasse',
    array: arrKind === 'grid' ? 'Opret gitter' : 'Opret cirkel',
    batch: 'Opret navneskilte',
    curved: 'Indsæt buet tekst',
    qr: 'Indsæt QR-kode',
    barcode: 'Indsæt stregkode',
    slots: 'Indsæt slids-måler',
    shapes: '',
  };

  const batchCount = batchText.split('\n').filter((s) => s.trim()).length;

  return (
    <Modal
      title="Generatorer"
      size="lg"
      steady
      onClose={onClose}
      toolbar={(
        <Tabs
          className="cam-tabs-wrap"
          label="Vælg generator"
          value={tab}
          onChange={switchTab}
          tabs={GEN_TABS}
        />
      )}
      footer={(
        <>
          <Button onClick={onClose}>Luk</Button>
          {tab !== 'shapes' && (
            <Button variant="primary" disabled={primaryDisabled} onClick={handleCreate}>
              {primaryLabel[tab]}
            </Button>
          )}
        </>
      )}
    >
      <div className="stack-lg">
        {error && <Notice tone="error">{error}</Notice>}

        {tab === 'mattest' && (
          <div className="stack">
            <div className="grid-2">
              <NumberField label="Rækker (fart)" min={1} max={10} digits={0} value={mt.rows} onChange={(v) => setMt({ ...mt, rows: Math.round(v) })} />
              <NumberField label="Kolonner (styrke)" min={1} max={10} digits={0} value={mt.cols} onChange={(v) => setMt({ ...mt, cols: Math.round(v) })} />
              <NumberField label="Laveste fart" unit="mm/min" min={50} max={20000} step={100} digits={0} value={mt.minSpeed} onChange={(v) => setMt({ ...mt, minSpeed: v })} />
              <NumberField label="Højeste fart" unit="mm/min" min={50} max={20000} step={100} digits={0} value={mt.maxSpeed} onChange={(v) => setMt({ ...mt, maxSpeed: v })} />
              <NumberField label="Laveste styrke" unit="%" min={1} max={100} digits={0} value={mt.minPower} onChange={(v) => setMt({ ...mt, minPower: v })} />
              <NumberField label="Højeste styrke" unit="%" min={1} max={100} digits={0} value={mt.maxPower} onChange={(v) => setMt({ ...mt, maxPower: v })} />
              <NumberField label="Feltstørrelse" unit="mm" min={4} max={40} step={1} value={mt.cellSize} onChange={(v) => setMt({ ...mt, cellSize: v })} />
              <NumberField label="Mellemrum" unit="mm" min={1} max={20} step={0.5} value={mt.gap} onChange={(v) => setMt({ ...mt, gap: v })} />
              <Field label="Tilstand">
                {({ id }) => (
                  <Select
                    id={id}
                    value={mt.mode}
                    onChange={(v) => setMt({ ...mt, mode: v })}
                    options={[
                      { value: 'fill', label: 'Fyld (gravering)' },
                      { value: 'line', label: 'Streg (skæring)' },
                    ]}
                  />
                )}
              </Field>
              {mt.mode === 'fill' && (
                <NumberField label="Linjeafstand" unit="mm" min={0.05} max={1} step={0.01} value={mt.lineInterval} onChange={(v) => setMt({ ...mt, lineInterval: v })} />
              )}
            </div>
            <Switch
              checked={mt.cutBorder}
              onChange={(v) => setMt({ ...mt, cutBorder: v })}
              label="Skær ramme rundt om testen"
              hint={`Skæres med ${formatNumber(mt.borderSpeed, 0)} mm/min og ${formatNumber(mt.borderPower, 0)} %.`}
            />
            {mt.cutBorder && (
              <div className="grid-2">
                <NumberField label="Rammefart" unit="mm/min" min={50} max={10000} step={50} digits={0} value={mt.borderSpeed} onChange={(v) => setMt({ ...mt, borderSpeed: v })} />
                <NumberField label="Rammestyrke" unit="%" min={1} max={100} digits={0} value={mt.borderPower} onChange={(v) => setMt({ ...mt, borderPower: v })} />
              </div>
            )}
          </div>
        )}

        {tab === 'focus' && (
          <div className="grid-2">
            <NumberField label="Antal linjer" min={3} max={41} digits={0} value={focus.lines} onChange={(v) => setFocus({ ...focus, lines: Math.round(v) })} hint="Midterlinjen er 10 mm længere som mærke." />
            <NumberField label="Linjelængde" unit="mm" min={10} max={300} digits={0} value={focus.lengthMm} onChange={(v) => setFocus({ ...focus, lengthMm: v })} />
            <NumberField label="Afstand mellem linjer" unit="mm" min={1} max={25} step={0.5} value={focus.spacingMm} onChange={(v) => setFocus({ ...focus, spacingMm: v })} />
            <NumberField label="Fart" unit="mm/min" min={50} max={15000} step={100} digits={0} value={focus.speed} onChange={(v) => setFocus({ ...focus, speed: v })} />
            <NumberField label="Styrke" unit="%" min={1} max={100} digits={0} value={focus.power} onChange={(v) => setFocus({ ...focus, power: v })} />
          </div>
        )}

        {tab === 'box' && (
          <div className="stack">
            <div className="grid-2">
              <NumberField label="Længde" unit="mm" min={15} max={600} value={box.width} onChange={(v) => setBox({ ...box, width: v })} />
              <NumberField label="Bredde" unit="mm" min={15} max={450} value={box.depth} onChange={(v) => setBox({ ...box, depth: v })} />
              <NumberField label="Højde" unit="mm" min={15} max={450} value={box.height} onChange={(v) => setBox({ ...box, height: v })} />
              <NumberField label="Godstykkelse" unit="mm" min={1} max={20} step={0.1} value={box.thickness} onChange={(v) => setBox({ ...box, thickness: v })} />
              <NumberField label="Tapbredde" unit="mm" min={4} max={40} step={1} value={box.fingerWidth} onChange={(v) => setBox({ ...box, fingerWidth: v })} />
              <NumberField label="Snitbredde (kerf)" unit="mm" min={0} max={1} step={0.02} value={box.kerf} onChange={(v) => setBox({ ...box, kerf: v })} hint="Mål evt. med slids-måleren." />
            </div>
            <Switch
              checked={box.includeLid}
              onChange={(v) => setBox({ ...box, includeLid: v })}
              label="Lukket kasse med låg"
              hint={box.includeLid ? '6 sider med fingersamlinger.' : 'Åben kasse med 5 sider.'}
            />
          </div>
        )}

        {tab === 'array' && (
          <div className="stack">
            {selection.length === 0 ? (
              <Notice tone="warn">Markér først en eller flere figurer på tegnefladen, som skal gentages.</Notice>
            ) : (
              <p className="muted">Gentager {formatNumber(selection.length, 0)} markerede figur(er). Originalen bliver liggende.</p>
            )}
            <Segmented
              label="Mønster"
              value={arrKind}
              onChange={setArrKind}
              options={[
                { value: 'grid', label: 'Rækker og kolonner' },
                { value: 'circle', label: 'I cirkel' },
              ]}
            />
            {arrKind === 'grid' ? (
              <div className="grid-2">
                <NumberField label="Rækker" min={1} max={40} digits={0} value={arr.rows} onChange={(v) => setArr({ ...arr, rows: Math.round(v) })} />
                <NumberField label="Kolonner" min={1} max={40} digits={0} value={arr.cols} onChange={(v) => setArr({ ...arr, cols: Math.round(v) })} />
                <NumberField label="Vandret afstand" unit="mm" min={0} max={200} step={0.5} value={arr.gapX} onChange={(v) => setArr({ ...arr, gapX: v })} />
                <NumberField label="Lodret afstand" unit="mm" min={0} max={200} step={0.5} value={arr.gapY} onChange={(v) => setArr({ ...arr, gapY: v })} />
              </div>
            ) : (
              <div className="stack">
                <div className="grid-2">
                  <NumberField label="Antal i alt" min={2} max={60} digits={0} value={circ.count} onChange={(v) => setCirc({ ...circ, count: Math.round(v) })} />
                  <NumberField label="Radius" unit="mm" min={5} max={300} step={1} value={circ.radius} onChange={(v) => setCirc({ ...circ, radius: v })} />
                </div>
                <Switch checked={circ.rotate} onChange={(v) => setCirc({ ...circ, rotate: v })} label="Drej figurerne med cirklen" />
              </div>
            )}
          </div>
        )}

        {tab === 'batch' && (
          <div className="stack">
            <Field label={`Navne (${formatNumber(batchCount, 0)} skilte)`} hint="Ét navn pr. linje.">
              {({ id, describedBy }) => (
                <textarea
                  id={id}
                  aria-describedby={describedBy}
                  className="cam-textarea-mono"
                  value={batchText}
                  onChange={(e) => setBatchText(e.target.value)}
                />
              )}
            </Field>
            <div className="grid-2">
              <NumberField label="Kolonner" min={1} max={10} digits={0} value={batchCols} onChange={(v) => setBatchCols(Math.max(1, Math.round(v)))} />
            </div>
            {selection.length > 0 ? (
              <Switch
                checked={useTemplateSelection}
                onChange={setUseTemplateSelection}
                label="Brug de markerede figurer som skabelon"
                hint="Første tekst i markeringen udskiftes med hvert navn, og skabelonen erstattes."
              />
            ) : (
              <p className="cam-meta-note">
                Vil du have en ramme og ophængshul om hvert navn, så markér først én færdig skilteskabelon på bordet.
              </p>
            )}
          </div>
        )}

        {tab === 'curved' && (
          <div className="stack">
            <Field label="Tekst">
              {({ id }) => <TextInput id={id} value={curved.text} onChange={(v) => setCurved({ ...curved, text: v })} />}
            </Field>
            <Segmented
              label="Buens retning"
              value={curved.dir}
              onChange={(v) => setCurved({ ...curved, dir: v })}
              options={[
                { value: 'up', label: 'Bue opad' },
                { value: 'down', label: 'Bue nedad' },
              ]}
            />
            <div className="grid-3">
              <NumberField label="Radius" unit="mm" min={10} max={300} value={curved.radius} onChange={(v) => setCurved({ ...curved, radius: v })} />
              <NumberField label="Skriftstørrelse" unit="mm" min={3} max={80} value={curved.fontSize} onChange={(v) => setCurved({ ...curved, fontSize: v })} />
              <NumberField label="Vinkel" unit="°" min={10} max={340} digits={0} value={curved.spread} onChange={(v) => setCurved({ ...curved, spread: v })} />
            </div>
          </div>
        )}

        {tab === 'qr' && (
          <div className="stack">
            <Segmented
              label="Type QR-kode"
              value={qr.kind}
              onChange={(v) => setQr({ ...qr, kind: v })}
              options={[
                { value: 'url', label: 'Link eller tekst' },
                { value: 'wifi', label: 'Wi-Fi' },
              ]}
            />
            {qr.kind === 'url' ? (
              <Field label="Link eller tekst">
                {({ id }) => <TextInput id={id} value={qr.content} onChange={(v) => setQr({ ...qr, content: v })} />}
              </Field>
            ) : (
              <div className="grid-2">
                <Field label="Netværksnavn (SSID)">
                  {({ id }) => <TextInput id={id} value={qr.ssid} onChange={(v) => setQr({ ...qr, ssid: v })} placeholder="MitWifi" />}
                </Field>
                <Field label="Adgangskode" hint="Lad stå tom til åbent netværk.">
                  {({ id, describedBy }) => (
                    <TextInput id={id} aria-describedby={describedBy} value={qr.password} onChange={(v) => setQr({ ...qr, password: v })} />
                  )}
                </Field>
              </div>
            )}
            <NumberField
              label="Størrelse"
              unit="mm"
              min={15}
              max={250}
              value={qr.size}
              onChange={(v) => setQr({ ...qr, size: v })}
              hint="Felterne skal helst være mindst 0,6 mm for sikker scanning."
            />
          </div>
        )}

        {tab === 'barcode' && (
          <div className="stack">
            <div className="grid-2">
              <Field label="Format">
                {({ id }) => (
                  <Select
                    id={id}
                    value={barcode.format}
                    onChange={(v) => setBarcode({ ...barcode, format: v })}
                    options={[
                      { value: 'code128', label: 'Code 128' },
                      { value: 'code39', label: 'Code 39' },
                    ]}
                  />
                )}
              </Field>
              <Field label="Kode" hint={barcode.format === 'code39' ? 'A–Z, 0–9, mellemrum og - . $ / + %.' : 'Tegn uden æ, ø og å.'}>
                {({ id, describedBy }) => (
                  <TextInput id={id} aria-describedby={describedBy} value={barcode.text} onChange={(v) => setBarcode({ ...barcode, text: v })} />
                )}
              </Field>
              <NumberField label="Højde" unit="mm" min={8} max={100} value={barcode.height} onChange={(v) => setBarcode({ ...barcode, height: v })} />
              <NumberField label="Smal stregbredde" unit="mm" min={0.25} max={3} step={0.05} value={barcode.narrow} onChange={(v) => setBarcode({ ...barcode, narrow: v })} />
            </div>
          </div>
        )}

        {tab === 'slots' && (
          <div className="stack">
            <div className="grid-2">
              <NumberField label="Forventet pladetykkelse" unit="mm" min={1} max={15} step={0.1} value={comb.nominal} onChange={(v) => setComb({ ...comb, nominal: v })} />
              <NumberField label="Trin mellem slidser" unit="mm" min={0.05} max={1} step={0.05} value={comb.step} onChange={(v) => setComb({ ...comb, step: v })} />
              <NumberField label="Antal slidser" min={3} max={13} digits={0} value={comb.count} onChange={(v) => setComb({ ...comb, count: Math.round(v) })} />
              <NumberField label="Slidsdybde" unit="mm" min={5} max={30} value={comb.depth} onChange={(v) => setComb({ ...comb, depth: v })} />
            </div>
            <p className="cam-meta-note">
              Skær kammen ud og prøv en stump af pladen i hver slids, til du finder den, der passer stramt.
            </p>
            <Section title="Ret slidser på markerede kassesider" foldKey="gen-slot-adjust" defaultOpen={false} className="cam-section-flush">
              <div className="grid-2">
                <NumberField label="Nuværende slids" unit="mm" min={0.5} max={20} step={0.1} value={slotAdjust.oldMm} onChange={(v) => setSlotAdjust({ ...slotAdjust, oldMm: v })} />
                <NumberField label="Ny pladetykkelse" unit="mm" min={0.5} max={20} step={0.1} value={slotAdjust.newMm} onChange={(v) => setSlotAdjust({ ...slotAdjust, newMm: v })} />
              </div>
              <div className="row row-end">
                <Button disabled={!selection.length} onClick={handleAdjustSlots}>
                  Ret slidser på det markerede
                </Button>
              </div>
            </Section>
          </div>
        )}

        {tab === 'shapes' && (
          <div className="stack">
            <ul className="list">
              {QUICK_SHAPES.map((s) => (
                <li key={s.id} className="list-row">
                  <div className="list-main">
                    <span>{s.label}</span>
                    <small>{s.desc}</small>
                  </div>
                  <Button size="sm" onClick={() => handleQuickShape(s.id)}>Indsæt</Button>
                </li>
              ))}
            </ul>
            <Section title="Mål til tandhjul" foldKey="gen-gear-opts" defaultOpen={false} className="cam-section-flush">
              <div className="grid-3">
                <NumberField label="Tænder" min={6} max={48} digits={0} value={gear.teeth} onChange={(v) => setGear({ ...gear, teeth: Math.round(v) })} />
                <NumberField label="Ydre radius" unit="mm" min={8} max={150} value={gear.radius} onChange={(v) => setGear({ ...gear, radius: v })} />
                <NumberField label="Centerhul" unit="mm" min={0} max={80} step={0.5} value={gear.hole} onChange={(v) => setGear({ ...gear, hole: v })} />
              </div>
            </Section>
            <p className="cam-meta-note">
              Nye former lægges på ledig plads på {mode === 'laser' ? 'skærelaget' : `lag ${activeLayer}`}.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
};
