import { useEffect, useState } from 'react';
import { Crosshair, RefreshCw, RotateCcw, Settings } from 'lucide-react';
import { useMachine } from '../state/machine';
import { ui, openModal, useUi } from '../state/ui';
import { CameraCalibration, Point } from '../types';
import { Button, cx, formatNumber, NumberField, Section, Switch } from '../ui';
import './panels.css';

const CAL_KEY = 'kerfbound-camera-cal-v1';

const DEFAULT_CAL: CameraCalibration = {
  opacity: 0.45,
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  flipX: false,
  flipY: false,
  quad: null,
};

function readCalibration(): CameraCalibration {
  try {
    const raw = JSON.parse(localStorage.getItem(CAL_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      return { ...DEFAULT_CAL, ...raw };
    }
  } catch { /* ignore */ }
  return DEFAULT_CAL;
}

const CORNER_LABELS = ['Øverst venstre', 'Øverst højre', 'Nederst højre', 'Nederst venstre'];

export const CameraPanel = () => {
  const { overlay, nonce } = useUi((s) => ({ overlay: s.cameraOverlay, nonce: s.cameraNonce }));
  const camConfigured = useMachine((s) => s.tools?.camera?.configured === true);
  const [cal, setCal] = useState<CameraCalibration>(readCalibration);
  const [liveRefresh, setLiveRefresh] = useState(false);
  const [imgNonce, setImgNonce] = useState(() => Date.now());
  const [imgError, setImgError] = useState(false);
  const [pickingQuad, setPickingQuad] = useState(false);
  const [pickedPts, setPickedPts] = useState<Point[]>([]);

  const saveCalibration = (next: CameraCalibration) => {
    setCal(next);
    try {
      localStorage.setItem(CAL_KEY, JSON.stringify(next));
    } catch { /* privat vindue */ }
    window.dispatchEvent(new Event('kerfbound-camera-cal'));
  };

  const patchCal = (patch: Partial<CameraCalibration>) => saveCalibration({ ...cal, ...patch });

  const refreshNow = () => {
    const now = Date.now();
    setImgError(false);
    setImgNonce(now);
    ui.set({ cameraNonce: nonce + 1 });
  };

  useEffect(() => {
    if (!liveRefresh) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setImgError(false);
      setImgNonce(Date.now());
      ui.set((s) => ({ cameraNonce: s.cameraNonce + 1 }));
    }, 3000);
    return () => window.clearInterval(id);
  }, [liveRefresh]);

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!pickingQuad) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pt: Point = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
    const next = [...pickedPts, pt];
    if (next.length >= 4) {
      patchCal({ quad: next.slice(0, 4) as [Point, Point, Point, Point] });
      setPickingQuad(false);
      setPickedPts([]);
    } else {
      setPickedPts(next);
    }
  };

  return (
    <div className="panel-stack">
      <Section title="Kamera på bordet">
        <div className={cx('cam-frame', pickingQuad && 'is-picking')}>
          {!camConfigured ? (
            <div className="cam-fallback">
              <span>Kamera er ikke sat op endnu.</span>
              <Button size="sm" icon={<Settings size={14} />} onClick={() => openModal('settings', 'equipment')}>
                Opsætning
              </Button>
            </div>
          ) : imgError ? (
            <div className="cam-fallback">
              <span>Ingen forbindelse til kameraet.</span>
              <Button size="sm" icon={<Settings size={14} />} onClick={() => openModal('settings', 'equipment')}>
                Indstillinger
              </Button>
            </div>
          ) : (
            <img
              src={`/api/laser/camera/still?t=${imgNonce}`}
              alt="Kamerabillede over laserbordet"
              onClick={handleImageClick}
              onError={() => setImgError(true)}
            />
          )}
          {(pickingQuad ? pickedPts : cal.quad ?? []).map((pt, idx) => (
            <span
              key={idx}
              className="cam-point"
              style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
            >
              {idx + 1}
            </span>
          ))}
        </div>

        {pickingQuad && (
          <small>
            Tryk på hjørne {pickedPts.length + 1} af 4: <strong>{CORNER_LABELS[pickedPts.length]}</strong>
          </small>
        )}

        <Switch
          checked={overlay}
          onChange={(cameraOverlay) => ui.set({ cameraOverlay })}
          label="Vis kamerabillede på bordet"
        />
        <Switch
          checked={liveRefresh}
          onChange={setLiveRefresh}
          label="Opdatér løbende hvert 3. sekund"
        />

        <div className="grid-2">
          <Button variant="primary" icon={<RefreshCw size={15} />} onClick={refreshNow}>
            Opdatér billede nu
          </Button>
          <Button
            icon={<Crosshair size={15} />}
            pressed={pickingQuad}
            disabled={imgError}
            onClick={() => {
              setPickedPts([]);
              setPickingQuad((v) => !v);
            }}
          >
            4-punkts hjørner
          </Button>
        </div>
      </Section>

      <Section
        title="Justering"
        actions={
          <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => saveCalibration(DEFAULT_CAL)}>
            Nulstil
          </Button>
        }
      >
        <div className="stack">
          <div className="slider-head">
            <label htmlFor="cam-opacity">Gennemsigtighed</label>
            <strong>{formatNumber(cal.opacity * 100, 0)} %</strong>
          </div>
          <input
            id="cam-opacity"
            type="range"
            min={0.1}
            max={0.95}
            step={0.05}
            value={cal.opacity}
            onChange={(e) => patchCal({ opacity: Number(e.target.value) })}
          />
        </div>

        <div className="grid-2">
          <NumberField
            label="Forskydning X"
            unit="mm"
            min={-500}
            max={500}
            step={1}
            digits={1}
            value={cal.offsetX}
            onChange={(offsetX) => patchCal({ offsetX })}
          />
          <NumberField
            label="Forskydning Y"
            unit="mm"
            min={-500}
            max={500}
            step={1}
            digits={1}
            value={cal.offsetY}
            onChange={(offsetY) => patchCal({ offsetY })}
          />
          <NumberField
            label="Skalering X"
            min={0.5}
            max={1.5}
            step={0.01}
            digits={2}
            value={cal.scaleX}
            onChange={(scaleX) => patchCal({ scaleX })}
          />
          <NumberField
            label="Skalering Y"
            min={0.5}
            max={1.5}
            step={0.01}
            digits={2}
            value={cal.scaleY}
            onChange={(scaleY) => patchCal({ scaleY })}
          />
        </div>

        <Switch
          checked={cal.flipX}
          onChange={(flipX) => patchCal({ flipX })}
          label="Spejl vandret"
        />
        <Switch
          checked={cal.flipY}
          onChange={(flipY) => patchCal({ flipY })}
          label="Spejl lodret"
        />
      </Section>
    </div>
  );
};
