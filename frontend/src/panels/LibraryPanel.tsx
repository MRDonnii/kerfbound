import { useMemo, useState } from 'react';
import { Check, Download, Plus, Trash2, Upload } from 'lucide-react';
import { api } from '../api';
import { uid } from '../geometry';
import { parseClb } from '../importers';
import { DEFAULT_MATERIALS } from '../layers';
import { updateLayer, useWork } from '../state/doc';
import { chooseFiles, download } from '../state/files';
import { machine, useMachine } from '../state/machine';
import { notify, notifyError } from '../state/ui';
import { LayerMode, MaterialPreset } from '../types';
import {
  Button,
  Empty,
  Field,
  formatNumber,
  IconButton,
  NumberField,
  Section,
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

function exportLightBurnClb(materials: MaterialPreset[]): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const entries = materials
    .map((m) => {
      const type = m.mode === 'fill' || m.mode === 'offset-fill' ? 'Scan' : m.mode === 'image' ? 'Image' : 'Cut';
      const speedMmS = (m.speed / 60).toFixed(2);
      return `  <Material name="${esc(m.material)}">
    <Entry Thickness="${esc(m.thickness.replace(/\s*mm/i, ''))}" Desc="${esc(m.operation)}">
      <CutSetting type="${type}">
        <speed Value="${speedMmS}"/>
        <maxPower Value="${m.power}"/>
        <numPasses Value="${m.passes}"/>
        <interval Value="${m.lineInterval}"/>
        <airAssist Value="${m.airAssist ? 1 : 0}"/>
      </CutSetting>
    </Entry>
  </Material>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<LightBurnLibrary>\n${entries}\n</LightBurnLibrary>\n`;
}

const EMPTY_DRAFT: Omit<MaterialPreset, 'id'> = {
  material: '',
  thickness: '3 mm',
  operation: 'Gennemskæring',
  mode: 'line',
  speed: 350,
  power: 85,
  passes: 1,
  lineInterval: 0.15,
  airAssist: true,
};

export const LibraryPanel = () => {
  const materials = useMachine((s) => s.materials);
  const { activeLayer, layerCode } = useWork((w) => ({
    activeLayer: w.activeLayer,
    layerCode: w.layers[w.activeLayer]?.code ?? 'C00',
  }));
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Omit<MaterialPreset, 'id'>>(EMPTY_DRAFT);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? materials.filter((m) => `${m.material} ${m.thickness} ${m.operation}`.toLowerCase().includes(q))
      : materials;
    const map = new Map<string, MaterialPreset[]>();
    for (const m of filtered) {
      const key = m.material.trim() || 'Andet';
      const list = map.get(key) ?? [];
      list.push(m);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], 'da'));
  }, [materials, query]);

  const persist = async (next: MaterialPreset[], doneMsg?: string) => {
    setSaving(true);
    try {
      await api.saveMaterials(next);
      machine.set({ materials: next });
      if (doneMsg) notify(doneMsg);
      return true;
    } catch (err) {
      notifyError(err);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const applyToLayer = (preset: MaterialPreset) => {
    updateLayer(activeLayer, {
      name: `${preset.material} ${preset.thickness}`.trim(),
      mode: preset.mode,
      speed: preset.speed,
      power: preset.power,
      passes: preset.passes,
      lineInterval: preset.lineInterval,
      airAssist: preset.airAssist,
    });
    notify(`»${preset.material}« lagt på ${layerCode}.`);
  };

  const deleteMaterial = async (preset: MaterialPreset) => {
    const prev = materials;
    const next = prev.filter((m) => m.id !== preset.id);
    const ok = await persist(next);
    if (ok) {
      notify(`»${preset.material}« er slettet.`, 'info', {
        label: 'Fortryd',
        run: () => {
          void persist(prev, `»${preset.material}« er lagt tilbage.`);
        },
      });
    }
  };

  const loadDefaults = () => {
    const seen = new Set(materials.map((m) => `${m.material}|${m.thickness}|${m.operation}`.toLowerCase()));
    const extras = DEFAULT_MATERIALS.filter(
      (m) => !seen.has(`${m.material}|${m.thickness}|${m.operation}`.toLowerCase())
    );
    if (!extras.length) {
      notify('Alle standardmaterialer ligger der allerede.', 'info');
      return;
    }
    void persist([...materials, ...extras], `${extras.length} standardmaterialer er tilføjet.`);
  };

  const importClb = () => {
    chooseFiles(
      '.clb,.xml',
      async (files) => {
        const file = files[0];
        if (!file) return;
        try {
          const parsed = parseClb(await file.text());
          await persist([...materials, ...parsed], `${parsed.length} materialer importeret fra ${file.name}.`);
        } catch (err) {
          notifyError(err);
        }
      },
      false
    );
  };

  const addMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.material.trim()) return;
    const ok = await persist([...materials, { ...draft, material: draft.material.trim(), id: uid() }], 'Materialet er gemt på Pi’en.');
    if (ok) setDraft(EMPTY_DRAFT);
  };

  return (
    <div className="panel-stack">
      <Section title="Materialer">
        <TextInput
          value={query}
          onChange={setQuery}
          placeholder="Søg efter materiale, fx birk eller akryl …"
          aria-label="Søg i materialer"
        />

        {grouped.length === 0 ? (
          <Empty
            title="Ingen materialer fundet"
            action={
              query ? (
                <Button onClick={() => setQuery('')}>Ryd søgning</Button>
              ) : (
                <Button onClick={loadDefaults}>Indlæs standardmaterialer</Button>
              )
            }
          >
            {query ? 'Prøv et andet søgeord.' : 'Indlæs standardmaterialer eller tilføj dit eget nedenfor.'}
          </Empty>
        ) : (
          <div>
            {grouped.map(([groupName, items]) => (
              <div key={groupName} className="lib-group">
                <div className="lib-group-title">{groupName}</div>
                {items.map((m) => (
                  <div key={m.id} className="lib-row">
                    <div className="row spread">
                      <strong>{m.thickness || 'Standard'}</strong>
                      <span className="muted">{m.operation}</span>
                    </div>
                    <div className="row spread">
                      <small className="num-text">
                        {MODE_SHORT[m.mode]} · {formatNumber(m.speed, 0)} mm/min · {formatNumber(m.power, 0)} % · {m.passes}×
                      </small>
                      <div className="row">
                        <Button size="sm" icon={<Check size={13} />} onClick={() => applyToLayer(m)}>
                          Brug på {layerCode}
                        </Button>
                        <IconButton
                          size="sm"
                          variant="danger"
                          label={`Slet ${m.material}`}
                          disabled={saving}
                          onClick={() => void deleteMaterial(m)}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Tilføj nyt materiale" foldKey="library.add" defaultOpen={false}>
        <form className="stack" onSubmit={(e) => void addMaterial(e)}>
          <div className="grid-2">
            <Field label="Materiale">
              {({ id }) => (
                <TextInput
                  id={id}
                  required
                  value={draft.material}
                  onChange={(material) => setDraft({ ...draft, material })}
                  placeholder="Fx Eg"
                />
              )}
            </Field>
            <Field label="Tykkelse">
              {({ id }) => (
                <TextInput
                  id={id}
                  value={draft.thickness}
                  onChange={(thickness) => setDraft({ ...draft, thickness })}
                  placeholder="3 mm"
                />
              )}
            </Field>
            <Field label="Operation">
              {({ id }) => (
                <TextInput
                  id={id}
                  value={draft.operation}
                  onChange={(operation) => setDraft({ ...draft, operation })}
                />
              )}
            </Field>
            <Field label="Tilstand">
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.mode}
                  options={MODE_OPTIONS}
                  onChange={(mode) => setDraft({ ...draft, mode })}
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
              value={draft.speed}
              onChange={(speed) => setDraft({ ...draft, speed })}
            />
            <NumberField
              label="Styrke"
              unit="%"
              min={0}
              max={100}
              digits={0}
              value={draft.power}
              onChange={(power) => setDraft({ ...draft, power })}
            />
            <NumberField
              label="Gennemløb"
              min={1}
              max={50}
              digits={0}
              value={draft.passes}
              onChange={(passes) => setDraft({ ...draft, passes })}
            />
            <NumberField
              label="Linjeafstand"
              unit="mm"
              min={0.04}
              max={5}
              step={0.02}
              digits={2}
              value={draft.lineInterval}
              onChange={(lineInterval) => setDraft({ ...draft, lineInterval })}
            />
          </div>
          <Switch
            checked={draft.airAssist}
            onChange={(airAssist) => setDraft({ ...draft, airAssist })}
            label="Luft (M8)"
          />
          <Button type="submit" variant="primary" icon={<Plus size={15} />} busy={saving} disabled={!draft.material.trim()}>
            Gem materiale
          </Button>
        </form>
      </Section>

      <Section title="Bibliotekfiler" foldKey="library.files" defaultOpen={false}>
        <div className="stack">
          <Button icon={<Plus size={15} />} busy={saving} onClick={loadDefaults}>
            Indlæs standardmaterialer
          </Button>
          <div className="grid-2">
            <Button icon={<Upload size={15} />} disabled={saving} onClick={importClb}>
              Importér .clb
            </Button>
            <Button
              icon={<Download size={15} />}
              disabled={!materials.length}
              onClick={() => download('kerfbound-materialer.clb', exportLightBurnClb(materials), 'application/xml')}
            >
              Hent som .clb
            </Button>
          </div>
        </div>
      </Section>
    </div>
  );
};
