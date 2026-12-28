import { useState } from 'react';
import { offset } from '../state/actions';
import { Button, Modal, NumberField, Segmented, Switch } from '../ui';

export const OffsetModal = ({ onClose }: { onClose: () => void }) => {
  const [distance, setDistance] = useState(2);
  const [side, setSide] = useState<'out' | 'in'>('out');
  const [corners, setCorners] = useState<'round' | 'sharp'>('round');
  const [keep, setKeep] = useState(true);
  const apply = async () => { if (await offset(side === 'out' ? distance : -distance, corners, keep)) onClose(); };
  return (
    <Modal
      title="Gør større eller mindre hele vejen rundt" size="sm" onClose={onClose}
      footer={<><Button onClick={onClose}>Fortryd</Button><Button variant="primary" onClick={apply}>Lav figuren</Button></>}
    >
      <div className="stack-lg">
        <Segmented label="Retning" value={side} onChange={setSide} options={[{ value: 'out', label: 'Udad' }, { value: 'in', label: 'Indad' }]} />
        <NumberField label="Afstand" unit="mm" min={0.05} max={200} step={0.5} value={distance} onChange={setDistance} />
        <Segmented label="Hjørner" value={corners} onChange={setCorners} options={[{ value: 'round', label: 'Runde hjørner' }, { value: 'sharp', label: 'Skarpe hjørner' }]} />
        <Switch label="Behold den oprindelige figur" checked={keep} onChange={setKeep} />
      </div>
    </Modal>
  );
};
