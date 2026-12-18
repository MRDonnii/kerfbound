import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface Props {
  onClose: () => void;
}

const GROUPS = [
  {
    title: 'Værktøjer',
    items: [
      ['V', 'Vælg & transformér'],
      ['N', 'Redigér noder (punkter)'],
      ['R', 'Rektangel (Shift = kvadrat)'],
      ['E', 'Ellipse (Shift = cirkel)'],
      ['P', 'Polygon'],
      ['L', 'Linje'],
      ['K', 'Polylinje-pen (Enter/Dobbeltklik afslutter)'],
      ['T', 'Tekst'],
      ['M', 'Måleværktøj (mm)'],
      ['G', 'Click-to-Move (flyt laserhoved til klik)'],
    ],
  },
  {
    title: 'Redigering & Node-editor',
    items: [
      ['Ctrl + Z', 'Fortryd'],
      ['Ctrl + Y', 'Gentag'],
      ['Ctrl + D', 'Duplikér valgte'],
      ['Ctrl + G', 'Gruppér valgte'],
      ['Ctrl + Shift + G', 'Opløs gruppe'],
      ['Ctrl + A', 'Markér alle objekter'],
      ['Del / Backspace', 'Slet valgte objekter'],
      ['Piletaster', 'Flyt 1 mm (Shift = 10 mm)'],
      ['I (i Node-editor)', 'Indsæt midtpunkt efter valgt node'],
      ['D (i Node-editor)', 'Slet valgt node'],
    ],
  },
  {
    title: 'Navigation & Hjælp',
    items: [
      ['Scrollhjul', 'Zoom ind/ud mod markør'],
      ['Space + træk', 'Panorér arbejdsfladen'],
      ['Klik på lineal', 'Placér hjælpelinje (dobbeltklik rydder)'],
      ['Højreklik', 'Kontekstmenu (skær, gravér, offset, boolean)'],
      ['F1', 'Åbn søgbar Hjælp & Guide'],
      ['?', 'Åbn denne genvejs-oversigt'],
    ],
  },
];

export const ShortcutsModal: React.FC<Props> = ({ onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(760px, 95vw)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="row">
            <Keyboard size={16} color="var(--accent)" />
            Tastaturgenveje · Kerfbound Studio
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div
          className="modal-body"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          {GROUPS.map((g) => (
            <div key={g.title} className="card">
              <div className="card-title">
                <span>{g.title}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {g.items.map(([key, desc]) => (
                  <div
                    key={key}
                    className="row-between"
                    style={{ fontSize: 12, gap: 8 }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>{desc}</span>
                    <code
                      style={{
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border-strong)',
                        borderRadius: 4,
                        padding: '1px 6px',
                        fontSize: 10.5,
                        color: 'var(--text)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {key}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
