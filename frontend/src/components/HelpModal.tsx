import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, HelpCircle, Info, Lightbulb, Search, X } from 'lucide-react';
import { HELP_CATEGORIES, HELP_TOPICS, HelpCategory } from '../helpData';

export const InfoButton: React.FC<{
  topicId: string;
  onOpenHelp: (topicId: string) => void;
  title?: string;
}> = ({ topicId, onOpenHelp, title = 'Vis guide & hjælp for denne funktion' }) => (
  <button
    type="button"
    className="btn btn-icon btn-ghost"
    style={{ width: 22, height: 22, color: 'var(--text-muted)' }}
    title={title}
    onClick={(e) => {
      e.stopPropagation();
      onOpenHelp(topicId);
    }}
  >
    <Info size={13} />
  </button>
);

interface Props {
  initialTopicId: string | null;
  onClose: () => void;
}

export const HelpModal: React.FC<Props> = ({ initialTopicId, onClose }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HelpCategory | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string>(initialTopicId || HELP_TOPICS[0].id);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialTopicId) {
      setSelectedId(initialTopicId);
    } else {
      searchRef.current?.focus();
    }
  }, [initialTopicId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HELP_TOPICS.filter((t) => {
      if (category !== 'all' && t.category !== category) return false;
      if (!q) return true;
      const hay = `${t.title} ${t.summary} ${t.whatItDoes} ${t.keywords.join(' ')} ${t.steps.join(' ')}`.toLowerCase();
      return q.split(/\s+/).every((word) => hay.includes(word));
    });
  }, [query, category]);

  const activeTopic =
    filtered.find((t) => t.id === selectedId) ||
    HELP_TOPICS.find((t) => t.id === selectedId) ||
    filtered[0] ||
    null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(960px, 96vw)', height: 'min(680px, 88vh)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="row">
            <HelpCircle size={17} color="var(--accent)" />
            Kerfbound Guide &amp; Hjælp
          </span>
          <div className="row">
            <span style={{ fontSize: 11, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}>
              F1 åbner · Esc lukker
            </span>
            <button className="btn btn-icon btn-ghost" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          style={{
            flex: '0 0 auto',
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
            background: '#11161f',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search
              size={15}
              color="var(--text-muted)"
              style={{ position: 'absolute', left: 10, pointerEvents: 'none' }}
            />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Søg efter funktion, opsætning eller fejl (fx overscan, kerf, fast ip, dither, htv, box maker)…"
              style={{
                width: '100%',
                background: 'var(--bg-input)',
                border: '1px solid var(--border-strong)',
                borderRadius: 7,
                padding: '8px 12px 8px 32px',
                color: 'var(--text)',
                fontSize: 13,
                outline: 'none',
              }}
            />
            {query && (
              <button
                className="btn btn-icon btn-ghost"
                style={{ position: 'absolute', right: 4 }}
                onClick={() => setQuery('')}
                title="Ryd søgning"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
            {HELP_CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`btn ${category === c.id ? 'btn-active' : ''}`}
                style={{ padding: '3px 9px', fontSize: 11 }}
                onClick={() => setCategory(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          {/* Topic list */}
          <div
            style={{
              flex: '0 0 290px',
              borderRight: '1px solid var(--border)',
              overflowY: 'auto',
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            {filtered.length === 0 ? (
              <div style={{ padding: 12, color: 'var(--text-dim)', fontSize: 12 }}>
                Ingen hjælpeemner matchede “{query}”. Prøv et andet søgeord.
              </div>
            ) : (
              filtered.map((t) => {
                const isSel = activeTopic?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    style={{
                      flex: '0 0 auto',
                      textAlign: 'left',
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: `1px solid ${isSel ? 'var(--accent)' : 'transparent'}`,
                      background: isSel ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <strong style={{ fontSize: 12 }}>{t.title}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        lineHeight: 1.35,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {t.summary}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Topic detail */}
          <div
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              overflowY: 'auto',
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              userSelect: 'text',
            }}
          >
            {activeTopic ? (
              <>
                <div>
                  <h2 style={{ margin: '0 0 6px 0', fontSize: 18, color: 'var(--text)' }}>
                    {activeTopic.title}
                  </h2>
                  <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.5 }}>
                    {activeTopic.summary}
                  </p>
                </div>

                <div className="card">
                  <div className="card-title">
                    <span className="row"><BookOpen size={12} /> Hvad gør det?</span>
                  </div>
                  <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>{activeTopic.whatItDoes}</p>
                </div>

                <div className="card">
                  <div className="card-title">
                    <span>Sådan bruger du det (trin for trin)</span>
                  </div>
                  <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 7, fontSize: 13, lineHeight: 1.5 }}>
                    {activeTopic.steps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                </div>

                {activeTopic.tips && activeTopic.tips.length > 0 && (
                  <div className="card" style={{ borderColor: 'rgba(234, 179, 8, 0.4)' }}>
                    <div className="card-title" style={{ color: '#facc15' }}>
                      <span className="row"><Lightbulb size={12} /> Tips &amp; Gode råd</span>
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text)' }}>
                      {activeTopic.tips.map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: 'var(--text-dim)' }}>Vælg et emne til venstre.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
