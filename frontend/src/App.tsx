import { FileUp, FolderOpen, LayoutTemplate, Type } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Canvas } from './canvas/Canvas';
import { RemoteView } from './panels/RemoteView';
import { Header } from './shell/Header';
import { LayerBar } from './shell/LayerBar';
import { MachineBar } from './shell/MachineBar';
import { DialogHost, ModalHost, Toasts } from './shell/Overlays';
import { Panel } from './shell/Panel';
import { Rail } from './shell/Rail';
import { Toolbar } from './shell/Toolbar';
import { run } from './state/commands';
import { doc, useMode, useWork } from './state/doc';
import { openFiles } from './state/files';
import { notify, useUi } from './state/ui';
import { useStore } from './state/store';
import { Button } from './ui';

export const App = () => {
  const mode = useMode();
  const ready = useStore(doc, (s) => s.ready);
  const draftError = useStore(doc, (s) => s.draftError);
  const remote = useUi((s) => s.remote);

  useEffect(() => {
    if (draftError) notify('Browseren gemmer ikke tegningen af sig selv. Husk at trykke Gem.', 'warn');
  }, [draftError]);
  const dragging = useFileDrop();

  if (!ready) return null;
  return (
    <div className="app" data-mode={mode}>
      {remote ? <RemoteView /> : (
        <div className="studio">
          <Header />
          <Toolbar />
          <main className="workspace">
            <Rail />
            <div className="stage">
              <div className="stage-canvas">
                <Canvas />
                <StartCard />
              </div>
              <LayerBar />
            </div>
            <Panel />
          </main>
          <MachineBar />
        </div>
      )}
      {dragging && <div className="drop-hint">Slip filen her for at åbne den</div>}
      <ModalHost />
      <DialogHost />
      <Toasts />
    </div>
  );
};

const StartCard = () => {
  const empty = useWork((w) => w.shapes.length === 0 && w.past.length === 0);
  const tool = useUi((s) => s.tool);
  const mode = useMode();
  if (!empty || tool !== 'select') return null;
  return (
    <section className="stage-start">
      <h2>{mode === 'laser' ? 'Hvad skal laseren lave?' : 'Hvad skal skæres i folie?'}</h2>
      <p>Træk en fil ind på bordet, eller vælg et værktøj til venstre og tegn.</p>
      <div className="start-choices">
        <Button icon={<FileUp size={17} />} onClick={() => run('import')}>Importér en fil</Button>
        <Button icon={<Type size={17} />} onClick={() => run('text')}>Skriv en tekst</Button>
        <Button icon={<LayoutTemplate size={17} />} onClick={() => run('templates')}>Brug en skabelon</Button>
        <Button icon={<FolderOpen size={17} />} onClick={() => run('open')}>Åbn et projekt</Button>
      </div>
    </section>
  );
};

/** Filer kan slippes hvor som helst på siden. Uden det her åbner browseren filen i stedet for Kerfbound. */
function useFileDrop() {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let leave = 0;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      setDragging(true);
      window.clearTimeout(leave);
      leave = window.setTimeout(() => setDragging(false), 200);
    };
    const drop = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      setDragging(false);
      void openFiles(files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.clearTimeout(leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return dragging;
}
