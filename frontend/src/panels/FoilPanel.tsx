import { useMemo, useState } from 'react';
import { Archive, Boxes, Eye, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../api';
import { getSelectionBounds } from '../geometry';
import { nest } from '../state/actions';
import { updateVinyl, useWork, work } from '../state/doc';
import { machine } from '../state/machine';
import { notify, notifyError, openModal, promptDialog } from '../state/ui';
import { VinylConfig } from '../types';
import {
  Button,
  Field,
  formatNumber,
  IconButton,
  Notice,
  NumberField,
  Section,
  Select,
  Switch,
  TextInput,
} from '../ui';
import './panels.css';

const FOIL_WIDTH_PRESETS = ['305', '381', '500', '610', '762', '1000', '1220', '1350'];

const FOIL_PROFILES: { id: string; label: string; patch: Partial<VinylConfig> }[] = [
  {
    id: 'oracal651',
    label: 'Standard folie (Oracal 651)',
    patch: { mirrorX: false, overcut: 0.4, bladeOffset: 0.25, weed: 5, foilPricePerSqm: 65 },
  },
  {
    id: 'htv',
    label: 'Strygefolie / HTV (spejlvendt)',
    patch: { mirrorX: true, overcut: 0.5, bladeOffset: 0.25, weed: 6, foilPricePerSqm: 145 },
  },
  {
    id: 'reflex',
    label: 'Refleksfolie',
    patch: { mirrorX: false, overcut: 0.6, bladeOffset: 0.3, weed: 6, foilPricePerSqm: 195 },
  },
  {
    id: 'frost',
    label: 'Frostet vinduesfolie',
    patch: { mirrorX: false, overcut: 0.5, bladeOffset: 0.25, weed: 8, foilPricePerSqm: 120 },
  },
  {
    id: 'sticker',
    label: 'Klistermærke-folie',
    patch: { mirrorX: false, overcut: 0.35, bladeOffset: 0.25, weed: 4, foilPricePerSqm: 85 },
  },
];

interface FoilRoll {
  id: string;
  name: string;
  widthMm: number;
  meters: number;
}

const STOCK_KEY = 'kerfbound.foilStock';
const WEAR_KEY = 'kerfbound.vinylMeters';

function loadStock(): FoilRoll[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STOCK_KEY) ?? '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function loadBladeMeters(): number {
  try {
    return Number(localStorage.getItem(WEAR_KEY)) || 0;
  } catch {
    return 0;
  }
}

