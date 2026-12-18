import React, { useState } from 'react';
import { Barcode, Box, Crosshair, Flame, Grid3X3, List, Play, QrCode, Sliders, Sparkles, Type, X } from 'lucide-react';
import {
  BoxMakerParams,
  FocusRampParams,
  MaterialTestParams,
  createQuickShape,
  generateBarcode,
  generateCircularArray,
  generateCurvedText,
  generateFingerBox,
  generateFocusRampGcode,
  generateFocusRampShapes,
  generateGridArray,
  generateMaterialTestGcode,
  generateMaterialTestShapes,
  generateQrCodeShapes,
} from '../generators';
import { adjustSlotThickness, getSelectionBounds, moveShape, uid } from '../geometry';
import { CadShape, LaserJobOptions } from '../types';
import { InfoButton } from './HelpModal';

type GenTab = 'mattest' | 'focus' | 'box' | 'array' | 'batch' | 'curved' | 'qr' | 'barcode' | 'slots' | 'shapes';

interface Props {
  initialTab?: GenTab;
  selectedShapes: CadShape[];
  activeLayerId: number;
  laserOptions: LaserJobOptions;
  onAddShapes: (shapes: CadShape[], label: string) => void;
  onReplaceShapes: (shapes: CadShape[], label: string) => void;
  onRunMaterialTestGcode: (gcode: string) => void;
  onOpenHelp: (topicId: string) => void;
  onClose: () => void;
}

