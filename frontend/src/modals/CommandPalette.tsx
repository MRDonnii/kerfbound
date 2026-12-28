import { useEffect, useMemo, useRef, useState } from 'react';
import { Command, commands, isAvailable, keyLabel, whyNot } from '../state/commands';
import { doc } from '../state/doc';
import { cx, Modal, TextInput } from '../ui';

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export const CommandPalette = ({ onClose }: { onClose: () => void }) => {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => {
    const { mode } = doc.get();
    const words = fold(query).split(/\s+/).filter(Boolean);
    return (Object.entries(commands) as [string, Command][])
      .filter(([id, c]) => id !== 'search' && (!c.mode || c.mode === mode))
      .filter(([, c]) => { const text = fold(`${c.label} ${c.group} ${c.words ?? ''}`); return words.every((w) => text.includes(w)); })
      // Det, hvis navn begynder med ordet, og som kan bruges lige nu, står øverst.
      .sort(([, x], [, y]) => rank(y, words[0]) - rank(x, words[0]));
  }, [query]);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const choose = (c?: Command) => {
    if (!c || !isAvailable(c)) return;
    onClose();
    void c.run();
  };
  return (
    <Modal title="Søg efter en funktion" size="md" steady onClose={onClose}>
      <div className="stack">
        <TextInput
          autoFocus value={query} placeholder="Fx centrér, QR, offset" role="combobox" aria-expanded aria-controls="command-hits"
          aria-activedescendant={hits[at] ? `command-${hits[at][0]}` : undefined} aria-label="Søg"
          onChange={(v) => { setQuery(v); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (hits.length) setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(hits[at]?.[1]);
            }
          }}
        />
        <ul className="list" id="command-hits" role="listbox" ref={list}>
          {hits.map(([id, c], i) => (
            <li
              key={id} id={`command-${id}`} role="option" aria-selected={i === at} aria-disabled={!isAvailable(c)}
              className={cx('list-row', 'command-row', i === at && 'is-selected', !isAvailable(c) && 'muted')}
              onPointerMove={() => setAt(i)} onClick={() => choose(c)}
            >
              {c.icon}
              <span className="grow">{c.label}{whyNot(c) && <small> · {whyNot(c)}</small>}</span>
              {c.keys && <kbd>{keyLabel(c.keys)}</kbd>}
            </li>
          ))}
        </ul>
        {!hits.length && <p className="muted">Der er ingen funktion, der hedder »{query}«.</p>}
      </div>
    </Modal>
  );
};

const rank = (c: Command, word?: string) => (isAvailable(c) ? 1 : 0) + (word && fold(c.label).startsWith(word) ? 4 : word && fold(c.label).includes(word) ? 2 : 0);
