import { useState } from 'react';
import { api } from '../api';
import { pokeRefresh } from '../state/machine';
import { StopButton } from '../shell/MachineBar';
import { Button, Field, Modal, TextInput } from '../ui';

export const PinModal = ({ onClose }: { onClose: () => void }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!pin || busy) return;
    setBusy(true);
    try {
      await api.unlockAccess(pin);
      pokeRefresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Koden blev ikke godkendt.');
      setPin('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Skriv maskinens kode" size="sm" onClose={onClose}
      footer={<><StopButton className="push" /><Button onClick={onClose}>Fortryd</Button><Button variant="primary" busy={busy} disabled={!pin} onClick={submit}>Lås op</Button></>}
    >
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="muted">Koden giver denne enhed lov til at styre maskinerne. Stop virker altid uden kode.</p>
        <Field label="Kode" error={error}>
          {({ id, describedBy }) => (
            <TextInput id={id} aria-describedby={describedBy} type="password" inputMode="numeric" autoComplete="current-password" autoFocus value={pin} onChange={(v) => { setPin(v); setError(null); }} />
          )}
        </Field>
      </form>
    </Modal>
  );
};
