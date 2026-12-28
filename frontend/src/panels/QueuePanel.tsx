import { useState } from 'react';
import { FolderOpen, Play, RotateCw, Square, Trash2 } from 'lucide-react';
import { api } from '../api';
import { DEFAULT_LASER_OPTIONS } from '../layers';
import { loadProject } from '../state/doc';
import { mayDiscard } from '../state/files';
import { machine, pokeRefresh, useMachine } from '../state/machine';
import { confirmDialog, notify, notifyError, openModal } from '../state/ui';
import { ParkedVinylJob } from '../types';
import { Button, cx, Empty, formatDate, formatNumber, IconButton, Notice, Section } from '../ui';
import './panels.css';

const STAGE_LABEL: Record<string, string> = {
  ready: 'Klar',
  sending: 'Skærer …',
  sent: 'Færdig',
  stopped: 'Stoppet',
  failed: 'Fejlet',
};

export const QueuePanel = () => {
  const jobs = useMachine((s) => s.vinyl?.jobs ?? []);
  const parked = useMachine((s) => s.parked);
  const [busyId, setBusyId] = useState<string | null>(null);

  const runJobAction = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusyId(key);
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyId(null);
      pokeRefresh();
    }
  };

  const openParked = async (item: ParkedVinylJob) => {
    if (!(await mayDiscard('vinyl'))) return;
    loadProject(
      {
        format: 'kerfbound-v2',
        name: item.name,
        mode: 'vinyl',
        shapes: item.shapes,
        layers: {},
        vinyl: item.config,
        laserOptions: DEFAULT_LASER_OPTIONS,
      },
      true
    );
    notify(`Åbnede »${item.name}« på bordet.`);
  };

  const deleteParked = async (item: ParkedVinylJob) => {
    const ok = await confirmDialog({
      title: `Slet »${item.name}«?`,
      body: 'Den parkerede opgave slettes fra Pi’en.',
      confirm: 'Slet',
      danger: true,
    });
    if (!ok) return;
    await runJobAction(`park-${item.id}`, async () => {
      const next = await api.deleteVinylArchive(item.id);
      if (Array.isArray(next)) machine.set({ parked: next });
    }, `»${item.name}« er slettet.`);
  };

  return (
    <div className="panel-stack">
      <Section title={`Skærekø (${jobs.length})`}>
        {jobs.length === 0 ? (
          <Empty
            title="Skærekøen er tom"
            action={
              <Button variant="primary" onClick={() => openModal('preview')}>
                Forhåndsvis og læg i kø
              </Button>
            }
          >
            Åbn forhåndsvisningen fra Folie-fanen for at lægge et job i køen.
          </Empty>
        ) : (
          <ul className="list">
            {jobs.map((job, idx) => {
              const firstReadyIdx = jobs.findIndex((j) => j.stage === 'ready');
              const pct = job.total > 0 ? Math.min(100, Math.max(0, (job.progress / job.total) * 100)) : 0;
              const isRunning = job.stage === 'sending';
              const isDone = job.stage === 'sent';
              const isError = job.stage === 'failed';
              return (
                <li key={job.id} className="lib-row">
                  <div className="row spread">
                    <strong className="ellipsis">{job.name}</strong>
                    <span className="muted num-text">{STAGE_LABEL[job.stage] ?? job.stage}</span>
                  </div>

                  <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
                    <span
                      className={cx('progress-fill', isDone && 'is-ok', isError && 'is-error')}
                      style={{ transform: `scaleX(${pct / 100})` }}
                    />
                  </div>

                  <small className="num-text">
                    {formatNumber(job.progress, 0)} / {formatNumber(job.total, 0)} ({formatNumber(pct, 0)} %)
                  </small>

                  {job.note && (
                    <Notice tone={isError ? 'error' : 'warn'}>{job.note}</Notice>
                  )}

                  <div className="row">
                    {!isRunning && (
                      <Button
                        size="sm"
                        variant={job.stage === 'ready' && idx === firstReadyIdx ? 'primary' : 'default'}
                        className="grow"
                        icon={isDone || job.stage === 'stopped' || isError ? <RotateCw size={13} /> : <Play size={13} />}
                        busy={busyId === `start-${job.id}`}
                        disabled={busyId !== null}
                        onClick={() => void runJobAction(`start-${job.id}`, () => api.startVinylJob(job.id), `Starter »${job.name}«.`)}
                      >
                        {isDone || job.stage === 'stopped' || isError ? 'Kør igen' : 'Start'}
                      </Button>
                    )}
                    {isRunning && (
                      <Button
                        size="sm"
                        variant="stop"
                        className="grow"
                        icon={<Square size={13} fill="currentColor" />}
                        busy={busyId === `stop-${job.id}`}
                        onClick={() => void runJobAction(`stop-${job.id}`, () => api.stopVinylJob(job.id), 'Vinylskæreren er stoppet.')}
                      >
                        Stop
                      </Button>
                    )}
                    <IconButton
                      size="sm"
                      variant="danger"
                      label={`Fjern ${job.name}`}
                      disabled={isRunning || busyId !== null}
                      onClick={() => void runJobAction(`rm-${job.id}`, () => api.removeVinylJob(job.id), `»${job.name}« er fjernet fra køen.`)}
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={`Parkerede opgaver (${parked.length})`}>
        {parked.length === 0 ? (
          <p className="muted">Ingen parkerede opgaver endnu. Brug »Parkér til senere« under Folie.</p>
        ) : (
          <ul className="list">
            {parked.map((item) => (
              <li key={item.id} className="lib-row">
                <div className="row spread">
                  <strong className="ellipsis">{item.name}</strong>
                  <small className="num-text">{formatNumber(item.config.areaX, 0)} mm</small>
                </div>
                <small>
                  {item.shapes.length} figurer · {formatDate(item.savedAt)}
                </small>
                <div className="row">
                  <Button size="sm" className="grow" icon={<FolderOpen size={13} />} onClick={() => void openParked(item)}>
                    Åbn på bordet
                  </Button>
                  <IconButton
                    size="sm"
                    variant="danger"
                    label={`Slet ${item.name}`}
                    disabled={busyId !== null}
                    onClick={() => void deleteParked(item)}
                  >
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
};
