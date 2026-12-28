import { useState } from 'react';
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  Crosshair,
  Home,
  LockOpen,
  Monitor,
  Moon,
  Pause,
  Play,
  RefreshCw,
  ScanLine,
  Square,
  Sun,
} from 'lucide-react';
import { api } from '../api';
import { setMode, useMode, useWork } from '../state/doc';
import { frameLaser } from '../state/jobs';
import {
  activeVinylJob,
  homeLaser,
  jogLaser,
  LASER_PHASE_TEXT,
  laserPhase,
  pauseLaser,
  pokeRefresh,
  resumeLaser,
  setFocusDot,
  setTool,
  stopAll,
  unlockLaser,
  useMachine,
} from '../state/machine';
import { notify, notifyError, setTheme, ui, useUi } from '../state/ui';
import {
  Button,
  cx,
  Empty,
  formatDuration,
  formatNumber,
  IconButton,
  Notice,
  Section,
  Segmented,
  Switch,
} from '../ui';
import './panels.css';

const STEPS = [0.1, 1, 5, 10, 50, 100];

const VINYL_STAGE: Record<string, string> = {
  ready: 'Klar',
  sending: 'Skærer …',
  sent: 'Færdig',
  stopped: 'Stoppet',
  failed: 'Fejlet',
};

