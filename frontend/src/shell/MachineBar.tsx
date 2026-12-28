import { Home, LockOpen, Pause, Play, Plug, ScanLine, Square } from 'lucide-react';
import { useMode, useWork } from '../state/doc';
import {
  activeProfile, activeVinylJob, homeLaser, LASER_PHASE_TEXT, laserPhase, LaserPhase, pauseLaser, resumeLaser,
  selectMachine, stopAll, unlockLaser, useMachine,
} from '../state/machine';
import { openModal, showPanel } from '../state/ui';
import { frameLaser } from '../state/jobs';
import { Button, cx, formatDuration, formatNumber, IconButton, MenuButton } from '../ui';

const DOT: Record<LaserPhase, string> = {
  offline: '', unread: 'dot-warn', unhomed: 'dot-warn', ready: 'dot-ok', running: 'dot-run', paused: 'dot-warn',
  stopping: 'dot-error', homing: 'dot-run', alarm: 'dot-error', busy: 'dot-run',
};

/** Stop ser ens ud og sidder samme sted overalt. */
export const StopButton = ({ className }: { className?: string }) => {
  const stopping = useMachine((s) => s.stopping);
  return (
    <Button variant="stop" className={className} icon={<Square size={15} fill="currentColor" />} onClick={stopAll} aria-keyshortcuts="Control+.">
      {stopping ? 'Stopper …' : 'Stop'}
    </Button>
  );
};

/** Bundlinjen: hvad laver maskinen, og hvordan stopper jeg den? Viser den, der arbejder, også hvis man tegner til den anden. */
export const MachineBar = () => {
  const mode = useMode();
  const vinylBusy = useMachine((s) => activeVinylJob(s) !== undefined);
  const laserBusy = useMachine((s) => s.laser?.job?.active === true);
  const show = vinylBusy && !laserBusy ? 'vinyl' : laserBusy && !vinylBusy ? 'laser' : mode;
  return show === 'laser' ? <LaserBar /> : <VinylBar />;
};

const MachinePicker = ({ kind }: { kind: 'laser' | 'vinyl' }) => {
  const machines = useMachine((s) => s.machines);
  const current = useMachine((s) => activeProfile(s, kind));
  return (
    <MenuButton
      label={<span className="ellipsis">{current.name}</span>} className="hide-phone"
      entries={[
        { heading: kind === 'laser' ? 'Laser' : 'Vinylskærer' },
        ...machines.filter((m) => m.kind === kind).map((m) => ({ label: m.name, checked: m.id === current.id, onSelect: () => selectMachine(m) })),
        'separator',
        { label: 'Ret maskiner …', onSelect: () => openModal('settings', 'machines') },
      ]}
    />
  );
};

const Kerf = ({ progress }: { progress: number }) => (
  <div className="kerf" role="progressbar" aria-label="Fremdrift" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
    <span style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
  </div>
);

const State = ({ dot, title, text }: { dot: string; title: string; text?: string }) => (
  <div className="machine-state" role="status">
    <span className={cx('dot', dot)} />
    <span className="grow">
      <strong>{title}</strong>
      {text && <span>{text}</span>}
    </span>
  </div>
);

