import { Command, commands, keyLabel } from '../state/commands';
import { Modal } from '../ui';

const EXTRA: [string, string][] = [
  ['Flyt det markerede 1 mm', 'Piletaster'],
  ['Flyt det markerede 10 mm', 'Skift + piletaster'],
  ['Flyt rundt på tegnefladen', 'Mellemrum + træk'],
  ['Zoom', 'Rul eller knib med to fingre'],
  ['Slip markering eller værktøj', 'Esc'],
];

export const ShortcutsModal = ({ onClose }: { onClose: () => void }) => {
  const groups = new Map<string, Command[]>();
  for (const c of Object.values(commands) as Command[]) {
    if (c.keys) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  }
  return (
    <Modal title="Genvejstaster" size="lg" onClose={onClose}>
      <div className="columns">
        {Array.from(groups, ([name, list]) => (
          <section key={name} className="column-block">
            <h3>{name}</h3>
            <dl className="facts">
              {list.map((c) => <Row key={c.label} label={c.label} keys={keyLabel(c.keys) ?? ''} />)}
            </dl>
          </section>
        ))}
        <section className="column-block">
          <h3>Tegnefladen</h3>
          <dl className="facts">{EXTRA.map(([label, keys]) => <Row key={label} label={label} keys={keys} />)}</dl>
        </section>
      </div>
    </Modal>
  );
};

const Row = ({ label, keys }: { label: string; keys: string }) => (<><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></>);
