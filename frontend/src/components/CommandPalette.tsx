import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

interface Props {
  items: CommandItem[];
  onClose: () => void;
}

export const CommandPalette: React.FC<Props> = ({ items, onClose }) => {
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.group.toLowerCase().includes(q) ||
        (i.hint ?? '').toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ alignItems: 'flex-start', paddingTop: 90 }}>
      <div
        className="modal-card"
        style={{ maxWidth: 540, width: '92vw', overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
          <Search size={15} opacity={0.7} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((v) => Math.min(filtered.length - 1, v + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((v) => Math.max(0, v - 1));
              } else if (e.key === 'Enter' && filtered[idx]) {
                e.preventDefault();
                filtered[idx].run();
                onClose();
              }
            }}
            placeholder="Søg handling, generator, maskine, AI..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text)',
              fontSize: 13.5,
            }}
          />
          <button className="btn btn-icon btn-ghost" onClick={onClose} title="Luk (Esc)">
            <X size={15} />
          </button>
        </div>
        <div style={{ maxHeight: 360, overflowY: 'auto', padding: 6 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 14, fontSize: 12, opacity: 0.7 }}>Ingen resultater.</div>
          ) : (
            filtered.map((item, i) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.run();
                  onClose();
                }}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: 6,
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: 'var(--text)',
                  background: i === idx ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                }}
                onMouseEnter={() => setIdx(i)}
              >
                <span style={{ fontSize: 12.5 }}>
                  <span style={{ opacity: 0.55, marginRight: 8, fontSize: 10.5 }}>{item.group}</span>
                  {item.label}
                </span>
                {item.hint && <span style={{ fontSize: 10.5, opacity: 0.55 }}>{item.hint}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