export const FoilPanel = () => {
  const { config, shapes, layers } = useWork((w) => ({
    config: w.vinyl,
    shapes: w.shapes,
    layers: w.layers,
  }));
  const [saving, setSaving] = useState(false);
  const [bladeMeters, setBladeMeters] = useState<number>(loadBladeMeters);
  const [stock, setStock] = useState<FoilRoll[]>(loadStock);
  const [newName, setNewName] = useState('');
  const [newWidth, setNewWidth] = useState(610);
  const [newMeters, setNewMeters] = useState(2.5);

  const activeShapes = useMemo(() => {
    return shapes.filter((s) => {
      if (s.hidden || s.kind === 'image') return false;
      if (config.colorFilter !== null && config.colorFilter !== undefined && s.layerId !== config.colorFilter) {
        return false;
      }
      return true;
    });
  }, [shapes, config.colorFilter]);

  const colorOptions = useMemo(() => {
    const ids = Array.from(new Set(shapes.filter((s) => !s.hidden && s.kind !== 'image').map((s) => s.layerId)));
    if (config.colorFilter !== null && config.colorFilter !== undefined && !ids.includes(config.colorFilter)) {
      ids.push(config.colorFilter);
    }
    return [
      { value: 'all', label: 'Skær alle farver' },
      ...ids.map((id) => ({
        value: String(id),
        label: layers[id] ? `${layers[id].code} · ${layers[id].name}` : `Lag ${id}`,
      })),
    ];
  }, [shapes, layers, config.colorFilter]);

  const bounds = useMemo(() => getSelectionBounds(activeShapes), [activeShapes]);
  const cols = Math.max(1, config.columns);
  const rows = Math.ceil(Math.max(1, config.copies) / cols);
  const totalW = bounds ? bounds.width * cols + Math.max(0, cols - 1) * config.spacing + config.weed * 2 : 0;
  const totalH = bounds ? bounds.height * rows + Math.max(0, rows - 1) * config.spacing + config.weed * 2 : 0;
  const areaM2 = (totalW * totalH) / 1_000_000;
  const pricePerSqm = config.foilPricePerSqm ?? 65;
  const rollLengthCm = config.rollLengthCm ?? 0;
  const usedCm = totalH / 10;
  const remainingCm = rollLengthCm > 0 ? rollLengthCm - usedCm : null;

  const saveStock = (next: FoilRoll[]) => {
    setStock(next);
    try {
      localStorage.setItem(STOCK_KEY, JSON.stringify(next));
    } catch { /* privat vindue */ }
  };

  const addRoll = () => {
    if (!newName.trim()) return;
    const roll: FoilRoll = {
      id: String(Date.now()),
      name: newName.trim(),
      widthMm: Math.max(10, newWidth),
      meters: Math.max(0.1, newMeters),
    };
    saveStock([roll, ...stock]);
    setNewName('');
    notify(`Rullen »${roll.name}« er lagt på lageret.`);
  };

  const removeRoll = (roll: FoilRoll) => {
    const prev = stock;
    saveStock(prev.filter((r) => r.id !== roll.id));
    notify(`Rullen »${roll.name}« er fjernet.`, 'info', {
      label: 'Fortryd',
      run: () => saveStock(prev),
    });
  };

  const resetBlade = () => {
    setBladeMeters(0);
    try {
      localStorage.setItem(WEAR_KEY, '0');
    } catch { /* privat vindue */ }
    notify('Knivslitage er nulstillet.');
  };

  const handlePark = async () => {
    if (!activeShapes.length) return;
    const name = await promptDialog({
      title: 'Parkér opgaven til senere',
      confirm: 'Parkér',
      input: {
        label: 'Navn på opgaven',
        value: work().name,
        placeholder: 'Fx Firmabil logo',
      },
    });
    if (!name?.trim()) return;
    setSaving(true);
    try {
      const parked = await api.saveVinylArchive({
        id: String(Date.now()),
        name: name.trim(),
        savedAt: Date.now(),
        shapes: work().shapes,
        config: work().vinyl,
      });
      machine.set({ parked });
      notify(`»${name.trim()}« er parkeret i kø-fanen.`);
    } catch (err) {
      notifyError(err);
    } finally {
      setSaving(false);
    }
  };

  const wearPct = Math.min(100, (bladeMeters / 500) * 100);

  return (
    <div className="panel-stack">
      <Section title="Folie og mål">
        <Field label="Folieprofil">
          {({ id }) => (
            <Select
              id={id}
              value=""
              options={[
                { value: '', label: 'Vælg en hurtig profil …' },
                ...FOIL_PROFILES.map((p) => ({ value: p.id, label: p.label })),
              ]}
              onChange={(pickedId) => {
                const prof = FOIL_PROFILES.find((p) => p.id === pickedId);
                if (prof) {
                  updateVinyl(prof.patch);
                  notify(`Profilen »${prof.label}« er brugt.`);
                }
              }}
            />
          )}
        </Field>

        <div className="grid-2">
          <Field label="Standardbredde">
            {({ id }) => (
              <Select
                id={id}
                value={config.foilPreset}
                options={[
                  { value: '', label: 'Eget mål' },
                  ...FOIL_WIDTH_PRESETS.map((w) => ({ value: w, label: `${w} mm` })),
                ]}
                onChange={(v) => updateVinyl({ foilPreset: v, ...(v ? { areaX: Number(v) } : {}) })}
              />
            )}
          </Field>
          <NumberField
            label="Foliebredde"
            unit="mm"
            min={10}
            max={config.machineWidth}
            step={5}
            digits={0}
            value={config.areaX}
            onChange={(areaX) => updateVinyl({ areaX, foilPreset: '' })}
          />
          <NumberField
            label="Rullelængde på lager"
            unit="cm"
            min={0}
            max={50000}
            step={10}
            digits={0}
            value={rollLengthCm}
            onChange={(v) => updateVinyl({ rollLengthCm: v })}
          />
          <NumberField
            label="Foliepris"
            unit="kr./m²"
            min={0}
            max={5000}
            step={5}
            digits={0}
            value={pricePerSqm}
            onChange={(foilPricePerSqm) => updateVinyl({ foilPricePerSqm })}
          />
        </div>

        <dl className="facts">
          <dt>Forbrug</dt>
          <dd>{formatNumber(totalW / 10, 1)} × {formatNumber(totalH / 10, 1)} cm</dd>
          <dt>Areal og pris</dt>
          <dd>{formatNumber(areaM2, 3)} m² · {formatNumber(areaM2 * pricePerSqm, 1)} kr.</dd>
        </dl>

        {remainingCm !== null && (
          <Notice tone={remainingCm >= 0 ? 'ok' : 'error'}>
            {remainingCm >= 0
              ? `Rest på rullen bagefter: ${formatNumber(remainingCm, 1)} cm (${formatNumber(remainingCm / 100, 2)} m).`
              : `Rullen er ${formatNumber(Math.abs(remainingCm), 1)} cm for kort til opgaven.`}
          </Notice>
        )}

        <Switch
          checked={config.mirrorX}
          onChange={(mirrorX) => updateVinyl({ mirrorX })}
          label="Spejlvend til strygefolie (HTV)"
        />
      </Section>

      <Section title="Opstilling og farver">
        <div className="grid-3">
          <NumberField
            label="Kopier"
            min={1}
            max={200}
            digits={0}
            value={config.copies}
            onChange={(copies) => updateVinyl({ copies })}
          />
          <NumberField
            label="Kolonner"
            min={1}
            max={20}
            digits={0}
            value={config.columns}
            onChange={(columns) => updateVinyl({ columns })}
          />
          <NumberField
            label="Mellemrum"
            unit="mm"
            min={0}
            max={200}
            step={1}
            digits={1}
            value={config.spacing}
            onChange={(spacing) => updateVinyl({ spacing })}
          />
        </div>

        <Button icon={<Boxes size={15} />} disabled={activeShapes.length < 2} onClick={nest}>
          Pak tæt på folien
        </Button>

        <Field label="Farvefilter">
          {({ id }) => (
            <Select
              id={id}
              value={config.colorFilter === null || config.colorFilter === undefined ? 'all' : String(config.colorFilter)}
              options={colorOptions}
              onChange={(val) => updateVinyl({ colorFilter: val === 'all' ? null : Number(val) })}
            />
          )}
        </Field>
      </Section>

      <Section title="Kniv og afpilning" foldKey="foil.knife" defaultOpen={false}>
        <div className="grid-2">
          <NumberField
            label="Afpilningsramme"
            unit="mm"
            min={0}
            max={50}
            step={0.5}
            digits={1}
            value={config.weed}
            onChange={(weed) => updateVinyl({ weed })}
          />
          <NumberField
            label="Overlap ved bane-deling"
            unit="mm"
            min={0}
            max={50}
            step={1}
            digits={1}
            value={config.tileOverlap ?? 10}
            onChange={(tileOverlap) => updateVinyl({ tileOverlap })}
          />
          <NumberField
            label="Knivforskydning"
            unit="mm"
            min={0}
            max={2}
            step={0.05}
            digits={2}
            value={config.bladeOffset ?? 0.25}
            onChange={(bladeOffset) => updateVinyl({ bladeOffset })}
          />
          <NumberField
            label="Overcut"
            unit="mm"
            min={0}
            max={5}
            step={0.05}
            digits={2}
            value={config.overcut}
            onChange={(overcut) => updateVinyl({ overcut })}
          />
        </div>

        <Switch
          checked={Boolean(config.weedingLines)}
          onChange={(weedingLines) => updateVinyl({ weedingLines })}
          label="Vandret hjælpelinje til afpilning"
        />
        <Switch
          checked={Boolean(config.weedingVertical)}
          onChange={(weedingVertical) => updateVinyl({ weedingVertical })}
          label="Lodret hjælpelinje til afpilning"
        />
        <Switch
          checked={config.insideFirst}
          onChange={(insideFirst) => updateVinyl({ insideFirst })}
          label="Skær indvendigt først"
        />
        <Switch
          checked={config.returnToOrigin}
          onChange={(returnToOrigin) => updateVinyl({ returnToOrigin })}
          label="Kør tilbage til start"
        />
      </Section>

      <Section title="Folielager og knivslitage" foldKey="foil.stock" defaultOpen={false}>
        <div className="stack">
          <div className="row spread">
            <span className="muted">Knivslitage</span>
            <span className="num-text">{formatNumber(bladeMeters, 1)} m / 500 m</span>
          </div>
          <div className="progress-track" aria-label="Knivslitage">
            <span className="progress-fill" style={{ transform: `scaleX(${wearPct / 100})` }} />
          </div>
          <Button size="sm" icon={<RotateCcw size={13} />} onClick={resetBlade}>
            Ny kniv isat (nulstil)
          </Button>
        </div>

        <hr />

        <div className="stack">
          <div className="grid-2">
            <Field label="Rullens navn" className="span-all">
              {({ id }) => (
                <TextInput
                  id={id}
                  value={newName}
                  onChange={setNewName}
                  placeholder="Fx Sort Oracal 651"
                />
              )}
            </Field>
            <NumberField
              label="Bredde"
              unit="mm"
              min={10}
              max={config.machineWidth}
              digits={0}
              value={newWidth}
              onChange={setNewWidth}
            />
            <NumberField
              label="Restlængde"
              unit="m"
              min={0.1}
              max={200}
              step={0.5}
              digits={1}
              value={newMeters}
              onChange={setNewMeters}
            />
          </div>
          <Button size="sm" icon={<Plus size={13} />} disabled={!newName.trim()} onClick={addRoll}>
            Tilføj rulle
          </Button>

          {stock.length > 0 && (
            <ul className="list">
              {stock.map((roll) => (
                <li key={roll.id} className="list-row">
                  <div className="list-main">
                    <span className="ellipsis">{roll.name}</span>
                    <small className="num-text">{formatNumber(roll.widthMm, 0)} mm · {formatNumber(roll.meters, 1)} m</small>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      updateVinyl({
                        areaX: Math.min(config.machineWidth, roll.widthMm),
                        foilPreset: FOIL_WIDTH_PRESETS.includes(String(roll.widthMm)) ? String(roll.widthMm) : '',
                        rollLengthCm: Math.round(roll.meters * 100),
                      });
                      notify(`Bruger rullen »${roll.name}«.`);
                    }}
                  >
                    Brug
                  </Button>
                  <IconButton size="sm" variant="danger" label="Slet rulle" onClick={() => removeRoll(roll)}>
                    <Trash2 size={13} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <Section title="Kør opgave">
        <div className="stack">
          <Button
            variant="primary"
            icon={<Eye size={15} />}
            disabled={!activeShapes.length}
            onClick={() => openModal('preview')}
          >
            Forhåndsvis og skær …
          </Button>
          <Button
            icon={<Archive size={15} />}
            busy={saving}
            disabled={!activeShapes.length}
            onClick={() => void handlePark()}
          >
            Parkér til senere
          </Button>
        </div>
      </Section>
    </div>
  );
};
