import React, { useEffect, useMemo, useState } from 'react';
import { HELP_CATEGORIES, HELP_TOPICS, HelpCategory } from '../helpData';
import { openModal } from '../state/ui';
import { Button, Empty, Modal, Notice, Section, Tabs, TextInput } from '../ui';

const CATEGORY_TABS = HELP_CATEGORIES.map((c) => ({ id: c.id, label: c.label }));

export const HelpModal: React.FC<{ detail?: string; onClose: () => void }> = ({ detail, onClose }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HelpCategory | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    detail && HELP_TOPICS.some((t) => t.id === detail) ? detail : null
  );

  useEffect(() => {
    if (detail && HELP_TOPICS.some((t) => t.id === detail)) {
      setSelectedId(detail);
      setCategory('all');
      setQuery('');
    }
  }, [detail]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    return HELP_TOPICS.filter((t) => {
      if (category !== 'all' && t.category !== category) return false;
      if (!words.length) return true;
      const hay = `${t.title} ${t.summary} ${t.whatItDoes} ${t.keywords.join(' ')} ${t.steps.join(' ')} ${(t.tips ?? []).join(' ')}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [query, category]);

  const activeTopic = selectedId ? HELP_TOPICS.find((t) => t.id === selectedId) ?? null : null;
  const related = useMemo(() => {
    if (!activeTopic) return [];
    return HELP_TOPICS.filter((t) => t.category === activeTopic.category && t.id !== activeTopic.id);
  }, [activeTopic]);

  return (
    <Modal
      title="Hjælp"
      size="lg"
      steady
      onClose={onClose}
      toolbar={
        <div className="stack">
          <div className="row">
            <TextInput
              data-autofocus
              placeholder="Søg i hjælpen (fx kerf, fast ip, fokus, vinyl, backup) …"
              value={query}
              onChange={(v) => {
                setQuery(v);
                if (v.trim()) setSelectedId(null);
              }}
            />
            {query && (
              <Button size="sm" onClick={() => setQuery('')}>
                Ryd
              </Button>
            )}
          </div>
          <Tabs
            value={category}
            tabs={CATEGORY_TABS}
            label="Hjælpekategorier"
            onChange={(next) => {
              setCategory(next);
              setSelectedId(null);
            }}
          />
        </div>
      }
      footer={
        <>
          <Button className="push" onClick={() => openModal('shortcuts')}>
            Genvejstaster
          </Button>
          <Button onClick={onClose}>Luk</Button>
        </>
      }
    >
      {activeTopic ? (
        <div className="stack">
          <div className="row">
            <Button size="sm" variant="quiet" onClick={() => setSelectedId(null)}>
              Alle emner
            </Button>
          </div>

          <Section title={activeTopic.title}>
            <p className="muted">{activeTopic.summary}</p>
            <p>{activeTopic.whatItDoes}</p>
          </Section>

          <Section title="Sådan gør du">
            <ol className="stack">
              {activeTopic.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </Section>

          {activeTopic.tips && activeTopic.tips.length > 0 && (
            <Section title="Gode råd">
              <div className="stack">
                {activeTopic.tips.map((tip, i) => (
                  <Notice key={i} tone="info">
                    {tip}
                  </Notice>
                ))}
              </div>
            </Section>
          )}

          {related.length > 0 && (
            <Section title="Andre emner i samme kategori">
              <ul className="list">
                {related.map((t) => (
                  <li key={t.id} className="list-row">
                    <button type="button" className="list-main" onClick={() => setSelectedId(t.id)}>
                      <strong>{t.title}</strong>
                      <small>{t.summary}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <Empty
          title={`Ingen emner matchede »${query.trim()}«`}
          action={
            <Button
              onClick={() => {
                setQuery('');
                setCategory('all');
              }}
            >
              Vis alle emner
            </Button>
          }
        >
          Prøv et kortere søgeord, eller vælg en anden kategori.
        </Empty>
      ) : (
        <ul className="list">
          {filtered.map((t) => (
            <li key={t.id} className="list-row">
              <button type="button" className="list-main" onClick={() => setSelectedId(t.id)}>
                <strong>{t.title}</strong>
                <small>{t.summary}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
};
