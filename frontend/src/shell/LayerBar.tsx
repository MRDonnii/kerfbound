import { Plus } from 'lucide-react';
import { assignLayer } from '../state/actions';
import { useMode, useWork } from '../state/doc';
import { useUi } from '../state/ui';
import { layerColor } from '../layerColor';
import { cx, MenuButton } from '../ui';

/** De farver, der er i brug, og en vej til resten. Et tryk vælger farven og flytter det markerede dertil. */
export const LayerBar = () => {
  const { layers, pinned, active, shapes } = useWork((w) => ({
    layers: w.layers, pinned: w.pinnedLayers, active: w.activeLayer, shapes: w.shapes,
  }));
  const theme = useUi((s) => s.shownTheme);
  const mode = useMode();
  const shown = new Set([...pinned, active, ...shapes.map((s) => s.layerId)]);
  const all = Object.values(layers).sort((x, y) => x.id - y.id);
  const swatch = (id: number) => <span className="swatch" style={{ background: layerColor(layers[id], theme) }} />;
  return (
    <div className="layerbar" role="toolbar" aria-label={mode === 'laser' ? 'Lag' : 'Farver'}>
      {all.filter((l) => shown.has(l.id)).map((l) => (
        <button
          key={l.id} type="button" className={cx('chip', !l.show && 'is-off')} aria-pressed={l.id === active}
          onClick={() => assignLayer(l.id)} title={l.isTool ? `${l.name} (skæres aldrig)` : l.name}
        >
          {swatch(l.id)}
          <span>{l.name}</span>
        </button>
      ))}
      <MenuButton
        label={null} ariaLabel="Flere farver" icon={<Plus size={16} />} chevron={false}
        entries={all.filter((l) => !shown.has(l.id)).map((l) => ({ label: l.name, icon: swatch(l.id), onSelect: () => assignLayer(l.id) }))}
      />
    </div>
  );
};
