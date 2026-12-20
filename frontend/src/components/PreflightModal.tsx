import React from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldCheck, X, XCircle } from 'lucide-react';
import { CadShape, LaserJobOptions, LaserView, LayerConfig, MachineMode, SystemStatus, VinylConfig } from '../types';
import { getSelectionBounds } from '../geometry';

interface Props {
  mode: MachineMode;
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  laserOptions: LaserJobOptions;
  vinylConfig: VinylConfig;
  laser: LaserView | null;
  vinyl: SystemStatus | null;
  onEnableAirAssist: () => void;
  onEnableTabs: () => void;
  onToggleMirror: () => void;
  onOpenPreview: () => void;
  onClose: () => void;
}

interface CheckItem {
  label: string;
  detail: string;
  level: 'ok' | 'warn' | 'err';
  actionLabel?: string;
  onAction?: () => void;
}

export const PreflightModal: React.FC<Props> = ({
  mode,
  shapes,
  layers,
  laserOptions,
  vinylConfig,
  laser,
  vinyl,
  onEnableAirAssist,
  onEnableTabs,
  onToggleMirror,
  onOpenPreview,
  onClose,
}) => {
  const active = shapes.filter((s) => !s.hidden);
  const b = getSelectionBounds(active);
  const checks: CheckItem[] = [];

  if (active.length === 0) {
    checks.push({
      label: 'Designindhold',
      detail: 'Arbejdsfladen er tom. Tegn eller importér noget først.',
      level: 'err',
    });
  } else {
    checks.push({
      label: 'Designindhold',
      detail: `${active.length} aktivt objekt(er) klar.`,
      level: 'ok',
    });
  }

  const textCount = active.filter((s) => s.kind === 'text').length;
  if (textCount > 0) {
    checks.push({
      label: 'Tekst-vektorisering',
      detail: `${textCount} tekst-objekt(er) vektoriseres automatisk til TrueType ved eksport og kørsel.`,
      level: 'ok',
    });
  }

  if (mode === 'laser') {
    if (b) {
      const fits = b.minX >= -1 && b.minY >= -1 && b.maxX <= laserOptions.bedWidth + 1 && b.maxY <= laserOptions.bedHeight + 1;
      checks.push({
        label: 'Arbejdsområde (Bed)',
        detail: fits
          ? `Designet (${Math.round(b.width)}×${Math.round(b.height)} mm) ligger inden for ${laserOptions.bedWidth}×${laserOptions.bedHeight} mm.`
          : `Designet stikker uden for ${laserOptions.bedWidth}×${laserOptions.bedHeight} mm!`,
        level: fits ? 'ok' : 'err',
      });
    }

    const usedLayers = Array.from(new Set(active.map((s) => s.layerId))).map((id) => layers[id]).filter(Boolean);
    const cutLayers = usedLayers.filter((l) => l.mode === 'line' && l.power >= 65);
    const missingAir = cutLayers.some((l) => !l.airAssist);
    const missingTabs = cutLayers.some((l) => !l.tabsEnabled);

    if (cutLayers.length > 0) {
      checks.push({
        label: 'Air Assist på skærelag',
        detail: missingAir ? 'Mindst ét kraftigt skærelag mangler Air Assist (risiko for brandmærker/flamme).' : 'Air Assist er aktivt på skærelag.',
        level: missingAir ? 'warn' : 'ok',
        actionLabel: missingAir ? 'Slå til' : undefined,
        onAction: missingAir ? onEnableAirAssist : undefined,
      });
      checks.push({
        label: 'Tabs / Broer på skærelag',
        detail: missingTabs ? 'Skærelag mangler Tabs — små emner kan falde ned og flytte sig.' : 'Tabs er aktiveret på skærelag.',
        level: missingTabs ? 'warn' : 'ok',
        actionLabel: missingTabs ? 'Slå til' : undefined,
        onAction: missingTabs ? onEnableTabs : undefined,
      });
    }

    checks.push({
      label: 'USB / Laser-forbindelse',
      detail: laser?.connected ? 'Laser er tilsluttet og klar.' : 'Laser er offline (du kan stadig forhåndsvise og eksportere G-code).',
      level: laser?.connected ? 'ok' : 'warn',
    });
    if (laser?.connected) {
      checks.push({
        label: 'Homing',
        detail: laser.homed ? 'Laseren er homed.' : 'Laseren er ikke homed endnu (anbefales ved Absolute Coords).',
        level: laser.homed ? 'ok' : 'warn',
      });
    }
  } else {
    if (b) {
      const totalW = b.width * vinylConfig.columns + Math.max(0, vinylConfig.columns - 1) * vinylConfig.spacing + vinylConfig.weed * 2;
      const fitsW = totalW <= vinylConfig.areaX + 1;
      checks.push({
        label: 'Foliebredde',
        detail: fitsW
          ? `Opgaven (${Math.round(totalW)} mm) passer på ${vinylConfig.areaX} mm folie.`
          : `Opgaven (${Math.round(totalW)} mm) er bredere end folien (${vinylConfig.areaX} mm)! Brug Bane-deling eller smallere layout.`,
        level: fitsW ? 'ok' : 'err',
      });
    }

    checks.push({
      label: 'Spejlvending (HTV)',
      detail: vinylConfig.mirrorX
        ? 'Spejlvending er TIL (rigtigt til T-shirt / HTV flex).'
        : 'Spejlvending er FRA (rigtigt til klistermærke-vinyl / Oracal 651).',
      level: 'ok',
      actionLabel: vinylConfig.mirrorX ? 'Slå fra' : 'Spejlvend (HTV)',
      onAction: onToggleMirror,
    });

    checks.push({
      label: 'Overcut & afpilningsmargen',
      detail: `Overcut: ${vinylConfig.overcut} mm · Afpilningsmargen: ${vinylConfig.weed} mm.`,
      level: vinylConfig.overcut > 0 ? 'ok' : 'warn',
    });

    checks.push({
      label: 'USB / Vinylplotter-forbindelse',
      detail: vinyl?.connected ? 'Megacut vinylplotter er tilsluttet og klar.' : 'Vinylplotter er offline (du kan stadig forhåndsvise og pakke opgaven).',
      level: vinyl?.connected ? 'ok' : 'warn',
    });
  }

  const hasErr = checks.some((c) => c.level === 'err');
  const hasWarn = checks.some((c) => c.level === 'warn');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="row" style={{ fontWeight: 600 }}>
            <ShieldCheck size={16} color={hasErr ? '#f87171' : hasWarn ? '#fbbf24' : '#4ade80'} />
            Kvalitetstjek / Pre-flight ({mode === 'laser' ? 'Laser' : 'Vinyl'})
          </div>
          <button className="btn btn-icon btn-ghost" onClick={onClose} title="Luk">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {checks.map((c, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '9px 10px',
                borderRadius: 7,
                background: 'rgba(255,255,255,0.04)',
                border: `1px solid ${c.level === 'err' ? 'rgba(239,68,68,0.45)' : c.level === 'warn' ? 'rgba(245,158,11,0.35)' : 'rgba(34,197,94,0.3)'}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                {c.level === 'ok' && <CheckCircle2 size={15} color="#4ade80" style={{ flexShrink: 0, marginTop: 1 }} />}
                {c.level === 'warn' && <AlertTriangle size={15} color="#fbbf24" style={{ flexShrink: 0, marginTop: 1 }} />}
                {c.level === 'err' && <XCircle size={15} color="#f87171" style={{ flexShrink: 0, marginTop: 1 }} />}
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{c.label}</div>
                  <div style={{ fontSize: 11.5, opacity: 0.78 }}>{c.detail}</div>
                </div>
              </div>
              {c.actionLabel && c.onAction && (
                <button className="btn" style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap' }} onClick={c.onAction}>
                  {c.actionLabel}
                </button>
              )}
            </div>
          ))}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <button className="btn" onClick={onClose}>Luk</button>
            <button
              className="btn btn-primary"
              disabled={hasErr}
              onClick={() => {
                onClose();
                onOpenPreview();
              }}
            >
              <Play size={13} /> Åbn forhåndsvisning
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
