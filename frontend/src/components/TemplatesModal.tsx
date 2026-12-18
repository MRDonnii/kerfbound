import React from 'react';
import { FilePlus, Sparkles, X } from 'lucide-react';
import { CadShape, MachineMode } from '../types';
import { uid } from '../geometry';

interface TemplateDef {
  id: string;
  name: string;
  desc: string;
  build: (mode: MachineMode) => CadShape[];
}

const TEMPLATES: TemplateDef[] = [
  {
    id: 'empty',
    name: 'Tom arbejdsflade',
    desc: 'Start helt fra bunden uden objekter.',
    build: () => [],
  },
  {
    id: 'keychain',
    name: 'Nøglering (60 × 24 mm)',
    desc: 'Afrundet ramme med 5 mm ophængshul og graveret navn.',
    build: (mode) => [
      {
        id: uid(),
        name: 'Nøglering · Ramme',
        kind: 'rect',
        layerId: 0,
        rotation: 0,
        x: 40,
        y: 40,
        width: 60,
        height: 24,
        cornerRadius: 12,
      },
      {
        id: uid(),
        name: 'Nøglering · Hul',
        kind: 'ellipse',
        layerId: 0,
        rotation: 0,
        cx: 48,
        cy: 52,
        rx: 2.5,
        ry: 2.5,
      },
      {
        id: uid(),
        name: 'Nøglering · Tekst',
        kind: 'text',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        x: 56,
        y: 46,
        text: 'NAVN',
        fontSize: 11,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      },
    ],
  },
  {
    id: 'coaster',
    name: 'Bordskåner (Ø100 mm)',
    desc: 'Rund skabelon med indre pyntecirkel og tekst.',
    build: (mode) => [
      {
        id: uid(),
        name: 'Bordskåner · Yderkant',
        kind: 'ellipse',
        layerId: 0,
        rotation: 0,
        cx: 90,
        cy: 90,
        rx: 50,
        ry: 50,
      },
      {
        id: uid(),
        name: 'Bordskåner · Ring',
        kind: 'ellipse',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        cx: 90,
        cy: 90,
        rx: 43,
        ry: 43,
      },
      {
        id: uid(),
        name: 'Bordskåner · Tekst',
        kind: 'text',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        x: 62,
        y: 83,
        text: 'HJEMME',
        fontSize: 13,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      },
    ],
  },
  {
    id: 'nameplate',
    name: 'Navneskilt (100 × 35 mm)',
    desc: 'Klassisk skilt med to skruehuller og centertekst.',
    build: (mode) => [
      {
        id: uid(),
        name: 'Skilt · Ramme',
        kind: 'rect',
        layerId: 0,
        rotation: 0,
        x: 40,
        y: 40,
        width: 100,
        height: 35,
        cornerRadius: 4,
      },
      {
        id: uid(),
        name: 'Skruehul V',
        kind: 'ellipse',
        layerId: 0,
        rotation: 0,
        cx: 48,
        cy: 57.5,
        rx: 2,
        ry: 2,
      },
      {
        id: uid(),
        name: 'Skruehul H',
        kind: 'ellipse',
        layerId: 0,
        rotation: 0,
        cx: 132,
        cy: 57.5,
        rx: 2,
        ry: 2,
      },
      {
        id: uid(),
        name: 'Skilt · Tekst',
        kind: 'text',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        x: 59,
        y: 50,
        text: 'VÆRKSTED',
        fontSize: 14,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      },
    ],
  },
  {
    id: 'doorsign',
    name: 'Dørskilt (200 × 80 mm)',
    desc: 'Stort skilt med dobbeltramme og tydelig overskrift.',
    build: (mode) => [
      {
        id: uid(),
        name: 'Dørskilt · Yderkant',
        kind: 'rect',
        layerId: 0,
        rotation: 0,
        x: 30,
        y: 30,
        width: 200,
        height: 80,
        cornerRadius: 8,
      },
      {
        id: uid(),
        name: 'Dørskilt · Inderramme',
        kind: 'rect',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        x: 36,
        y: 36,
        width: 188,
        height: 68,
        cornerRadius: 5,
      },
      {
        id: uid(),
        name: 'Dørskilt · Tekst',
        kind: 'text',
        layerId: mode === 'laser' ? 1 : 0,
        rotation: 0,
        x: 68,
        y: 58,
        text: 'VELKOMMEN',
        fontSize: 22,
        fontFamily: 'sans-serif',
        letterSpacing: 0,
      },
    ],
  },
];

interface Props {
  mode: MachineMode;
  onSelect: (name: string, shapes: CadShape[]) => void;
  onClose: () => void;
}

export const TemplatesModal: React.FC<Props> = ({ mode, onSelect, onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(560px, 95vw)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="row">
            <FilePlus size={16} color="var(--accent)" />
            Nyt projekt · Vælg skabelon
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              className="btn"
              style={{
                justifyContent: 'flex-start',
                textAlign: 'left',
                padding: '10px 12px',
                height: 'auto',
                gap: 10,
              }}
              onClick={() => {
                onSelect(t.id === 'empty' ? 'Unavngivet projekt' : t.name, t.build(mode));
                onClose();
              }}
            >
              <Sparkles size={16} color={t.id === 'empty' ? 'var(--text-muted)' : 'var(--accent)'} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <strong style={{ fontSize: 13 }}>{t.name}</strong>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
                  {t.desc}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
