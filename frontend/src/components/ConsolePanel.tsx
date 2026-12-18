import React, { useState } from 'react';
import { Send, Trash2 } from 'lucide-react';
import { InfoButton } from './HelpModal';

export interface ConsoleEntry {
  dir: 'tx' | 'rx' | 'err';
  text: string;
}

interface Props {
  log: ConsoleEntry[];
  onSend: (command: string) => void;
  onClear: () => void;
  onOpenHelp: (topicId: string) => void;
}

const QUICK_CMDS = ['?', '$$', '$G', '$#', '$X', '$H', 'G92 X0 Y0'];

export const ConsolePanel: React.FC<Props> = ({ log, onSend, onClear, onOpenHelp }) => {
  const [input, setInput] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    onSend(input.trim());
    setInput('');
  };

  return (
    <div className="card">
      <div className="card-title">
        <span className="row">
          GRBL Konsol
          <InfoButton topicId="grbl-console" onOpenHelp={onOpenHelp} />
        </span>
        <button className="btn btn-ghost btn-icon" onClick={onClear} title="Ryd konsol">
          <Trash2 size={13} />
        </button>
      </div>

      <div className="row" style={{ flexWrap: 'wrap' }}>
        {QUICK_CMDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            className="btn"
            style={{ padding: '3px 7px', fontFamily: 'var(--font-mono)', fontSize: 11 }}
            onClick={() => onSend(cmd)}
          >
            {cmd}
          </button>
        ))}
      </div>

      <div className="console-log">
        {log.length === 0 ? (
          <div style={{ color: 'var(--text-dim)' }}>Ingen kommandoer sendt endnu…</div>
        ) : (
          log.map((entry, idx) => (
            <div
              key={idx}
              className={
                entry.dir === 'tx'
                  ? 'console-line-tx'
                  : entry.dir === 'err'
                  ? 'console-line-err'
                  : 'console-line-rx'
              }
            >
              {entry.dir === 'tx' ? '> ' : entry.dir === 'err' ? '! ' : ''}
              {entry.text}
            </div>
          ))
        )}
      </div>

      <form className="row" onSubmit={submit}>
        <input
          type="text"
          placeholder="Skriv GRBL-kommando (fx G0 X10 Y10)…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          style={{
            flex: 1,
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: '6px 8px',
            color: 'var(--text)',
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
          }}
        />
        <button type="submit" className="btn btn-primary">
          <Send size={13} />
        </button>
      </form>
    </div>
  );
};