export const RemoteView = () => {
  const mode = useMode();
  const shownTheme = useUi((s) => s.shownTheme);
  const hasShapes = useWork((w) => w.shapes.length > 0);
  const phase = useMachine(laserPhase);
  const { laser, vinyl, tools, busy, stopping, reachable, runningVinyl } = useMachine((s) => ({
    laser: s.laser,
    vinyl: s.vinyl,
    tools: s.tools,
    busy: s.busy,
    stopping: s.stopping,
    reachable: s.reachable,
    runningVinyl: activeVinylJob(s),
  }));
  const [step, setStep] = useState(10);
  const [camNonce, setCamNonce] = useState(() => Date.now());
  const [camError, setCamError] = useState(false);
  const [vinylBusyId, setVinylBusyId] = useState<string | null>(null);

  const pos = laser?.position?.machine ?? [0, 0, 0];
  const job = laser?.job;
  const fireLeft = job?.fire_off_in_s ?? null;
  const fireLit = fireLeft !== null;
  const idle = busy !== null;
  const canMove = phase === 'ready' || phase === 'unhomed' || phase === 'unread';
  const progress = mode === 'laser'
    ? job?.active && job.kind !== 'homing' ? job.progress : null
    : runningVinyl && runningVinyl.total > 0 ? runningVinyl.progress / runningVinyl.total : null;

  const vinylAct = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setVinylBusyId(key);
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notifyError(err);
    } finally {
      setVinylBusyId(null);
      pokeRefresh();
    }
  };

  return (
    <div className="remote-shell" data-mode={mode}>
      <header className="remote-header">
        <div className="row">
          <img src="/logo.svg" alt="" />
          <strong>Fjernbetjening</strong>
        </div>
        <div className="row">
          <IconButton
            label={shownTheme === 'dark' ? 'Skift til lyst tema' : 'Skift til mørkt tema'}
            onClick={() => setTheme(shownTheme === 'dark' ? 'light' : 'dark')}
          >
            {shownTheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </IconButton>
          <Button icon={<Monitor size={15} />} onClick={() => ui.set({ remote: false })}>
            Åbn tegnebordet
          </Button>
        </div>
      </header>

      <div className="remote-scroll">
        <div className="remote-body">
          <Section title="Maskine">
            <Segmented
              label="Maskintype"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'laser', label: 'Laser' },
                { value: 'vinyl', label: 'Vinyl' },
              ]}
            />
          </Section>

          <Section title="Status">
            {reachable === false && (
              <Notice tone="error">Ingen forbindelse til Pi’en. Prøver igen …</Notice>
            )}

            <div className="row spread">
              <span className="row">
                <span
                  className={cx(
                    'dot',
                    mode === 'laser'
                      ? phase === 'ready'
                        ? 'dot-ok'
                        : phase === 'alarm' || phase === 'stopping'
                        ? 'dot-error'
                        : phase === 'running' || phase === 'homing' || phase === 'busy'
                        ? 'dot-run'
                        : phase === 'offline'
                        ? ''
                        : 'dot-warn'
                      : runningVinyl
                      ? 'dot-run'
                      : vinyl?.connected
                      ? 'dot-ok'
                      : ''
                  )}
                />
                <strong>
                  {mode === 'laser'
                    ? LASER_PHASE_TEXT[phase]
                    : runningVinyl
                    ? 'Skærer'
                    : vinyl?.connected
                    ? 'Klar'
                    : 'Ikke tilsluttet'}
                </strong>
              </span>
              {mode === 'laser' && (
                <span className="remote-pos">
                  X {formatNumber(pos[0], 1)} · Y {formatNumber(pos[1], 1)}
                </span>
              )}
            </div>

            {progress !== null && (
              <div className="stack">
                <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                  <span className="progress-fill" style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
                </div>
                <div className="row spread">
                  <small className="ellipsis">
                    {mode === 'laser' ? job?.name : runningVinyl?.name}
                  </small>
                  <small className="num-text">
                    {formatNumber(progress * 100, 0)} %
                    {mode === 'laser' && job?.remaining_s !== null && job?.remaining_s !== undefined && !job.paused
                      ? ` · ${formatDuration(job.remaining_s)} tilbage`
                      : ''}
                  </small>
                </div>
              </div>
            )}

            <Button
              variant="stop"
              size="lg"
              block
              className="remote-stop"
              icon={<Square size={20} fill="currentColor" />}
              onClick={stopAll}
            >
              {stopping ? 'Stopper …' : 'Stop'}
            </Button>

            {mode === 'laser' && (
              <div className="grid-2">
                {phase === 'paused' ? (
                  <Button size="lg" icon={<Play size={18} />} busy={busy === 'resume'} disabled={idle} onClick={resumeLaser}>
                    Fortsæt
                  </Button>
                ) : (
                  <Button size="lg" icon={<Pause size={18} />} busy={busy === 'pause'} disabled={idle || phase !== 'running'} onClick={pauseLaser}>
                    Pause
                  </Button>
                )}
                {phase === 'alarm' ? (
                  <Button size="lg" variant="primary" icon={<LockOpen size={18} />} busy={busy === 'unlock'} disabled={idle} onClick={unlockLaser}>
                    Lås op
                  </Button>
                ) : (
                  <Button size="lg" icon={<Home size={18} />} busy={busy === 'home'} disabled={idle || phase === 'offline'} onClick={homeLaser}>
                    Kør hjem
                  </Button>
                )}
              </div>
            )}
          </Section>

          {mode === 'laser' ? (
            <>
              <Section title="Flyt hovedet">
                <div className="jog-grid jog-grid-lg">
                  <Button className="jog-diag" disabled={idle || !canMove} aria-label="Op og venstre" onClick={() => jogLaser(-1, 1, step)}>
                    <ArrowUpLeft size={24} />
                  </Button>
                  <Button disabled={idle || !canMove} aria-label="Op (+Y)" onClick={() => jogLaser(0, 1, step)}>
                    <ArrowUp size={26} />
                  </Button>
                  <Button className="jog-diag" disabled={idle || !canMove} aria-label="Op og højre" onClick={() => jogLaser(1, 1, step)}>
                    <ArrowUpRight size={24} />
                  </Button>
                  <Button disabled={idle || !canMove} aria-label="Venstre (-X)" onClick={() => jogLaser(-1, 0, step)}>
                    <ArrowLeft size={26} />
                  </Button>
                  <Button disabled={idle || phase === 'offline'} busy={busy === 'home'} aria-label="Kør hjem" onClick={homeLaser}>
                    <Home size={24} />
                  </Button>
                  <Button disabled={idle || !canMove} aria-label="Højre (+X)" onClick={() => jogLaser(1, 0, step)}>
                    <ArrowRight size={26} />
                  </Button>
                  <Button className="jog-diag" disabled={idle || !canMove} aria-label="Ned og venstre" onClick={() => jogLaser(-1, -1, step)}>
                    <ArrowDownLeft size={24} />
                  </Button>
                  <Button disabled={idle || !canMove} aria-label="Ned (-Y)" onClick={() => jogLaser(0, -1, step)}>
                    <ArrowDown size={26} />
                  </Button>
                  <Button className="jog-diag" disabled={idle || !canMove} aria-label="Ned og højre" onClick={() => jogLaser(1, -1, step)}>
                    <ArrowDownRight size={24} />
                  </Button>
                </div>

                <div className="step-grid step-grid-lg" role="group" aria-label="Skridtlængde i mm">
                  {STEPS.map((s) => (
                    <Button key={s} pressed={step === s} onClick={() => setStep(s)}>
                      {formatNumber(s, 1)} mm
                    </Button>
                  ))}
                </div>
              </Section>

              <Section title="Prøve og fokus">
                <div className="grid-2">
                  <Button
                    size="lg"
                    icon={<ScanLine size={17} />}
                    busy={busy === 'frame'}
                    disabled={idle || phase !== 'ready' || !hasShapes}
                    onClick={() => frameLaser(0)}
                  >
                    Kør rundt om motivet
                  </Button>
                  <Button
                    size="lg"
                    variant={fireLit ? 'danger' : 'default'}
                    icon={<Crosshair size={17} />}
                    busy={busy === 'fire'}
                    disabled={(idle && busy !== 'fire') || phase === 'offline'}
                    onClick={() => setFocusDot(!fireLit, 1.5)}
                  >
                    {fireLit ? 'Sluk fokus-prik' : 'Fokus-prik'}
                  </Button>
                </div>
                {fireLit && fireLeft !== null && (
                  <small className="num-text">
                    Fokus-prikken slukker om {formatNumber(fireLeft, 0)} s.
                  </small>
                )}
              </Section>

              {(tools?.exhaust?.configured || tools?.air?.configured) && (
                <Section title="Udstyr">
                  {tools?.exhaust?.configured && (
                    <Switch
                      checked={Boolean(tools.exhaust.on)}
                      disabled={idle && busy !== 'tool-exhaust'}
                      onChange={(on) => setTool('exhaust', on)}
                      label={tools.exhaust.label || 'Udsugning'}
                    />
                  )}
                  {tools?.air?.configured && (
                    <Switch
                      checked={Boolean(tools.air.on)}
                      disabled={idle && busy !== 'tool-air'}
                      onChange={(on) => setTool('air', on)}
                      label={tools.air.label || 'Luft'}
                    />
                  )}
                </Section>
              )}

              <Section
                title="Kamera"
                actions={
                  <IconButton
                    label="Opdatér kamerabillede"
                    onClick={() => {
                      setCamError(false);
                      setCamNonce(Date.now());
                    }}
                  >
                    <RefreshCw size={16} />
                  </IconButton>
                }
              >
                <div className="cam-frame">
                  {!tools?.camera?.configured ? (
                    <div className="cam-fallback">Kamera er ikke sat op endnu.</div>
                  ) : camError ? (
                    <div className="cam-fallback">Ingen forbindelse til kameraet.</div>
                  ) : (
                    <img
                      src={`/api/laser/camera/still?t=${camNonce}`}
                      alt="Kamerabillede over laserbordet"
                      onError={() => setCamError(true)}
                    />
                  )}
                </div>
              </Section>
            </>
          ) : (
            <Section title={`Skærekø (${vinyl?.jobs?.length ?? 0})`}>
              {!vinyl?.jobs?.length ? (
                <Empty
                  title="Skærekøen er tom"
                  action={
                    <Button onClick={() => ui.set({ remote: false })}>
                      Åbn tegnebordet
                    </Button>
                  }
                >
                  Åbn tegnebordet for at forberede et nyt foliejob.
                </Empty>
              ) : (
                <ul className="list">
                  {vinyl.jobs.map((vjob, idx) => {
                    const pct = vjob.total > 0 ? Math.min(100, (vjob.progress / vjob.total) * 100) : 0;
                    const isRunning = vjob.stage === 'sending';
                    const firstReadyIdx = vinyl.jobs.findIndex((j) => j.stage === 'ready');
                    return (
                      <li key={vjob.id} className="lib-row">
                        <div className="row spread">
                          <strong className="ellipsis">{vjob.name}</strong>
                          <span className="muted">{VINYL_STAGE[vjob.stage] ?? vjob.stage}</span>
                        </div>
                        <div className="progress-track">
                          <span className="progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
                        </div>
                        <div className="row">
                          {!isRunning ? (
                            <Button
                              size="lg"
                              variant={idx === firstReadyIdx ? 'primary' : 'default'}
                              className="grow"
                              icon={<Play size={17} />}
                              busy={vinylBusyId === `s-${vjob.id}`}
                              disabled={vinylBusyId !== null}
                              onClick={() => void vinylAct(`s-${vjob.id}`, () => api.startVinylJob(vjob.id), `Starter »${vjob.name}«.`)}
                            >
                              Start skæring
                            </Button>
                          ) : (
                            <Button
                              size="lg"
                              variant="stop"
                              className="grow"
                              icon={<Square size={17} fill="currentColor" />}
                              busy={vinylBusyId === `x-${vjob.id}`}
                              onClick={() => void vinylAct(`x-${vjob.id}`, () => api.stopVinylJob(vjob.id), 'Vinylskæreren er stoppet.')}
                            >
                              Stop
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
};
