import { useMemo, useState } from 'react';
import { fitText, GenLayers, measureText } from '../generators';
import { getRawCenter } from '../geometry/shapes';
import { createDefaultLayers } from '../layers';
import { insert } from '../state/actions';
import { newProject, setMode, useMode } from '../state/doc';
import { mayDiscard } from '../state/files';
import { notifyError } from '../state/ui';
import { TEMPLATES, TemplateDef } from '../templates';
import { ensureTextOutlines } from '../textOutline';
import { MachineMode } from '../types';
import { Button, Field, Modal, Segmented, TextInput } from '../ui';
import './modals-cam.css';

const TEMPLATE_META: Record<TemplateDef['id'], { size: string; defaultText: string; projectName: string; maxTextWidth: number }> = {
  empty: { size: 'Fri størrelse', defaultText: '', projectName: 'Uden navn', maxTextWidth: 0 },
  keychain: { size: '60 × 24 mm', defaultText: 'NAVN', projectName: 'Nøglering', maxTextWidth: 42 },
  coaster: { size: 'Ø100 mm', defaultText: 'HJEMME', projectName: 'Bordskåner', maxTextWidth: 70 },
  nameplate: { size: '100 × 35 mm', defaultText: 'VÆRKSTED', projectName: 'Navneskilt', maxTextWidth: 74 },
  doorsign: { size: '200 × 80 mm', defaultText: 'VELKOMMEN', projectName: 'Dørskilt', maxTextWidth: 172 },
};

const layersForMode = (mode: MachineMode): GenLayers =>
  mode === 'laser' ? { cut: 0, engrave: 1, mark: 2 } : { cut: 0, engrave: 0, mark: 0 };

export const TemplatesModal: React.FC<{ detail?: string; onClose: () => void }> = ({ onClose }) => {
  const currentMode = useMode();
  const [targetMode, setTargetMode] = useState<MachineMode>(currentMode);
  const [selectedId, setSelectedId] = useState<TemplateDef['id']>('keychain');
  const [customText, setCustomText] = useState(TEMPLATE_META.keychain.defaultText);
  const [projectTitle, setProjectTitle] = useState(TEMPLATE_META.keychain.projectName);
  const [busy, setBusy] = useState(false);

  const selected = useMemo(
    () => TEMPLATES.find((t) => t.id === selectedId) ?? TEMPLATES[0],
    [selectedId]
  );

  const pickTemplate = (t: TemplateDef) => {
    setSelectedId(t.id);
    setCustomText(TEMPLATE_META[t.id].defaultText);
    setProjectTitle(TEMPLATE_META[t.id].projectName);
  };

  const buildTemplate = async () => {
    const layers = layersForMode(targetMode);
    let built = selected.build(layers, measureText);
    const hasText = built.shapes.some((s) => s.kind === 'text');
    if (hasText && customText.trim()) {
      const meta = TEMPLATE_META[selected.id];
      const nextText = customText.trim();
      const updated = built.shapes.map((s) => (s.kind === 'text' ? { ...s, text: nextText, name: `${meta.projectName} · Tekst` } : s));
      await ensureTextOutlines(updated).catch(() => {});
      // Genbyg med serverens tekstmål, så teksten står centreret i rammen.
      const reMeasured = selected.build(layers, measureText);
      const finalShapes = reMeasured.shapes.map((s) => {
        if (s.kind !== 'text') return s;
        const center = getRawCenter(s);
        return fitText({ ...s, text: nextText, name: `${meta.projectName} · Tekst` }, center, meta.maxTextWidth, measureText);
      });
      built = { ...reMeasured, shapes: finalShapes };
    }
    return built;
  };

  const apply = async (replace: boolean) => {
    setBusy(true);
    try {
      if (replace && !(await mayDiscard(targetMode))) return;
      const built = await buildTemplate();
      if (targetMode !== currentMode) setMode(targetMode);
      if (replace) {
        const nextLayers = createDefaultLayers();
        for (const [id, patch] of Object.entries(built.layerPatches ?? {})) {
          const idx = Number(id);
          if (nextLayers[idx]) nextLayers[idx] = { ...nextLayers[idx], ...patch };
        }
        newProject(built.shapes, projectTitle.trim() || TEMPLATE_META[selected.id].projectName, nextLayers);
      } else {
        insert(built);
      }
      onClose();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const isEmpty = selected.id === 'empty';

  return (
    <Modal
      title="Skabeloner"
      size="md"
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Luk</Button>
          {!isEmpty && targetMode === currentMode && (
            <Button disabled={busy} onClick={() => void apply(false)}>
              Indsæt på bordet
            </Button>
          )}
          <Button variant="primary" busy={busy} onClick={() => void apply(true)}>
            Brug skabelon
          </Button>
        </>
      )}
    >
      <div className="stack-lg">
        <Segmented
          label="Tilstand"
          value={targetMode}
          onChange={setTargetMode}
          options={[
            { value: 'laser', label: 'Laser' },
            { value: 'vinyl', label: 'Vinyl' },
          ]}
        />

        <ul className="list">
          {TEMPLATES.map((t) => {
            const meta = TEMPLATE_META[t.id];
            const cleanName = t.name.replace(/\s*\([^)]*\)$/, '');
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className="cam-template-item"
                  aria-pressed={selectedId === t.id}
                  onClick={() => pickTemplate(t)}
                >
                  <span className="row spread">
                    <strong>{cleanName}</strong>
                    <span className="cam-meta-note num-text">{meta.size}</span>
                  </span>
                  <span className="muted">{t.desc}</span>
                </button>
              </li>
            );
          })}
        </ul>

        {!isEmpty && (
          <div className="grid-2">
            <Field label="Projektnavn">
              {({ id }) => (
                <TextInput id={id} value={projectTitle} onChange={setProjectTitle} placeholder="Navn på projekt" />
              )}
            </Field>
            <Field label="Tekst på skabelonen" hint="Tilpasses automatisk i bredden.">
              {({ id, describedBy }) => (
                <TextInput
                  id={id}
                  aria-describedby={describedBy}
                  value={customText}
                  onChange={setCustomText}
                  placeholder={TEMPLATE_META[selected.id].defaultText}
                />
              )}
            </Field>
          </div>
        )}
      </div>
    </Modal>
  );
};
