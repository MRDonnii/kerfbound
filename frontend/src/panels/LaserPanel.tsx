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
  MapPin,
  RefreshCw,
  ScanLine,
  Settings,
  Trash2,
} from 'lucide-react';
import { updateLaserOptions, useWork } from '../state/doc';
import { frameLaser } from '../state/jobs';
import {
  homeLaser,
  jogLaser,
  LASER_PHASE_TEXT,
  laserPhase,
  laserSetup,
  moveLaserTo,
  readLaser,
  setFocusDot,
  setOrigin,
  setTool,
  unlockLaser,
  useMachine,
} from '../state/machine';
import { notify, openModal, promptDialog } from '../state/ui';
import { OriginAnchor, StartFrom } from '../types';
import {
  Button,
  cx,
  Field,
  formatNumber,
  IconButton,
  Notice,
  NumberField,
  Section,
  Select,
  Switch,
} from '../ui';
import './panels.css';

const STEPS = [0.1, 1, 5, 10, 50, 100];

const ANCHOR_ITEMS: { id: OriginAnchor; label: string }[] = [
  { id: 'tl', label: 'Øverst venstre' },
  { id: 'tc', label: 'Øverst midt' },
  { id: 'tr', label: 'Øverst højre' },
  { id: 'ml', label: 'Midt venstre' },
  { id: 'mc', label: 'Midten' },
  { id: 'mr', label: 'Midt højre' },
  { id: 'bl', label: 'Nederst venstre' },
  { id: 'bc', label: 'Nederst midt' },
  { id: 'br', label: 'Nederst højre' },
];

const START_OPTIONS: { value: StartFrom; label: string }[] = [
  { value: 'absolute', label: 'Maskinens nulpunkt' },
  { value: 'user-origin', label: 'Gemt nulpunkt' },
  { value: 'current', label: 'Her hvor hovedet står' },
];

interface SavedPos {
  id: string;
  name: string;
  x: number;
  y: number;
}

const POS_KEY = 'kerfbound-saved-pos';

