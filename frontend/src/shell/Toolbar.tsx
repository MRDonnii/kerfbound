import { AlignCenterVertical, Lock, LockOpen, Link2, Unlink2 } from 'lucide-react';
import * as a from '../state/actions';
import { CommandId, command, isAvailable, item, items, keyLabel, run } from '../state/commands';
import { useWork } from '../state/doc';
import { bedSize } from '../state/machine';
import { ui, useUi } from '../state/ui';
import type { ToolId } from '../types';
import { IconButton, MenuButton, NumberInput } from '../ui';
import { UnionIcon } from '../ui/icons';

const HINTS: Record<ToolId, string> = {
  select: 'Tryk på en figur for at markere den, eller træk en ramme om flere.',
  node: 'Tryk på en streg for at se dens punkter. Dobbelttryk på stregen giver et nyt punkt.',
  rect: 'Træk for at tegne. Hold Skift nede for et kvadrat.',
  ellipse: 'Træk for at tegne. Hold Skift nede for en rund cirkel.',
  polygon: 'Træk for at tegne. Antal kanter vælges i panelet bagefter.',
  line: 'Træk for at tegne. Hold Skift nede for lige vinkler.',
  pen: 'Tryk for hvert punkt. Tryk på det første punkt for at lukke figuren, Enter for at slutte.',
  text: 'Tryk, hvor teksten skal stå.',
  measure: 'Træk mellem to punkter for at måle.',
  'move-laser': 'Tryk på bordet for at flytte laserhovedet dertil. Strålen er slukket imens.',
};

export const CommandButton = ({ id, pressed, className }: { id: CommandId; pressed?: boolean; className?: string }) => {
  const c = command(id);
  return (
    <IconButton label={c.label} shortcut={keyLabel(c.keys)} pressed={pressed} className={className} disabled={!isAvailable(c)} onClick={() => run(id)}>
      {c.icon}
    </IconButton>
  );
};

export const Toolbar = () => {
  const { selected } = useWork((w) => ({ selected: w.selected, shapes: w.shapes, past: w.past, future: w.future }));
  const { tool, snapGrid, lockAspect } = useUi((s) => ({ tool: s.tool, snapGrid: s.snapGrid, lockAspect: s.lockAspect }));
  const box = selected.length ? a.measures() : null;
  return (
    <div className="toolbar" role="toolbar" aria-label="Det markerede">
      <CommandButton id="undo" />
      <CommandButton id="redo" />
      <span className="sep" />
      {box ? <Measures box={box} lockAspect={lockAspect} /> : <span className="toolbar-hint">{HINTS[tool]}</span>}
      <span className="grow" />
      <CommandButton id="snap" pressed={snapGrid} />
      <CommandButton id="fit" />
    </div>
  );
};

const Measures = ({ box, lockAspect }: { box: { x: number; y: number; w: number; h: number; rotation: number }; lockAspect: boolean }) => {
  const picked = a.selectedShapes();
  const locked = picked.every((s) => s.locked);
  const limit = Math.max(bedSize().width, bedSize().height) * 10;
  const field = { digits: 2, step: 1, min: -limit, max: limit, disabled: locked };
  return (
    <>
      <div className="toolbar-measures">
        <NumberInput {...field} prefix="X" aria-label="Afstand fra venstre kant i mm" value={box.x} onChange={(x) => a.resize({ x })} />
        <NumberInput {...field} prefix="Y" aria-label="Afstand fra øverste kant i mm" value={box.y} onChange={(y) => a.resize({ y })} />
        <NumberInput {...field} min={0.1} prefix="B" aria-label="Bredde i mm" value={box.w} onChange={(w) => a.resize({ w })} disabled={locked || box.w === 0} />
        <IconButton
          label={lockAspect ? 'Bredde og højde følges ad' : 'Bredde og højde ændres hver for sig'} size="sm"
          pressed={lockAspect} onClick={() => ui.set({ lockAspect: !lockAspect })}
        >
          {lockAspect ? <Link2 size={14} /> : <Unlink2 size={14} />}
        </IconButton>
        <NumberInput {...field} min={0.1} prefix="H" aria-label="Højde i mm" value={box.h} onChange={(h) => a.resize({ h })} disabled={locked || box.h === 0} />
        <NumberInput
          prefix="∠" unit="°" aria-label="Drejning i grader" digits={1} step={1} min={-360} max={360} disabled={locked}
          value={box.rotation} onChange={a.rotateTo}
        />
      </div>
      <span className="sep" />
      <MenuButton
        label="Placér" icon={<AlignCenterVertical size={16} />}
        entries={[
          ...items('center'), 'separator',
          { heading: picked.length > 1 ? 'Ret ind efter hinanden' : 'Ret ind efter bordet' },
          ...items('alignLeft', 'alignCenter', 'alignRight', 'alignTop', 'alignMiddle', 'alignBottom', 'separator', 'spreadH', 'spreadV', 'separator', 'mirrorH', 'mirrorV', 'rotate90', 'separator', 'front', 'back', 'nest'),
        ]}
      />
      <MenuButton
        label="Form" icon={<UnionIcon size={16} />}
        entries={items('union', 'subtract', 'intersect', 'exclude', 'separator', 'offset', 'toPath', 'hole', 'dedupe', 'separator', 'trace', 'mask')}
      />
      <span className="sep hide-tight" />
      <CommandButton id="mirrorH" className="hide-tight" />
      <CommandButton id="rotate90" className="hide-tight" />
      <CommandButton id={picked.some((s) => s.groupId) ? 'ungroup' : 'group'} className="hide-tight" />
      <IconButton label={locked ? 'Lås op' : 'Lås fast'} shortcut={keyLabel(command('lock').keys)} pressed={locked} onClick={a.toggleLock}>
        {locked ? <Lock size={16} /> : <LockOpen size={16} />}
      </IconButton>
      <CommandButton id="duplicate" />
      <CommandButton id="delete" />
    </>
  );
};

/** Menuen ved højreklik eller langt tryk på tegnefladen. */
export const contextEntries = () => (a.selectedShapes().length
  ? items('cut', 'copy', 'paste', 'duplicate', 'delete', 'separator', 'group', 'ungroup', 'lock', 'separator', 'center', 'mirrorH', 'mirrorV', 'rotate90', 'front', 'back', 'separator', 'offset', 'toPath', 'trace', 'mask', 'otherMode')
  : [item('paste'), item('selectAll'), 'separator' as const, ...items('import', 'templates', 'generators', 'separator', 'fit', 'snap')]);