export const GeneratorsModal: React.FC<Props> = ({
  initialTab = 'mattest',
  selectedShapes,
  activeLayerId,
  laserOptions,
  onAddShapes,
  onReplaceShapes,
  onRunMaterialTestGcode,
  onOpenHelp,
  onClose,
}) => {
  const [tab, setTab] = useState<GenTab>(initialTab);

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
    originX: 30,
    originY: 30,
  });

  const [box, setBox] = useState<BoxMakerParams>({
    width: 100,
    depth: 80,
    height: 50,
    thickness: 3.0,
    fingerWidth: 10,
    kerf: 0.15,
    includeLid: true,
    layerId: activeLayerId,
  });

  const [arr, setArr] = useState({ rows: 3, cols: 4, gapX: 5, gapY: 5 });
  const [circ, setCirc] = useState({ count: 8, radius: 50, rotate: true });
  const [curved, setCurved] = useState({ text: 'KERFBOUND STUDIO', radius: 55, fontSize: 12, spread: 140 });
  const [qr, setQr] = useState({ mode: 'text' as 'text' | 'wifi', content: 'https://kerfbound.local', ssid: '', pass: '', size: 45 });
  const [barcode, setBarcode] = useState({ text: 'KERF-2026', height: 22, narrow: 0.6 });
  const [batchText, setBatchText] = useState('Anders\nSofie\nMikkel\nFreja');
  const [batchCols, setBatchCols] = useState(3);
  const [slots, setSlots] = useState({ oldMm: 3.0, newMm: 3.2 });
  const [focus, setFocus] = useState<FocusRampParams>({
    lines: 11,
    lengthMm: 60,
    spacingMm: 4,
    speed: 1000,
    power: 35,
    originX: 30,
    originY: 30,
  });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(820px, 96vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Sparkles size={16} color="var(--accent)" />
            Værksteds-generatorer
            <InfoButton
              topicId={tab === 'mattest' ? 'material-test' : 'box-maker-array'}
              onOpenHelp={onOpenHelp}
            />
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="dock-tabs">
          <button className={`dock-tab ${tab === 'mattest' ? 'active' : ''}`} onClick={() => setTab('mattest')}>
            <Flame size={13} /> Materialetest
          </button>
          <button className={`dock-tab ${tab === 'focus' ? 'active' : ''}`} onClick={() => setTab('focus')}>
            <Crosshair size={13} /> Fokus
          </button>
          <button className={`dock-tab ${tab === 'box' ? 'active' : ''}`} onClick={() => setTab('box')}>
            <Box size={13} /> Box Maker
          </button>
          <button className={`dock-tab ${tab === 'array' ? 'active' : ''}`} onClick={() => setTab('array')}>
            <Grid3X3 size={12} /> Array
          </button>
          <button className={`dock-tab ${tab === 'batch' ? 'active' : ''}`} onClick={() => setTab('batch')}>
            <List size={12} /> Navne
          </button>
          <button className={`dock-tab ${tab === 'curved' ? 'active' : ''}`} onClick={() => setTab('curved')}>
            <Type size={12} /> Bue
          </button>
          <button className={`dock-tab ${tab === 'qr' ? 'active' : ''}`} onClick={() => setTab('qr')}>
            <QrCode size={12} /> QR
          </button>
          <button className={`dock-tab ${tab === 'barcode' ? 'active' : ''}`} onClick={() => setTab('barcode')}>
            <Barcode size={12} /> Streg
          </button>
          <button className={`dock-tab ${tab === 'slots' ? 'active' : ''}`} onClick={() => setTab('slots')}>
            <Sliders size={12} /> Slids
          </button>
          <button className={`dock-tab ${tab === 'shapes' ? 'active' : ''}`} onClick={() => setTab('shapes')}>
            <Sparkles size={12} /> Former
          </button>
        </div>

        <div className="modal-body">
          {tab === 'mattest' && (
            <>
              <div className="form-grid">
                <div className="field">
                  <label>Rækker (Hastighed)</label>
                  <input type="number" min={1} max={10} value={mt.rows} onChange={(e) => setMt({ ...mt, rows: Number(e.target.value) || 5 })} />
                </div>
                <div className="field">
                  <label>Kolonner (Effekt)</label>
                  <input type="number" min={1} max={10} value={mt.cols} onChange={(e) => setMt({ ...mt, cols: Number(e.target.value) || 5 })} />
                </div>
                <div className="field">
                  <label>Min / Max hastighed (mm/min)</label>
                  <div className="row">
                    <input type="number" value={mt.minSpeed} onChange={(e) => setMt({ ...mt, minSpeed: Number(e.target.value) || 200 })} />
                    <input type="number" value={mt.maxSpeed} onChange={(e) => setMt({ ...mt, maxSpeed: Number(e.target.value) || 4000 })} />
                  </div>
                </div>
                <div className="field">
                  <label>Min / Max effekt (%)</label>
                  <div className="row">
                    <input type="number" value={mt.minPower} onChange={(e) => setMt({ ...mt, minPower: Number(e.target.value) || 10 })} />
                    <input type="number" value={mt.maxPower} onChange={(e) => setMt({ ...mt, maxPower: Number(e.target.value) || 95 })} />
                  </div>
                </div>
                <div className="field">
                  <label>Feltstørrelse / Afstand (mm)</label>
                  <div className="row">
                    <input type="number" value={mt.cellSize} onChange={(e) => setMt({ ...mt, cellSize: Number(e.target.value) || 10 })} />
                    <input type="number" value={mt.gap} onChange={(e) => setMt({ ...mt, gap: Number(e.target.value) || 3 })} />
                  </div>
                </div>
                <div className="field">
                  <label>Tilstand</label>
                  <select value={mt.mode} onChange={(e) => setMt({ ...mt, mode: e.target.value as 'line' | 'fill' })}>
                    <option value="fill">Fill (Gravering)</option>
                    <option value="line">Line (Skæring)</option>
                  </select>
                </div>
              </div>

              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input type="checkbox" checked={mt.cutBorder} onChange={(e) => setMt({ ...mt, cutBorder: e.target.checked })} />
                Skær udvendig ramme omkring testkortet ({mt.borderSpeed} mm/min @ {mt.borderPower}%)
              </label>

              <div className="row-between" style={{ paddingTop: 6 }}>
                <button
                  className="btn"
                  onClick={() => {
                    onAddShapes(generateMaterialTestShapes(mt), `Materialetest (${mt.rows}×${mt.cols})`);
                    onClose();
                  }}
                >
                  Indsæt på arbejdsflade
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const gcode = generateMaterialTestGcode(mt, laserOptions);
                    onRunMaterialTestGcode(gcode);
                    onClose();
                  }}
                >
                  <Play size={14} /> Kør testkort på laser
                </button>
              </div>
            </>
          )}

          {tab === 'focus' && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Læg et stykke træ skråt på laserbordet (fx hævet i den ene ende) og kør fokus-testen. Den tyndeste, skarpeste linje angiver laserens præcise fokuspunkt (midterlinjen er 10 mm længere som reference).
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Antal linjer</label>
                  <input
                    type="number"
                    min={3}
                    max={41}
                    value={focus.lines}
                    onChange={(e) => setFocus({ ...focus, lines: Math.max(3, Number(e.target.value) || 11) })}
                  />
                </div>
                <div className="field">
                  <label>Linjelængde (mm)</label>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    value={focus.lengthMm}
                    onChange={(e) => setFocus({ ...focus, lengthMm: Math.max(10, Number(e.target.value) || 60) })}
                  />
                </div>
                <div className="field">
                  <label>Afstand mellem linjer (mm)</label>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    step={0.5}
                    value={focus.spacingMm}
                    onChange={(e) => setFocus({ ...focus, spacingMm: Math.max(1, Number(e.target.value) || 4) })}
                  />
                </div>
                <div className="field">
                  <label>Hastighed (mm/min)</label>
                  <input
                    type="number"
                    min={100}
                    max={10000}
                    step={100}
                    value={focus.speed}
                    onChange={(e) => setFocus({ ...focus, speed: Math.max(100, Number(e.target.value) || 1000) })}
                  />
                </div>
                <div className="field">
                  <label>Effekt (%)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={focus.power}
                    onChange={(e) => setFocus({ ...focus, power: Math.max(1, Math.min(100, Number(e.target.value) || 35)) })}
                  />
                </div>
                <div className="field">
                  <label>Startposition X / Y (mm)</label>
                  <div className="row">
                    <input
                      type="number"
                      min={0}
                      max={800}
                      value={focus.originX}
                      onChange={(e) => setFocus({ ...focus, originX: Math.max(0, Number(e.target.value) || 0) })}
                    />
                    <input
                      type="number"
                      min={0}
                      max={450}
                      value={focus.originY}
                      onChange={(e) => setFocus({ ...focus, originY: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </div>
              </div>
              <div className="row-between" style={{ paddingTop: 6 }}>
                <button
                  className="btn"
                  onClick={() => {
                    onAddShapes(generateFocusRampShapes(focus, activeLayerId), `Fokus-rampe (${focus.lines} linjer)`);
                    onClose();
                  }}
                >
                  Indsæt på arbejdsflade
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    onRunMaterialTestGcode(generateFocusRampGcode(focus, laserOptions));
                    onClose();
                  }}
                >
                  <Play size={14} /> Kør fokus-test på laser
                </button>
              </div>
            </>
          )}

          {tab === 'box' && (
            <>
              <div className="form-grid">
                <div className="field">
                  <label>Bredde (mm)</label>
                  <input type="number" min={20} max={600} value={box.width} onChange={(e) => setBox({ ...box, width: Number(e.target.value) || 100 })} />
                </div>
                <div className="field">
                  <label>Dybde (mm)</label>
                  <input type="number" min={20} max={400} value={box.depth} onChange={(e) => setBox({ ...box, depth: Number(e.target.value) || 80 })} />
                </div>
                <div className="field">
                  <label>Højde (mm)</label>
                  <input type="number" min={15} max={400} value={box.height} onChange={(e) => setBox({ ...box, height: Number(e.target.value) || 50 })} />
                </div>
                <div className="field">
                  <label>Materialetykkelse (mm)</label>
                  <input type="number" step={0.1} min={1} max={12} value={box.thickness} onChange={(e) => setBox({ ...box, thickness: Number(e.target.value) || 3 })} />
                </div>
                <div className="field">
                  <label>Fingerbredde (mm)</label>
                  <input type="number" min={4} max={40} value={box.fingerWidth} onChange={(e) => setBox({ ...box, fingerWidth: Number(e.target.value) || 10 })} />
                </div>
                <div className="field">
                  <label>Kerf (mm)</label>
                  <input type="number" step={0.02} min={0} max={1} value={box.kerf} onChange={(e) => setBox({ ...box, kerf: Number(e.target.value) || 0.15 })} />
                </div>
              </div>
              <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                <input type="checkbox" checked={box.includeLid} onChange={(e) => setBox({ ...box, includeLid: e.target.checked })} />
                Inkludér låg (6 sider i stedet for åben kasse med 5 sider)
              </label>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    onAddShapes(
                      generateFingerBox({ ...box, layerId: activeLayerId }),
                      `Fingersamlet kasse ${box.width}×${box.depth}×${box.height} mm`
                    );
                    onClose();
                  }}
                >
                  <Box size={14} /> Generér kassesider på canvas
                </button>
              </div>
            </>
          )}

          {tab === 'array' && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Valgte objekter: <strong>{selectedShapes.length}</strong> (vælg mindst ét objekt på arbejdsfladen).
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Rækker</label>
                  <input type="number" min={1} max={30} value={arr.rows} onChange={(e) => setArr({ ...arr, rows: Math.max(1, Number(e.target.value) || 1) })} />
                </div>
                <div className="field">
                  <label>Kolonner</label>
                  <input type="number" min={1} max={30} value={arr.cols} onChange={(e) => setArr({ ...arr, cols: Math.max(1, Number(e.target.value) || 1) })} />
                </div>
                <div className="field">
                  <label>X-mellemrum (mm)</label>
                  <input type="number" step={0.5} value={arr.gapX} onChange={(e) => setArr({ ...arr, gapX: Number(e.target.value) || 0 })} />
                </div>
                <div className="field">
                  <label>Y-mellemrum (mm)</label>
                  <input type="number" step={0.5} value={arr.gapY} onChange={(e) => setArr({ ...arr, gapY: Number(e.target.value) || 0 })} />
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={selectedShapes.length === 0}
                  onClick={() => {
                    const created = generateGridArray(selectedShapes, arr.rows, arr.cols, arr.gapX, arr.gapY);
                    onAddShapes(created, `Array ${arr.rows}×${arr.cols} (${created.length} kopier)`);
                    onClose();
                  }}
                >
                  <Grid3X3 size={14} /> Opret gitter-kopier
                </button>
              </div>

              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 6 }}>
                <strong style={{ fontSize: 12 }}>Cirkulært Array (kopiér rundt i en cirkel)</strong>
                <div className="form-grid" style={{ marginTop: 6 }}>
                  <div className="field">
                    <label>Antal kopier</label>
                    <input type="number" min={2} max={60} value={circ.count} onChange={(e) => setCirc({ ...circ, count: Math.max(2, Number(e.target.value) || 6) })} />
                  </div>
                  <div className="field">
                    <label>Radius (mm)</label>
                    <input type="number" min={5} max={300} value={circ.radius} onChange={(e) => setCirc({ ...circ, radius: Math.max(5, Number(e.target.value) || 40) })} />
                  </div>
                </div>
                <div className="row-between" style={{ marginTop: 6 }}>
                  <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                    <input type="checkbox" checked={circ.rotate} onChange={(e) => setCirc({ ...circ, rotate: e.target.checked })} />
                    Rotér objekter med cirklen
                  </label>
                  <button
                    className="btn btn-primary"
                    disabled={selectedShapes.length === 0}
                    onClick={() => {
                      const created = generateCircularArray(selectedShapes, circ.count, circ.radius, circ.rotate);
                      onAddShapes(created, `Cirkulært array (${circ.count} stk)`);
                      onClose();
                    }}
                  >
                    Opret cirkel-array
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'batch' && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Markér en skabelon med et tekstfelt (eller lad intet være valgt for ren navneliste). Indtast ét navn pr. linje:
              </div>
              <textarea
                rows={5}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                style={{
                  width: '100%',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 8,
                  color: 'var(--text)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                }}
              />
              <div className="field">
                <label>Kolonner i gitter</label>
                <input type="number" min={1} max={10} value={batchCols} onChange={(e) => setBatchCols(Math.max(1, Number(e.target.value) || 3))} />
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const names = batchText.split('\n').map((s) => s.trim()).filter(Boolean);
                    if (names.length === 0) return;
                    const out: CadShape[] = [];
                    const template = selectedShapes;
                    const tb = getSelectionBounds(template);
                    const cellW = tb ? tb.width + 8 : 75;
                    const cellH = tb ? tb.height + 8 : 26;
                    names.forEach((name, idx) => {
                      const col = idx % batchCols;
                      const row = Math.floor(idx / batchCols);
                      const gid = uid();
                      if (template.length > 0 && tb) {
                        const dx = col * cellW;
                        const dy = row * cellH;
                        let replacedText = false;
                        for (const s of template) {
                          const moved = moveShape({ ...s, id: uid(), groupId: gid }, dx, dy);
                          if (moved.kind === 'text' && !replacedText) {
                            replacedText = true;
                            out.push({ ...moved, text: name, name: `Skilt "${name}"` });
                          } else {
                            out.push(moved);
                          }
                        }
                      } else {
                        out.push({
                          id: uid(),
                          name: `Navn "${name}"`,
                          kind: 'text',
                          layerId: activeLayerId,
                          rotation: 0,
                          x: 20 + col * cellW,
                          y: 20 + row * cellH,
                          text: name,
                          fontSize: 16,
                          fontFamily: 'sans-serif',
                          letterSpacing: 0,
                        });
                      }
                    });
                    onAddShapes(out, `Batch (${names.length} navne)`);
                    onClose();
                  }}
                >
                  <List size={14} /> Generér {batchText.split('\n').filter((s) => s.trim()).length} skilte
                </button>
              </div>
            </>
          )}

          {tab === 'slots' && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Tilpas automatisk slids-bredder i valgte kasse-stier (fx hvis din krydsfiner måler 3,2 mm i stedet for 3,0 mm).
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Nuværende slids (mm)</label>
                  <input type="number" step={0.1} value={slots.oldMm} onChange={(e) => setSlots({ ...slots, oldMm: Number(e.target.value) || 3 })} />
                </div>
                <div className="field">
                  <label>Ny materialetykkelse (mm)</label>
                  <input type="number" step={0.1} value={slots.newMm} onChange={(e) => setSlots({ ...slots, newMm: Number(e.target.value) || 3.2 })} />
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={selectedShapes.length === 0}
                  onClick={() => {
                    const res = adjustSlotThickness(selectedShapes, slots.oldMm, slots.newMm);
                    onReplaceShapes(res.shapes, `Justerede ${res.adjustedCount} slidser (${slots.oldMm} → ${slots.newMm} mm)`);
                    onClose();
                  }}
                >
                  <Sliders size={14} /> Tilpas slidser på valgte
                </button>
              </div>
            </>
          )}

          {tab === 'curved' && (
            <>
              <div className="field">
                <label>Tekst langs cirkelbue</label>
                <input type="text" value={curved.text} onChange={(e) => setCurved({ ...curved, text: e.target.value })} />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Radius (mm)</label>
                  <input type="number" min={15} max={300} value={curved.radius} onChange={(e) => setCurved({ ...curved, radius: Number(e.target.value) || 50 })} />
                </div>
                <div className="field">
                  <label>Skriftstørrelse (mm)</label>
                  <input type="number" min={4} max={80} value={curved.fontSize} onChange={(e) => setCurved({ ...curved, fontSize: Number(e.target.value) || 12 })} />
                </div>
                <div className="field">
                  <label>Vinkelspredning (°)</label>
                  <input type="number" min={20} max={340} value={curved.spread} onChange={(e) => setCurved({ ...curved, spread: Number(e.target.value) || 140 })} />
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={!curved.text.trim()}
                  onClick={() => {
                    onAddShapes(
                      generateCurvedText(curved.text, 160, 140, curved.radius, curved.fontSize, 0, curved.spread, activeLayerId),
                      `Buetekst "${curved.text}"`
                    );
                    onClose();
                  }}
                >
                  <Type size={14} /> Indsæt buetekst
                </button>
              </div>
            </>
          )}

          {tab === 'qr' && (
            <>
              <div className="mode-switch" style={{ width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={`mode-btn ${qr.mode === 'text' ? 'active-laser' : ''}`}
                  onClick={() => setQr({ ...qr, mode: 'text' })}
                >
                  URL / Tekst
                </button>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={`mode-btn ${qr.mode === 'wifi' ? 'active-vinyl' : ''}`}
                  onClick={() => setQr({ ...qr, mode: 'wifi' })}
                >
                  Gæste-Wi-Fi
                </button>
              </div>

              {qr.mode === 'text' ? (
                <div className="field">
                  <label>URL eller tekst</label>
                  <input type="text" value={qr.content} onChange={(e) => setQr({ ...qr, content: e.target.value })} />
                </div>
              ) : (
                <div className="form-grid">
                  <div className="field">
                    <label>Wi-Fi navn (SSID)</label>
                    <input type="text" value={qr.ssid} onChange={(e) => setQr({ ...qr, ssid: e.target.value })} placeholder="MitWifi" />
                  </div>
                  <div className="field">
                    <label>Adgangskode</label>
                    <input type="text" value={qr.pass} onChange={(e) => setQr({ ...qr, pass: e.target.value })} placeholder="Kodeord" />
                  </div>
                </div>
              )}

              <div className="field">
                <label>QR-størrelse (mm)</label>
                <input type="number" min={15} max={250} value={qr.size} onChange={(e) => setQr({ ...qr, size: Math.max(15, Number(e.target.value) || 40) })} />
              </div>

              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const payload =
                      qr.mode === 'wifi'
                        ? `WIFI:T:WPA;S:${qr.ssid};P:${qr.pass};;`
                        : qr.content.trim();
                    if (!payload) return;
                    const created = generateQrCodeShapes(payload, 40, 40, qr.size, activeLayerId);
                    onAddShapes(created, `QR-kode (${qr.size}×${qr.size} mm)`);
                    onClose();
                  }}
                >
                  <QrCode size={14} /> Indsæt vektor QR-kode
                </button>
              </div>
            </>
          )}

          {tab === 'barcode' && (
            <>
              <div className="field">
                <label>Kode (A–Z, 0–9, - og . · Code 39)</label>
                <input type="text" value={barcode.text} onChange={(e) => setBarcode({ ...barcode, text: e.target.value })} />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Streg-højde (mm)</label>
                  <input type="number" min={8} max={100} value={barcode.height} onChange={(e) => setBarcode({ ...barcode, height: Number(e.target.value) || 20 })} />
                </div>
                <div className="field">
                  <label>Smal stregbredde (mm)</label>
                  <input type="number" step={0.1} min={0.25} max={3} value={barcode.narrow} onChange={(e) => setBarcode({ ...barcode, narrow: Number(e.target.value) || 0.6 })} />
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={!barcode.text.trim()}
                  onClick={() => {
                    onAddShapes(
                      generateBarcode(barcode.text, 40, 40, barcode.height, barcode.narrow, activeLayerId),
                      `Stregkode "${barcode.text}"`
                    );
                    onClose();
                  }}
                >
                  <Barcode size={14} /> Indsæt stregkode
                </button>
              </div>
            </>
          )}

          {tab === 'shapes' && (
            <div className="form-grid">
              {(
                [
                  ['keychain', 'Nøglering med hul (60×24 mm)'],
                  ['star', '5-takket stjerne'],
                  ['heart', 'Hjerte'],
                  ['shield', 'Skjold / Emblem'],
                  ['arrow', 'Retningspil'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className="btn"
                  style={{ height: 46, justifyContent: 'flex-start', padding: '0 14px' }}
                  onClick={() => {
                    onAddShapes(createQuickShape(id, 140, 120, activeLayerId), label);
                    onClose();
                  }}
                >
                  <Sparkles size={14} color="var(--accent)" /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
