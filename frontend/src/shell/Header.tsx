import { Ellipsis, Eye, PanelRight, Search, Smartphone } from 'lucide-react';
import { items, keyLabel, commands, run, item } from '../state/commands';
import { setMode, useMode, useWork } from '../state/doc';
import { rename } from '../state/files';
import { setTheme, ui, useUi } from '../state/ui';
import { Button, IconButton, MenuButton, Segmented } from '../ui';

export const Header = () => {
  const mode = useMode();
  const { name, dirty, empty } = useWork((w) => ({ name: w.name, dirty: w.dirty, empty: w.shapes.length === 0 }));
  const { theme, panelOpen } = useUi((s) => ({ theme: s.theme, panelOpen: s.panelOpen }));
  return (
    <header className="header">
      <img className="logo hide-phone" src="/logo.svg" alt="Kerfbound" />
      <Segmented
        label="Maskintype" value={mode} onChange={setMode} className="header-modes"
        options={[{ value: 'laser', label: 'Laser' }, { value: 'vinyl', label: 'Vinyl' }]}
      />
      <button type="button" className="project-name hide-phone" onClick={rename} title={dirty ? `${name} (ikke gemt)` : `${name}. Tryk for at omdøbe`}>
        <span className="ellipsis">{name}</span>
        {dirty && !empty && <span className="unsaved" role="img" aria-label="Ikke gemt" />}
      </button>
      <MenuButton
        label="Fil"
        entries={items('new', 'open', 'separator', 'save', 'saveCopy', 'rename', 'separator', 'downloadProject', 'exportSvg', 'exportDxf', 'exportGcode', 'separator', 'pricing')}
      />
      <MenuButton label="Indsæt" entries={items('import', 'image', 'text', 'separator', 'templates', 'generators')} />
      <div className="header-end">
        <IconButton label="Søg efter en funktion" shortcut={keyLabel(commands.search.keys)} className="hide-narrow" onClick={() => run('search')}>
          <Search size={17} />
        </IconButton>
        <IconButton
          label={panelOpen ? 'Skjul panelet' : 'Vis panelet'} shortcut={keyLabel(commands.panel.keys)}
          pressed={panelOpen} onClick={() => run('panel')}
        >
          <PanelRight size={17} />
        </IconButton>
        <MenuButton
          label={null} ariaLabel="Mere" chevron={false} icon={<Ellipsis size={18} />} align="right"
          entries={[
            item('search'),
            { label: 'Fjernbetjening', icon: <Smartphone size={16} />, onSelect: () => ui.set({ remote: true }) },
            ...items('settings', 'network', 'backup'),
            'separator',
            { heading: 'Udseende' },
            { label: 'Følg enheden', checked: theme === 'auto', onSelect: () => setTheme('auto') },
            { label: 'Lyst', checked: theme === 'light', onSelect: () => setTheme('light') },
            { label: 'Mørkt', checked: theme === 'dark', onSelect: () => setTheme('dark') },
            'separator',
            ...items('shortcuts', 'help'),
          ]}
        />
        <Button variant="primary" icon={<Eye size={16} />} disabled={empty} onClick={() => run('preview')} title="Se jobbet igennem, og start det derfra">
          Forhåndsvis
        </Button>
      </div>
    </header>
  );
};
