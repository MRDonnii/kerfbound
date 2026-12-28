import { Bot, Camera, Layers, Library, ListOrdered, Scissors, SlidersHorizontal, Terminal } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { useMode } from '../state/doc';
import { useMachine } from '../state/machine';
import { PanelTab, showPanel, ui, useUi } from '../state/ui';
import { Tabs } from '../ui';
import { LayersPanel } from '../panels/LayersPanel';
import { FoilPanel } from '../panels/FoilPanel';

const PANELS: Record<PanelTab, React.ComponentType> = {
  layers: LayersPanel,
  foil: FoilPanel,
  laser: lazy(() => import('../panels/LaserPanel').then((m) => ({ default: m.LaserPanel }))),
  library: lazy(() => import('../panels/LibraryPanel').then((m) => ({ default: m.LibraryPanel }))),
  camera: lazy(() => import('../panels/CameraPanel').then((m) => ({ default: m.CameraPanel }))),
  console: lazy(() => import('../panels/ConsolePanel').then((m) => ({ default: m.ConsolePanel }))),
  ai: lazy(() => import('../panels/AiPanel').then((m) => ({ default: m.AiPanel }))),
  queue: lazy(() => import('../panels/QueuePanel').then((m) => ({ default: m.QueuePanel }))),
};

const LASER_TABS: { id: PanelTab; label: string; icon: React.ReactNode }[] = [
  { id: 'layers', label: 'Lag', icon: <Layers size={17} /> },
  { id: 'laser', label: 'Laser', icon: <SlidersHorizontal size={17} /> },
  { id: 'library', label: 'Materialer', icon: <Library size={17} /> },
  { id: 'camera', label: 'Kamera', icon: <Camera size={17} /> },
  { id: 'ai', label: 'AI', icon: <Bot size={17} /> },
  { id: 'console', label: 'Konsol', icon: <Terminal size={17} /> },
];

export const Panel = () => {
  const mode = useMode();
  const { open, tab } = useUi((s) => ({ open: s.panelOpen, tab: s.panelTab[mode] }));
  const waiting = useMachine((s) => s.vinyl?.jobs?.filter((j) => j.stage === 'ready').length ?? 0);
  if (!open) return null;
  const tabs = mode === 'laser' ? LASER_TABS : [
    { id: 'foil' as const, label: 'Folie', icon: <Scissors size={17} /> },
    { id: 'queue' as const, label: 'Kø', icon: <ListOrdered size={17} />, badge: waiting ? <span className="badge">{waiting}</span> : undefined },
    { id: 'ai' as const, label: 'AI', icon: <Bot size={17} /> },
  ];
  const Body = PANELS[tab];
  return (
    <>
      <button type="button" className="panel-scrim" aria-label="Luk panelet" onClick={() => ui.set({ panelOpen: false })} />
      <aside className="panel">
        <Tabs label="Panel" className="panel-tabs" value={tab} tabs={tabs} onChange={(id) => showPanel(mode, id)} />
        <div className="panel-body" role="tabpanel" key={`${mode}-${tab}`}>
          <Suspense fallback={null}><Body /></Suspense>
        </div>
      </aside>
    </>
  );
};