const LaserBar = () => {
  const phase = useMachine(laserPhase);
  const { job, position, busy, reachable } = useMachine((s) => ({
    job: s.laser?.job, position: s.laser?.position, busy: s.busy, reachable: s.reachable,
  }));
  const empty = useWork((w) => w.shapes.length === 0);
  const idle = busy !== null;
  const active = phase === 'running' || phase === 'paused' || phase === 'stopping' || phase === 'homing';
  const progress = job?.active && job.kind !== 'homing' ? job.progress : null;
  let text: string | undefined;
  if (reachable === false) text = 'Ingen forbindelse til Kerfbound. Prøver igen …';
  else if (phase === 'offline') text = 'Tænd laseren, og sæt USB-kablet i.';
  else if (phase === 'unhomed' || phase === 'unread') text = 'Laseren ved ikke, hvor hovedet er endnu.';
  else if (phase === 'alarm') text = 'Lås laseren op, og kør den hjem.';
  else if (progress !== null && job) {
    text = [
      job.name, `${formatNumber(progress * 100, 0)} %`,
      job.remaining_s !== null && !job.paused ? `${formatDuration(job.remaining_s)} tilbage` : null,
    ].filter(Boolean).join(' · ');
  } else if (position) text = `X ${formatNumber(position.machine[0], 1)}  Y ${formatNumber(position.machine[1], 1)}`;
  return (
    <footer className={cx('machinebar', active && 'is-running')} data-mode="laser" aria-label="Laser">
      {progress !== null && <Kerf progress={progress} />}
      <MachinePicker kind="laser" />
      <State dot={DOT[phase]} title={reachable === false ? 'Ingen forbindelse' : LASER_PHASE_TEXT[phase]} text={text} />
      <div className="machine-actions">
        {phase === 'offline' && reachable !== false && (
          <Button icon={<Plug size={16} />} onClick={() => openModal('settings', 'laser')}>Tilslut</Button>
        )}
        {phase === 'alarm' && <Button icon={<LockOpen size={16} />} disabled={idle} onClick={unlockLaser}>Lås op</Button>}
        {(phase === 'unread' || phase === 'unhomed' || phase === 'alarm') && (
          <Button icon={<Home size={16} />} busy={busy === 'home'} disabled={idle} onClick={homeLaser}>Kør hjem</Button>
        )}
        {phase === 'ready' && (
          <>
            <IconButton label="Kør laseren hjem" className="hide-narrow" disabled={idle} busy={busy === 'home'} onClick={homeLaser}><Home size={17} /></IconButton>
            <Button
              icon={<ScanLine size={16} />} className="hide-phone" disabled={idle || empty} busy={busy === 'frame'} onClick={() => frameLaser()}
              title="Laserhovedet kører rundt om motivet uden at skære, så du kan se, om emnet ligger rigtigt"
            >
              Kør rundt om motivet
            </Button>
          </>
        )}
        {phase === 'running' && <Button icon={<Pause size={16} />} disabled={idle} busy={busy === 'pause'} onClick={pauseLaser}>Pause</Button>}
        {phase === 'paused' && <Button icon={<Play size={16} />} disabled={idle} busy={busy === 'resume'} onClick={resumeLaser}>Fortsæt</Button>}
        <StopButton />
      </div>
    </footer>
  );
};

const VinylBar = () => {
  const { status, reachable, job } = useMachine((s) => ({ status: s.vinyl, reachable: s.reachable, job: activeVinylJob(s) }));
  const waiting = status?.jobs?.filter((j) => j.stage === 'ready').length ?? 0;
  const progress = job && job.total ? job.progress / job.total : null;
  const title = reachable === false ? 'Ingen forbindelse' : job ? 'Skærer' : status?.connected ? 'Klar' : 'Ikke tilsluttet';
  const text = reachable === false ? 'Ingen forbindelse til Kerfbound. Prøver igen …'
    : job ? [job.name, progress !== null && `${formatNumber(progress * 100, 0)} %`].filter(Boolean).join(' · ')
      : !status?.connected ? 'Tænd vinylskæreren, og sæt USB-kablet i.'
        : waiting ? `${waiting} job venter i køen` : 'Køen er tom';
  return (
    <footer className={cx('machinebar', job && 'is-running')} data-mode="vinyl" aria-label="Vinylskærer">
      {progress !== null && <Kerf progress={progress} />}
      <MachinePicker kind="vinyl" />
      <State dot={job ? 'dot-run' : status?.connected ? 'dot-ok' : ''} title={title} text={text} />
      <div className="machine-actions">
        {!status?.connected && reachable !== false && (
          <Button icon={<Plug size={16} />} onClick={() => openModal('settings', 'vinyl')}>Tilslut</Button>
        )}
        {waiting > 0 && !job && <Button className="hide-phone" onClick={() => showPanel('vinyl', 'queue')}>Vis køen</Button>}
        <StopButton />
      </div>
    </footer>
  );
};
