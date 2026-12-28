import type { CommandId } from '../state/commands';
import { useMode } from '../state/doc';
import { useUi } from '../state/ui';
import { command } from '../state/commands';
import { CommandButton } from './Toolbar';

const TOOLS: (readonly [CommandId, string] | null)[] = [
  ['select', 'select'], ['node', 'node'], null,
  ['rect', 'rect'], ['ellipse', 'ellipse'], ['polygon', 'polygon'], ['line', 'line'], ['pen', 'pen'], ['text', 'text'], null,
  ['measure', 'measure'], ['moveLaser', 'move-laser'],
];

export const Rail = () => {
  const tool = useUi((s) => s.tool);
  const mode = useMode();
  return (
    <nav className="rail" aria-label="Tegneværktøjer">
      {TOOLS.map((t, i) => {
        if (!t) return <hr key={i} />;
        const { mode: only } = command(t[0]);
        return only && only !== mode ? null : <CommandButton key={t[0]} id={t[0]} pressed={tool === t[1]} />;
      })}
    </nav>
  );
};
