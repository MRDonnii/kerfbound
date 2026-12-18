import React, { useState } from 'react';
import { Calculator, X } from 'lucide-react';
import { Bounds, MachineMode } from '../types';

interface Props {
  mode: MachineMode;
  bounds: Bounds | null;
  estimatedSeconds: number;
  onClose: () => void;
}

export const PricingModal: React.FC<Props> = ({ mode, bounds, estimatedSeconds, onClose }) => {
  const [matPriceSqm, setMatPriceSqm] = useState(mode === 'laser' ? 140 : 75);
  const [wastePct, setWastePct] = useState(15);
  const [machineRateMin, setMachineRateMin] = useState(mode === 'laser' ? 3.5 : 2.5);
  const [setupFee, setSetupFee] = useState(25);
  const [markupPct, setMarkupPct] = useState(40);
  const [includeVat, setIncludeVat] = useState(true);
  const [qty, setQty] = useState(1);

  const w = bounds ? bounds.width : 0;
  const h = bounds ? bounds.height : 0;
  const sqm = ((w * h) / 1_000_000) * (1 + wastePct / 100);
  const matCost = sqm * matPriceSqm * qty;
  const runMins = (estimatedSeconds / 60) * qty;
  const machineCost = runMins * machineRateMin;
  const baseCost = matCost + machineCost + setupFee;
  const exVat = baseCost * (1 + markupPct / 100);
  const total = includeVat ? exVat * 1.25 : exVat;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(520px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Calculator size={16} color="var(--accent)" />
            Pris- &amp; Tilbudsberegner ({mode === 'laser' ? 'Laser' : 'Vinyl'})
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="card">
            <div className="row-between" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              <span>Emne-mål: <strong>{(w / 10).toFixed(1)} × {(h / 10).toFixed(1)} cm</strong></span>
              <span>Tid pr. stk: <strong>{(estimatedSeconds / 60).toFixed(1)} min</strong></span>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Antal stk.</label>
              <input type="number" min={1} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))} />
            </div>
            <div className="field">
              <label>Materialepris (kr/m²)</label>
              <input type="number" min={0} value={matPriceSqm} onChange={(e) => setMatPriceSqm(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Spild-tillæg (%)</label>
              <input type="number" min={0} max={100} value={wastePct} onChange={(e) => setWastePct(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Maskintime / minutpris (kr/min)</label>
              <input type="number" step={0.5} min={0} value={machineRateMin} onChange={(e) => setMachineRateMin(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Opstart / opsætning (kr)</label>
              <input type="number" min={0} value={setupFee} onChange={(e) => setSetupFee(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Avance (%)</label>
              <input type="number" min={0} value={markupPct} onChange={(e) => setMarkupPct(Number(e.target.value) || 0)} />
            </div>
          </div>

          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input type="checkbox" checked={includeVat} onChange={(e) => setIncludeVat(e.target.checked)} />
            Inkludér 25 % dansk moms
          </label>

          <div className="card" style={{ borderColor: 'var(--accent)' }}>
            <div className="row-between" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              <span>Materiale ({(sqm * qty).toFixed(3)} m²)</span>
              <span>{matCost.toFixed(2)} kr</span>
            </div>
            <div className="row-between" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              <span>Maskintid ({runMins.toFixed(1)} min)</span>
              <span>{machineCost.toFixed(2)} kr</span>
            </div>
            <div className="row-between" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              <span>Kostpris inkl. opstart</span>
              <span>{baseCost.toFixed(2)} kr</span>
            </div>
            <div className="row-between" style={{ fontSize: 16, fontWeight: 700, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <span>Vejl. pris {includeVat ? '(inkl. moms)' : '(ekskl. moms)'}</span>
              <span style={{ color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                {total.toFixed(2)} kr
              </span>
            </div>
            {qty > 1 && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                ({(total / qty).toFixed(2)} kr / stk)
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
