import React from 'react';
import {
  Circle,
  Eye,
  EyeOff,
  Hexagon,
  Image as ImageIcon,
  Layers,
  Lock,
  Minus,
  Spline,
  Square,
  Trash2,
  Type,
  Unlock,
} from 'lucide-react';
import { CadShape, LayerConfig, MachineMode } from '../types';
import { getShapeBounds } from '../geometry';

interface Props {
  mode: MachineMode;
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  selectedIds: string[];
  onSelectIds: (ids: string[]) => void;
  onUpdateShape: (id: string, patch: Partial<CadShape>) => void;
  onDeleteShape: (id: string) => void;
  projectNotes?: string;
  onChangeProjectNotes?: (notes: string) => void;
}

function shapeIcon(kind: CadShape['kind']) {
  switch (kind) {
    case 'rect': return <Square size={12} />;
    case 'ellipse': return <Circle size={12} />;
    case 'polygon': return <Hexagon size={12} />;
    case 'line': return <Minus size={12} />;
    case 'path': return <Spline size={12} />;
    case 'text': return <Type size={12} />;
    case 'image': return <ImageIcon size={12} />;
  }
}

export const OutlinerPanel: React.FC<Props> = ({
  mode,
  shapes,
  layers,
  selectedIds,
  onSelectIds,
  onUpdateShape,
  onDeleteShape,
  projectNotes = '',
  onChangeProjectNotes,
}) => {
  return (
    <div className="card">
      <div className="card-title">
        <span className="row"><Layers size={12} /> Objektliste (Outliner)</span>
        <span>{shapes.length} stk</span>
      </div>

      {shapes.length === 0 ? (
        <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>
          Arbejdsfladen er tom. Tegn eller træk filer ind på canvas.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {[...shapes].reverse().map((s) => {
            const isSel = selectedIds.includes(s.id);
            const b = getShapeBounds(s);
            const color = mode === 'vinyl' ? '#38bdf8' : layers[s.layerId]?.color || '#f8fafc';
            return (
              <div
                key={s.id}
                className={`layer-row ${isSel ? 'selected' : ''}`}
                style={{
                  gridTemplateColumns: '16px 1fr 52px 20px 20px 20px',
                  opacity: s.hidden ? 0.45 : 1,
                }}
                onClick={(e) => {
                  if (e.shiftKey) {
                    onSelectIds(
                      isSel ? selectedIds.filter((id) => id !== s.id) : [...selectedIds, s.id]
                    );
                  } else {
                    onSelectIds([s.id]);
                  }
                }}
                onDoubleClick={() => {
                  const next = window.prompt('Omdøb objekt:', s.name);
                  if (next && next.trim()) onUpdateShape(s.id, { name: next.trim() });
                }}
                title="Klik for at vælge · Dobbeltklik for at omdøbe"
              >
                <span style={{ color, display: 'flex', alignItems: 'center' }}>
                  {shapeIcon(s.kind)}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.name}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-dim)', textAlign: 'right' }}>
                  {Math.round(b.width)}×{Math.round(b.height)}
                </span>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 19, height: 19 }}
                  title={s.locked ? 'Lås op' : 'Lås objekt (kan ikke flyttes)'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateShape(s.id, { locked: !s.locked });
                  }}
                >
                  {s.locked ? <Lock size={11} color="#facc15" /> : <Unlock size={11} color="#5c6b82" />}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 19, height: 19 }}
                  title={s.hidden ? 'Vis objekt' : 'Skjul objekt'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateShape(s.id, { hidden: !s.hidden });
                  }}
                >
                  {s.hidden ? <EyeOff size={11} color="#5c6b82" /> : <Eye size={11} />}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  style={{ width: 19, height: 19, color: '#f87171' }}
                  title="Slet objekt"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteShape(s.id);
                  }}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {onChangeProjectNotes && (
        <div style={{ marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
            Projekt-noter (gemmes i .kerfbound-filen)
          </div>
          <textarea
            rows={2}
            value={projectNotes}
            onChange={(e) => onChangeProjectNotes(e.target.value)}
            placeholder="Fx: Husk malertape, fokus -1 mm, 60° kniv..."
            style={{
              width: '100%',
              resize: 'vertical',
              boxSizing: 'border-box',
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              borderRadius: 6,
              padding: '5px 7px',
              fontSize: 11.5,
              fontFamily: 'inherit',
            }}
          />
        </div>
      )}
    </div>
  );
};
