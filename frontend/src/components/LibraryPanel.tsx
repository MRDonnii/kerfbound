import React, { useRef, useState } from 'react';
import { BookOpen, Check, Download, Plus, Trash2, Upload } from 'lucide-react';
import { LayerMode, MaterialPreset } from '../types';
import { DEFAULT_MATERIALS } from '../layers';
import { uid } from '../geometry';
import { InfoButton } from './HelpModal';

function parseLightBurnClb(xmlText: string): MaterialPreset[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const out: MaterialPreset[] = [];
  doc.querySelectorAll('Material').forEach((matEl) => {
    const material = matEl.getAttribute('name') || 'Materiale';
    matEl.querySelectorAll('Entry').forEach((entryEl) => {
      const thickness = entryEl.getAttribute('Thickness') || '';
      const desc = entryEl.getAttribute('Desc') || 'Standard';
      const cut = entryEl.querySelector('CutSetting');
      if (!cut) return;
      const type = (cut.getAttribute('type') || 'Cut').toLowerCase();
      const mode: LayerMode = type === 'scan' ? 'fill' : type === 'image' ? 'image' : 'line';
      const val = (tag: string, def: number) => {
        const el = cut.querySelector(tag);
        const raw = el?.getAttribute('Value');
        return raw !== null && raw !== undefined ? parseFloat(raw) || def : def;
      };
      // LightBurn stores speed in mm/s -> convert to mm/min
      const speedMmS = val('speed', 10);
      const speed = Math.round(speedMmS > 200 ? speedMmS : speedMmS * 60);
      const power = Math.round(val('maxPower', 50));
      const passes = Math.max(1, Math.round(val('numPasses', 1)));
      const lineInterval = val('interval', 0.15);
      const airAssist = val('airAssist', 1) !== 0;
      out.push({
        id: uid(),
        material,
        thickness: thickness ? `${thickness} mm` : 'Standard',
        operation: desc,
        mode,
        speed,
        power,
        passes,
        lineInterval,
        airAssist,
      });
    });
  });
  return out;
}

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

interface Props {
  materials: MaterialPreset[];
  activeLayerCode: string;
  onApply: (preset: MaterialPreset) => void;
  onSaveMaterials: (next: MaterialPreset[]) => void;
  onOpenHelp: (topicId: string) => void;
}

export const LibraryPanel: React.FC<Props> = ({
  materials,
  activeLayerCode,
  onApply,
  onSaveMaterials,
  onOpenHelp,
}) => {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const clbInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Omit<MaterialPreset, 'id'>>({
    material: '',
    thickness: '3 mm',
    operation: 'Skæring',
    mode: 'line',
    speed: 350,
    power: 85,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  });

  const filtered = materials.filter((m) =>
    `${m.material} ${m.thickness} ${m.operation}`.toLowerCase().includes(query.toLowerCase())
  );

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.material.trim()) return;
    const next = [...materials, { ...draft, id: uid() }];
    onSaveMaterials(next);
    setAdding(false);
    setDraft({ ...draft, material: '' });
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          <span className="row">
            <BookOpen size={13} /> Materialebibliotek
            <InfoButton topicId="material-library" onOpenHelp={onOpenHelp} />
          </span>
          <div className="row">
            <button
              className="btn btn-icon btn-ghost"
              onClick={() => clbInputRef.current?.click()}
              title="Importér LightBurn .clb bibliotek"
            >
              <Upload size={12} />
            </button>
            <button
              className="btn btn-icon btn-ghost"
              onClick={() => {
                const blob = new Blob([exportLightBurnClb(materials)], { type: 'application/xml' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'kerfbound-materials.clb';
                a.click();
                URL.revokeObjectURL(a.href);
              }}
              title="Eksportér som LightBurn .clb"
            >
              <Download size={12} />
            </button>
            <button
              className="btn btn-ghost"
              style={{ padding: '2px 6px', fontSize: 10.5 }}
              onClick={() => {
                const existing = new Set(materials.map((m) => `${m.material}|${m.thickness}|${m.operation}`));
                const extras = DEFAULT_MATERIALS.filter(
                  (m) => !existing.has(`${m.material}|${m.thickness}|${m.operation}`)
                );
                if (extras.length > 0) {
                  onSaveMaterials([...materials, ...extras]);
                }
              }}
              title="Tilføj standard LaserGRBL/LightBurn materialeprofiler der mangler"
            >
              +Pakke
            </button>
            <button className="btn btn-primary" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => setAdding(!adding)}>
              <Plus size={12} /> Ny
            </button>
          </div>
          <input
            ref={clbInputRef}
            type="file"
            accept=".clb,.xml"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const imported = parseLightBurnClb(await f.text());
              if (imported.length > 0) {
                onSaveMaterials([...materials, ...imported]);
              }
              e.target.value = '';
            }}
          />
        </div>

        <input
          type="text"
          placeholder="Søg i materialer (fx krydsfiner, akryl, skifer)…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: '6px 8px',
            color: 'var(--text)',
            fontSize: 12,
          }}
        />

        {adding && (
          <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
            <div className="form-grid">
              <div className="field">
                <label>Materiale</label>
                <input required value={draft.material} onChange={(e) => setDraft({ ...draft, material: e.target.value })} placeholder="Fx Eg" />
              </div>
              <div className="field">
                <label>Tykkelse</label>
                <input value={draft.thickness} onChange={(e) => setDraft({ ...draft, thickness: e.target.value })} />
              </div>
              <div className="field">
                <label>Operation</label>
                <input value={draft.operation} onChange={(e) => setDraft({ ...draft, operation: e.target.value })} />
              </div>
              <div className="field">
                <label>Tilstand</label>
                <select value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as LayerMode })}>
                  <option value="line">Line</option>
                  <option value="fill">Fill</option>
                  <option value="image">Image</option>
                </select>
              </div>
              <div className="field">
                <label>Hastighed (mm/min)</label>
                <input type="number" value={draft.speed} onChange={(e) => setDraft({ ...draft, speed: Number(e.target.value) || 300 })} />
              </div>
              <div className="field">
                <label>Effekt (%)</label>
                <input type="number" value={draft.power} onChange={(e) => setDraft({ ...draft, power: Number(e.target.value) || 50 })} />
              </div>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setAdding(false)}>Annuller</button>
              <button type="submit" className="btn btn-primary">Gem på Pi</button>
            </div>
          </form>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {filtered.map((m) => (
            <div
              key={m.id}
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div className="row-between">
                <strong style={{ fontSize: 12 }}>
                  {m.material} · {m.thickness}
                </strong>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{m.operation}</span>
              </div>
              <div className="row-between" style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                <span>{m.mode.toUpperCase()} · {m.speed} mm/min · {m.power}% · {m.passes}×</span>
                <div className="row">
                  <button
                    className="btn"
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    onClick={() => onApply(m)}
                    title={`Anvend på lag ${activeLayerCode}`}
                  >
                    <Check size={11} /> {activeLayerCode}
                  </button>
                  <button
                    className="btn btn-icon btn-ghost"
                    style={{ width: 22, height: 22 }}
                    onClick={() => onSaveMaterials(materials.filter((x) => x.id !== m.id))}
                    title="Slet profil"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
};
