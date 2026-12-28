import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { closeModal, dismissToast, ModalId, Toast, useUi } from '../state/ui';
import { Button, Field, IconButton, Modal, NumberInput, TextInput } from '../ui';

type ModalComponent = React.ComponentType<{ detail?: string; onClose: () => void }>;

const MODALS: Record<ModalId, ModalComponent> = {
  preview: lazy(() => import('../modals/PreviewModal').then((m) => ({ default: m.PreviewModal }))),
  projects: lazy(() => import('../modals/ProjectsModal').then((m) => ({ default: m.ProjectsModal }))),
  templates: lazy(() => import('../modals/TemplatesModal').then((m) => ({ default: m.TemplatesModal }))),
  generators: lazy(() => import('../modals/GeneratorsModal').then((m) => ({ default: m.GeneratorsModal }))),
  trace: lazy(() => import('../modals/TraceModal').then((m) => ({ default: m.TraceModal }))),
  settings: lazy(() => import('../modals/SettingsModal').then((m) => ({ default: m.SettingsModal }))),
  network: lazy(() => import('../modals/NetworkModal').then((m) => ({ default: m.NetworkModal }))),
  pricing: lazy(() => import('../modals/PricingModal').then((m) => ({ default: m.PricingModal }))),
  help: lazy(() => import('../modals/HelpModal').then((m) => ({ default: m.HelpModal }))),
  shortcuts: lazy(() => import('../modals/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))),
  command: lazy(() => import('../modals/CommandPalette').then((m) => ({ default: m.CommandPalette }))),
  pin: lazy(() => import('../modals/PinModal').then((m) => ({ default: m.PinModal }))),
  offset: lazy(() => import('../modals/OffsetModal').then((m) => ({ default: m.OffsetModal }))),
};

export const ModalHost = () => {
  const modal = useUi((s) => s.modal);
  if (!modal) return null;
  const Current = MODALS[modal.id];
  return <Suspense fallback={null}><Current key={modal.id} detail={modal.detail} onClose={closeModal} /></Suspense>;
};

export const DialogHost = () => {
  const dialog = useUi((s) => s.dialog);
  return dialog ? <Dialog key={dialog.title} {...dialog} /> : null;
};

const Dialog = ({ title, body, confirm, cancel = 'Fortryd', danger, input, resolve }: NonNullable<ReturnType<typeof useDialog>>) => {
  const [value, setValue] = useState(input?.value ?? '');
  const accept = () => resolve(input ? value : '');
  return (
    <Modal
      title={title} size="sm" onClose={() => resolve(null)}
      footer={(
        <>
          <Button onClick={() => resolve(null)}>{cancel}</Button>
          <Button variant={danger ? 'stop' : 'primary'} disabled={input !== undefined && !value.trim()} onClick={accept}>{confirm}</Button>
        </>
      )}
    >
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!input || value.trim()) accept(); }}>
        {body && <div className="muted">{body}</div>}
        {input && (
          <Field label={input.label}>
            {({ id }) => (input.kind === 'number'
              ? <NumberInput id={id} unit={input.unit} value={Number(value) || 0} onChange={(v) => setValue(String(v))} />
              : <TextInput id={id} autoFocus type={input.kind ?? 'text'} value={value} placeholder={input.placeholder} onChange={setValue} />)}
          </Field>
        )}
      </form>
    </Modal>
  );
};
const useDialog = () => useUi((s) => s.dialog);

const ICONS: Record<Toast['tone'], React.ReactNode> = {
  ok: <CircleCheck size={17} />, info: <Info size={17} />, warn: <TriangleAlert size={17} />, error: <CircleAlert size={17} />,
};

export const Toasts = () => {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === 'error' ? 'alert' : undefined}>
          {ICONS[t.tone]}
          <span className="grow">{t.text}</span>
          {t.action && <Button size="sm" onClick={() => { dismissToast(t.id); t.action?.run(); }}>{t.action.label}</Button>}
          <IconButton size="sm" label="Luk beskeden" onClick={() => dismissToast(t.id)}><X size={15} /></IconButton>
        </div>
      ))}
    </div>
  );
};