function loadSavedPositions(): SavedPos[] {
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export const LaserPanel = () => {
  const phase = useMachine(laserPhase);
  const { laser, tools, busy, bedWidth, bedHeight } = useMachine((s) => {
    const setup = laserSetup(s);
    return {
      laser: s.laser,
      tools: s.tools,
      busy: s.busy,
      bedWidth: setup.bedWidth,
      bedHeight: setup.bedHeight,
    };
  });
  const options = useWork((w) => w.laserOptions);
  const hasShapes = useWork((w) => w.shapes.length > 0);
  const [step, setStep] = useState(10);
  const [firePower, setFirePower] = useState(1.5);
  const [gotoX, setGotoX] = useState(0);
  const [gotoY, setGotoY] = useState(0);
  const [savedPos, setSavedPos] = useState<SavedPos[]>(loadSavedPositions);

  const pos = laser?.position?.machine ?? [0, 0, 0];
  const fireLeft = laser?.job?.fire_off_in_s ?? null;
  const fireLit = fireLeft !== null;
  const idle = busy !== null;
  const canMove = phase === 'ready' || phase === 'unhomed' || phase === 'unread';
  const dotCls =
    phase === 'ready'
      ? 'dot-ok'
      : phase === 'alarm' || phase === 'stopping'
      ? 'dot-error'
      : phase === 'running' || phase === 'homing' || phase === 'busy'
      ? 'dot-run'
      : phase === 'offline'
      ? ''
      : 'dot-warn';

  const savePositions = (next: SavedPos[]) => {
    setSavedPos(next);
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(next));
    } catch { /* privat vindue */ }
  };

  const addSavedPos = async () => {
    const name = await promptDialog({
      title: 'Gem position',
      confirm: 'Gem',
      input: {
        label: 'Navn på positionen',
        value: `Position ${savedPos.length + 1}`,
        placeholder: 'Fx Hjørne-skabelon',
      },
    });
    if (!name?.trim()) return;
    savePositions([...savedPos, { id: String(Date.now()), name: name.trim(), x: pos[0], y: pos[1] }]);
    notify(`Positionen »${name.trim()}« er gemt.`);
  };

  const exhaustOk = Boolean(tools?.exhaust?.configured);
  const airOk = Boolean(tools?.air?.configured);

  return (
    <div className="panel-stack">
      <Section title="Status">
        <div className="row spread">
          <span className="row">
            <span className={cx('dot', dotCls)} />
            <strong>{LASER_PHASE_TEXT[phase]}</strong>
          </span>
          <span className="mono num-text">
            X {formatNumber(pos[0], 1)} · Y {formatNumber(pos[1], 1)}
          </span>
        </div>

        {laser?.profile?.firmware && (
          <small className="mono">{laser.profile.firmware}</small>
        )}

        {phase === 'alarm' && (
          <Notice tone="error">
            Laseren står i alarm. Lås den op, og kør den hjem bagefter.
          </Notice>
        )}

        <div className="row-wrap">
          {phase === 'alarm' && (
            <Button
              variant="primary"
              icon={<LockOpen size={15} />}
              busy={busy === 'unlock'}
              disabled={idle}
              onClick={unlockLaser}
            >
              Lås op
            </Button>
          )}
          <Button
            variant={phase === 'unhomed' || phase === 'unread' ? 'primary' : 'default'}
            icon={<Home size={15} />}
            busy={busy === 'home'}
            disabled={idle || phase === 'offline'}
            onClick={homeLaser}
          >
            Kør hjem
          </Button>
          <Button
            icon={<RefreshCw size={15} />}
            busy={busy === 'read'}
            disabled={idle || phase === 'offline'}
            onClick={readLaser}
          >
            Læs opsætning
          </Button>
        </div>
      </Section>

      <Section title="Startpunkt">
        <Field label="Start fra">
          {({ id }) => (
            <Select
              id={id}
              value={options.startFrom}
              options={START_OPTIONS}
              onChange={(startFrom) => updateLaserOptions({ startFrom })}
            />
          )}
        </Field>

        {options.startFrom !== 'absolute' && (
          <div className="row spread">
            <span className="muted">Ankerpunkt</span>
            <div className="origin-grid" role="group" aria-label="Ankerpunkt">
              {ANCHOR_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="origin-cell"
                  title={item.label}
                  aria-label={item.label}
                  aria-pressed={options.originAnchor === item.id}
                  onClick={() => updateLaserOptions({ originAnchor: item.id })}
                />
              ))}
            </div>
          </div>
        )}

        {laser?.work_offset && (
          <small className="num-text">
            Gemt nulpunkt: X {formatNumber(laser.work_offset[0], 1)} · Y {formatNumber(laser.work_offset[1], 1)} mm
          </small>
        )}

        <div className="grid-2">
          <Button
            icon={<MapPin size={15} />}
            busy={busy === 'origin'}
            disabled={idle || phase === 'offline'}
            onClick={() => setOrigin('set')}
          >
            Sæt nulpunkt her
          </Button>
          <Button
            disabled={idle || phase === 'offline' || !laser?.work_offset}
            onClick={() => setOrigin('clear')}
          >
            Fjern nulpunkt
          </Button>
        </div>

        <Switch
          checked={options.returnToOrigin}
          onChange={(returnToOrigin) => updateLaserOptions({ returnToOrigin })}
          label="Kør tilbage efter job"
        />
        <Switch
          checked={Boolean(options.cutSelectedOnly)}
          onChange={(cutSelectedOnly) => updateLaserOptions({ cutSelectedOnly })}
          label="Skær kun det markerede"
        />
      </Section>

      <Section title="Flyt hovedet">
        <div className="jog-grid">
          <Button className="jog-diag" disabled={idle || !canMove} aria-label="Op og venstre" onClick={() => jogLaser(-1, 1, step)}>
            <ArrowUpLeft size={18} />
          </Button>
          <Button disabled={idle || !canMove} aria-label="Op (+Y)" onClick={() => jogLaser(0, 1, step)}>
            <ArrowUp size={20} />
          </Button>
          <Button className="jog-diag" disabled={idle || !canMove} aria-label="Op og højre" onClick={() => jogLaser(1, 1, step)}>
            <ArrowUpRight size={18} />
          </Button>
          <Button disabled={idle || !canMove} aria-label="Venstre (-X)" onClick={() => jogLaser(-1, 0, step)}>
            <ArrowLeft size={20} />
          </Button>
          <Button disabled={idle || phase === 'offline'} busy={busy === 'home'} aria-label="Kør hjem" onClick={homeLaser}>
            <Home size={18} />
          </Button>
          <Button disabled={idle || !canMove} aria-label="Højre (+X)" onClick={() => jogLaser(1, 0, step)}>
            <ArrowRight size={20} />
          </Button>
          <Button className="jog-diag" disabled={idle || !canMove} aria-label="Ned og venstre" onClick={() => jogLaser(-1, -1, step)}>
            <ArrowDownLeft size={18} />
          </Button>
          <Button disabled={idle || !canMove} aria-label="Ned (-Y)" onClick={() => jogLaser(0, -1, step)}>
            <ArrowDown size={20} />
          </Button>
          <Button className="jog-diag" disabled={idle || !canMove} aria-label="Ned og højre" onClick={() => jogLaser(1, -1, step)}>
            <ArrowDownRight size={18} />
          </Button>
        </div>

        <div className="step-grid" role="group" aria-label="Skridtlængde i mm">
          {STEPS.map((s) => (
            <Button
              key={s}
              size="sm"
              pressed={step === s}
              onClick={() => setStep(s)}
            >
              {formatNumber(s, 1)}
            </Button>
          ))}
        </div>

        <div className="grid-2">
          <NumberField
            label="Flyt til X"
            unit="mm"
            min={0}
            max={bedWidth}
            step={1}
            digits={1}
            value={gotoX}
            onChange={setGotoX}
          />
          <NumberField
            label="Flyt til Y"
            unit="mm"
            min={0}
            max={bedHeight}
            step={1}
            digits={1}
            value={gotoY}
            onChange={setGotoY}
          />
        </div>
        <Button
          disabled={idle || !canMove}
          busy={busy === 'move'}
          onClick={() => moveLaserTo(gotoX, gotoY)}
        >
          Flyt til X {formatNumber(gotoX, 1)} / Y {formatNumber(gotoY, 1)}
        </Button>
      </Section>

      <Section title="Prøve og fokus">
        <div className="grid-2">
          <Button
            variant={phase === 'ready' ? 'primary' : 'default'}
            icon={<ScanLine size={15} />}
            busy={busy === 'frame'}
            disabled={idle || phase !== 'ready' || !hasShapes}
            onClick={() => frameLaser(0)}
          >
            Kør rundt om motivet
          </Button>
          <Button
            disabled={idle || phase !== 'ready' || !hasShapes}
            onClick={() => frameLaser(1)}
            title="Kør rundt om motivet med 1 % markeringsstråle"
          >
            Med 1 % stråle
          </Button>
        </div>

        <div className="grid-2">
          <NumberField
            label="Fokus-styrke"
            unit="%"
            min={0.5}
            max={10}
            step={0.5}
            digits={1}
            value={firePower}
            onChange={setFirePower}
          />
          <Field label="Fokus-prik">
            {() => (
              <Button
                variant={fireLit ? 'danger' : 'default'}
                icon={<Crosshair size={15} />}
                busy={busy === 'fire'}
                disabled={idle && busy !== 'fire' || phase === 'offline'}
                onClick={() => setFocusDot(!fireLit, firePower)}
              >
                {fireLit ? 'Sluk prik' : 'Tænd prik'}
              </Button>
            )}
          </Field>
        </div>
        {fireLit && fireLeft !== null && (
          <small className="num-text">
            Fokus-prikken slukker af sig selv om {formatNumber(fireLeft, 0)} s.
          </small>
        )}
      </Section>

      <Section title="Udstyr">
        {!exhaustOk && !airOk ? (
          <Notice
            action={
              <Button size="sm" icon={<Settings size={14} />} onClick={() => openModal('settings', 'laser')}>
                Indstillinger
              </Button>
            }
          >
            Udsugning og luft er ikke sat op endnu.
          </Notice>
        ) : (
          <div className="stack">
            {exhaustOk ? (
              <Switch
                checked={Boolean(tools?.exhaust?.on)}
                disabled={idle && busy !== 'tool-exhaust'}
                onChange={(on) => setTool('exhaust', on)}
                label={tools?.exhaust?.label || 'Udsugning'}
              />
            ) : (
              <div className="row spread">
                <span className="muted">Udsugning er ikke sat op</span>
                <Button size="sm" onClick={() => openModal('settings', 'laser')}>Opsætning</Button>
              </div>
            )}
            {airOk ? (
              <Switch
                checked={Boolean(tools?.air?.on)}
                disabled={idle && busy !== 'tool-air'}
                onChange={(on) => setTool('air', on)}
                label={tools?.air?.label || 'Luft'}
              />
            ) : (
              <div className="row spread">
                <span className="muted">Luft er ikke sat op</span>
                <Button size="sm" onClick={() => openModal('settings', 'laser')}>Opsætning</Button>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section
        title="Gemte positioner"
        foldKey="laser.positions"
        defaultOpen={false}
        actions={
          <Button size="sm" icon={<MapPin size={13} />} disabled={phase === 'offline'} onClick={addSavedPos}>
            Gem nu
          </Button>
        }
      >
        {savedPos.length === 0 ? (
          <p className="muted">Gem faste punkter på bordet, fx skabeloner, så hovedet kan køre direkte dertil.</p>
        ) : (
          <ul className="list">
            {savedPos.map((p) => (
              <li key={p.id} className="list-row">
                <div className="list-main">
                  <span className="ellipsis">{p.name}</span>
                  <small className="num-text">X {formatNumber(p.x, 1)} · Y {formatNumber(p.y, 1)} mm</small>
                </div>
                <Button size="sm" disabled={idle || !canMove} onClick={() => moveLaserTo(p.x, p.y)}>
                  Kør til
                </Button>
                <IconButton
                  size="sm"
                  variant="danger"
                  label="Slet position"
                  onClick={() => savePositions(savedPos.filter((item) => item.id !== p.id))}
                >
                  <Trash2 size={13} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
};
