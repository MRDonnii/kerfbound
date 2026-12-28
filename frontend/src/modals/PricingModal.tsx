import React, { useEffect, useMemo, useState } from 'react';
import { getSelectionBounds } from '../geometry/shapes';
import { buildVinylDesign } from '../geometry/vinylCam';
import { useMode, useWork } from '../state/doc';
import { planLaserJob } from '../state/jobs';
import { notify } from '../state/ui';
import { ensureTextOutlines } from '../textOutline';
import {
  Button,
  Modal,
  Notice,
  NumberField,
  Section,
  Switch,
  copyText,
  formatDuration,
  formatNumber,
} from '../ui';

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const kr = (value: number) => `${formatNumber(value, 2)} kr.`;

export const PricingModal: React.FC<{ detail?: string; onClose: () => void }> = ({ onClose }) => {
  const mode = useMode();
  const name = useWork((w) => w.name);
  const notes = useWork((w) => w.notes);
  const shapes = useWork((w) => w.shapes);
  const layers = useWork((w) => w.layers);
  const vinyl = useWork((w) => w.vinyl);

  const [qty, setQty] = useState(1);
  const [matPriceSqm, setMatPriceSqm] = useState(mode === 'laser' ? 140 : 75);
  const [wastePct, setWastePct] = useState(15);
  const [hourlyRate, setHourlyRate] = useState(mode === 'laser' ? 210 : 150);
  const [setupFee, setSetupFee] = useState(25);
  const [markupPct, setMarkupPct] = useState(40);
  const [includeVat, setIncludeVat] = useState(true);

  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimatedSeconds, setEstimatedSeconds] = useState(0);
  const [vinylAreaM2, setVinylAreaM2] = useState<number | null>(null);

  const visibleShapes = useMemo(
    () => shapes.filter((s) => !s.hidden && layers[s.layerId]?.show !== false && layers[s.layerId]?.output && !layers[s.layerId]?.isTool),
    [shapes, layers]
  );
  const bounds = useMemo(() => getSelectionBounds(visibleShapes), [visibleShapes]);

  useEffect(() => {
    if (!visibleShapes.length) {
      setEstimatedSeconds(0);
      setVinylAreaM2(null);
      setEstimateError(null);
      setEstimating(false);
      return;
    }

    const ctl = new AbortController();
    let cancelled = false;
    setEstimating(true);
    setEstimateError(null);

    if (mode === 'laser') {
      planLaserJob(ctl.signal)
        .then((plan) => {
          if (cancelled) return;
          setEstimatedSeconds(plan.result.estimatedSeconds || 0);
          setVinylAreaM2(null);
          if (plan.result.blocked && plan.result.warnings.length) {
            setEstimateError(plan.result.warnings[0]);
          }
        })
        .catch((err) => {
          if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
          setEstimatedSeconds(0);
          setEstimateError(err instanceof Error ? err.message : 'Skæretiden kunne ikke beregnes.');
        })
        .finally(() => {
          if (!cancelled) setEstimating(false);
        });
    } else {
      ensureTextOutlines(visibleShapes)
        .then(() => {
          if (cancelled) return;
          const res = buildVinylDesign(shapes, { ...vinyl, copies: 1, columns: 1 }, layers);
          setEstimatedSeconds(res.estimatedSeconds || 0);
          setVinylAreaM2(res.areaM2 > 0 ? res.areaM2 : null);
          if (res.blocked && res.warnings.length) {
            setEstimateError(res.warnings[0]);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setEstimatedSeconds(0);
          setEstimateError(err instanceof Error ? err.message : 'Skæretiden kunne ikke beregnes.');
        })
        .finally(() => {
          if (!cancelled) setEstimating(false);
        });
    }

    return () => {
      cancelled = true;
      ctl.abort();
    };
  }, [mode, shapes, layers, vinyl, visibleShapes]);

  const widthMm = bounds?.width ?? 0;
  const heightMm = bounds?.height ?? 0;
  const baseAreaM2 = vinylAreaM2 ?? (widthMm * heightMm) / 1_000_000;
  const areaPerPiece = baseAreaM2 * (1 + wastePct / 100);
  const totalArea = areaPerPiece * qty;

  const matCost = totalArea * matPriceSqm;
  const totalSeconds = estimatedSeconds * qty;
  const laborCost = (totalSeconds / 3600) * hourlyRate;
  const costBeforeMarkup = matCost + laborCost + setupFee;
  const exVat = costBeforeMarkup * (1 + markupPct / 100);
  const vat = exVat * 0.25;
  const total = includeVat ? exVat + vat : exVat;
  const unitExVat = exVat / qty;
  const unitTotal = total / qty;

  const modeLabel = mode === 'laser' ? 'Laser' : 'Vinyl';
  const sizeText = `${formatNumber(widthMm, 1)} × ${formatNumber(heightMm, 1)} mm`;

  const buildQuoteText = () => {
    const lines = [
      `Tilbud · ${name}`,
      `Maskine: ${modeLabel}`,
      `Mål: ${sizeText}`,
      `Antal: ${formatNumber(qty, 0)} stk.`,
      `Estimeret skæretid: ${formatDuration(totalSeconds)} (${formatDuration(estimatedSeconds)} pr. stk.)`,
      `Materialeforbrug: ${formatNumber(totalArea, 3)} m² (${kr(matCost)})`,
      `Maskine og arbejde: ${kr(laborCost)}`,
      `Opstartsgebyr: ${kr(setupFee)}`,
      `Stykpris ekskl. moms: ${kr(unitExVat)}`,
      `Samlet pris ekskl. moms: ${kr(exVat)}`,
    ];
    if (includeVat) {
      lines.push(`Moms (25 %): ${kr(vat)}`);
      lines.push(`Stykpris inkl. moms: ${kr(unitTotal)}`);
      lines.push(`Samlet pris inkl. moms: ${kr(total)}`);
    }
    if (notes.trim()) {
      lines.push('', `Noter: ${notes.trim()}`);
    }
    return lines.join('\n');
  };

  const handleCopy = async () => {
    const ok = await copyText(buildQuoteText());
    notify(ok ? 'Tilbudsteksten er kopieret.' : 'Kunne ikke kopiere tilbudsteksten.', ok ? 'ok' : 'warn');
  };

  const handlePrint = () => {
    const win = window.open('', '_blank', 'width=760,height=900');
    if (!win) {
      notify('Browseren blokerede udskriftsvinduet. Tillad pop-op-vinduer, og prøv igen.', 'warn');
      return;
    }
    const today = new Date().toLocaleDateString('da-DK', { day: 'numeric', month: 'long', year: 'numeric' });
    const html = `<!doctype html>
<html lang="da">
<head>
<meta charset="utf-8" />
<title>Ordreark · ${escapeHtml(name)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #171b18; margin: 36px; line-height: 1.5; }
  h1 { margin: 0 0 4px; font-size: 24px; }
  .sub { color: #525c54; margin-bottom: 24px; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0 24px; }
  th, td { padding: 8px 6px; border-bottom: 1px solid #d5dbd2; text-align: left; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.total td { font-weight: 700; font-size: 16px; border-top: 2px solid #171b18; border-bottom: 0; }
  .notes { margin-top: 24px; padding-top: 16px; border-top: 1px solid #d5dbd2; white-space: pre-wrap; }
  .actions { margin-top: 28px; }
  @media print { .actions { display: none; } body { margin: 18px; } }
</style>
</head>
<body>
  <h1>Ordreark · ${escapeHtml(name)}</h1>
  <div class="sub">${escapeHtml(modeLabel)} · ${escapeHtml(today)}</div>
  <table>
    <tbody>
      <tr><th>Mål</th><td class="num">${escapeHtml(sizeText)}</td></tr>
      <tr><th>Antal</th><td class="num">${escapeHtml(formatNumber(qty, 0))} stk.</td></tr>
      <tr><th>Tid pr. stk.</th><td class="num">${escapeHtml(formatDuration(estimatedSeconds))}</td></tr>
      <tr><th>Samlet tid</th><td class="num">${escapeHtml(formatDuration(totalSeconds))}</td></tr>
      <tr><th>Materiale (${escapeHtml(formatNumber(totalArea, 3))} m²)</th><td class="num">${escapeHtml(kr(matCost))}</td></tr>
      <tr><th>Maskine og arbejde (${escapeHtml(formatNumber(hourlyRate, 0))} kr./time)</th><td class="num">${escapeHtml(kr(laborCost))}</td></tr>
      <tr><th>Opstartsgebyr</th><td class="num">${escapeHtml(kr(setupFee))}</td></tr>
      <tr><th>Avance (${escapeHtml(formatNumber(markupPct, 0))} %)</th><td class="num">${escapeHtml(kr(exVat - costBeforeMarkup))}</td></tr>
      <tr><th>Pris ekskl. moms</th><td class="num">${escapeHtml(kr(exVat))}</td></tr>
      ${includeVat ? `<tr><th>Moms (25 %)</th><td class="num">${escapeHtml(kr(vat))}</td></tr>` : ''}
      <tr><th>Stykpris ${includeVat ? 'inkl. moms' : 'ekskl. moms'}</th><td class="num">${escapeHtml(kr(unitTotal))}</td></tr>
      <tr class="total"><td>Samlet pris ${includeVat ? 'inkl. moms' : 'ekskl. moms'}</td><td class="num">${escapeHtml(kr(total))}</td></tr>
    </tbody>
  </table>
  ${notes.trim() ? `<div class="notes"><strong>Projektnoter</strong><br />${escapeHtml(notes.trim())}</div>` : ''}
  <div class="actions"><button onclick="window.print()">Udskriv ordreark</button></div>
</body>
</html>`;
    win.document.open();
    win.document.write(html);
    win.document.close();
  };

  return (
    <Modal
      title={`Pris og tilbud · ${modeLabel}`}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button onClick={handlePrint}>Udskriv ordreark</Button>
          <Button variant="primary" onClick={() => void handleCopy()}>
            Kopiér tilbudstekst
          </Button>
        </>
      }
    >
      <div className="stack">
        <Section title="Projektgrundlag">
          <dl className="facts">
            <dt>Projekt</dt>
            <dd>{name}</dd>
            <dt>Tegningens mål</dt>
            <dd>{sizeText}</dd>
            <dt>Tid pr. stk.</dt>
            <dd>{estimating ? 'Beregner …' : formatDuration(estimatedSeconds)}</dd>
            <dt>Samlet tid</dt>
            <dd>{estimating ? 'Beregner …' : formatDuration(totalSeconds)}</dd>
          </dl>
          {estimateError && <Notice tone="warn">{estimateError}</Notice>}
        </Section>

        <Section title="Satser og antal">
          <div className="grid-2">
            <NumberField
              label="Antal"
              unit="stk."
              min={1}
              max={10000}
              step={1}
              digits={0}
              value={qty}
              onChange={(v) => setQty(Math.max(1, Math.round(v)))}
            />
            <NumberField
              label="Materialepris"
              unit="kr./m²"
              min={0}
              step={10}
              digits={0}
              value={matPriceSqm}
              onChange={setMatPriceSqm}
            />
            <NumberField
              label="Timepris (maskine og arbejde)"
              unit="kr./time"
              min={0}
              step={25}
              digits={0}
              value={hourlyRate}
              onChange={setHourlyRate}
            />
            <NumberField
              label="Opstartsgebyr"
              unit="kr."
              min={0}
              step={10}
              digits={0}
              value={setupFee}
              onChange={setSetupFee}
            />
            <NumberField
              label="Spildtillæg"
              unit="%"
              min={0}
              max={200}
              step={5}
              digits={0}
              value={wastePct}
              onChange={setWastePct}
            />
            <NumberField
              label="Avance"
              unit="%"
              min={0}
              max={500}
              step={5}
              digits={0}
              value={markupPct}
              onChange={setMarkupPct}
            />
          </div>
          <Switch label="Inkludér moms (25 %)" checked={includeVat} onChange={setIncludeVat} />
        </Section>

        <Section title="Beregnet pris">
          <dl className="facts">
            <dt>Materiale ({formatNumber(totalArea, 3)} m² inkl. spild)</dt>
            <dd>{kr(matCost)}</dd>
            <dt>Maskine og arbejde ({formatDuration(totalSeconds)})</dt>
            <dd>{kr(laborCost)}</dd>
            <dt>Opstartsgebyr</dt>
            <dd>{kr(setupFee)}</dd>
            <dt>Kostpris</dt>
            <dd>{kr(costBeforeMarkup)}</dd>
            <dt>Avance ({formatNumber(markupPct, 0)} %)</dt>
            <dd>{kr(exVat - costBeforeMarkup)}</dd>
            <dt>Samlet pris ekskl. moms</dt>
            <dd><strong>{kr(exVat)}</strong></dd>
            {includeVat && (
              <>
                <dt>Moms (25 %)</dt>
                <dd>{kr(vat)}</dd>
                <dt>Samlet pris inkl. moms</dt>
                <dd><strong>{kr(total)}</strong></dd>
              </>
            )}
            <dt>Stykpris ekskl. moms</dt>
            <dd>{kr(unitExVat)}</dd>
            {includeVat && (
              <>
                <dt>Stykpris inkl. moms</dt>
                <dd><strong>{kr(unitTotal)}</strong></dd>
              </>
            )}
          </dl>
        </Section>
      </div>
    </Modal>
  );
};
