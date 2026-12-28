import { isModalOpen } from '../ui';
import { nudge } from './actions';
import { Command, commands, isAvailable } from './commands';
import { select, work } from './doc';
import { setTool, ui } from './ui';

const byKey = new Map<string, Command[]>();
for (const c of Object.values(commands) as Command[]) {
  for (const keys of c.keys?.split(' ') ?? []) byKey.set(keys, [...(byKey.get(keys) ?? []), c]);
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

function keyOf(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey ? 'mod+' : '';
  // »?« og »,« er forskellige taster på forskellige tastaturer, så tegnet tæller og ikke Skift.
  const shift = e.shiftKey && (key.length > 1 || /[a-zæøå]/.test(key)) ? 'shift+' : '';
  return mod + shift + key;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

export function handleKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey) return;
  const key = keyOf(e);
  // Stop virker altid, også midt i et felt eller et åbent vindue.
  if (key === 'mod+.') {
    e.preventDefault();
    void commands.stop.run();
    return;
  }
  if (isModalOpen() || ui.get().dialog) return;
  if (typing(e.target) && !/^(mod\+(s|k|o|enter)|f1)$/.test(key)) return;
  const onControl = e.target instanceof HTMLElement && e.target.closest('button, [role="tab"], [role="menu"], a') !== null;

  if (key === 'escape') {
    if (ui.get().tool !== 'select') setTool('select');
    else if (work().selected.length) select([]);
    return;
  }
  const arrow = ARROWS[e.key];
  if (arrow && !e.ctrlKey && !e.metaKey && !onControl) {
    if (!work().selected.length) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    nudge(arrow[0] * step, arrow[1] * step);
    return;
  }
  const hit = byKey.get(key)?.find(isAvailable);
  if (hit) {
    e.preventDefault();
    void hit.run();
  } else if (key === 'mod+s' || key === 'mod+o' || key === 'mod+d') {
    e.preventDefault(); // browserens egen »gem side« og bogmærke giver ingen mening her
  }
}
