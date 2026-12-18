import React, { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Network, RefreshCw, X } from 'lucide-react';
import { api } from '../api';
import { NetworkInfo } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  initial: NetworkInfo | null;
  onClose: () => void;
  onRefresh: () => void;
  onOpenHelp: (topicId: string) => void;
}

export const NetworkModal: React.FC<Props> = ({ initial, onClose, onRefresh, onOpenHelp }) => {
  const [info, setInfo] = useState<NetworkInfo | null>(initial);
  const [method, setMethod] = useState<'auto' | 'manual'>(
    initial?.method === 'manual' ? 'manual' : 'auto'
  );
  const [ip, setIp] = useState(initial?.ip || '');
  const [prefix, setPrefix] = useState(initial?.prefix || 24);
  const [gateway, setGateway] = useState(initial?.gateway || '');
  const [dnsText, setDnsText] = useState((initial?.dns || []).join(', '));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{
    method: string;
    targetUrl: string | null;
    fallbackUrl: string;
  } | null>(null);

  const load = async () => {
    try {
      const data = await api.getNetwork();
      setInfo(data);
      setMethod(data.method === 'manual' ? 'manual' : 'auto');
      setIp(data.ip || '');
      setPrefix(data.prefix || 24);
      setGateway(data.gateway || '');
      setDnsText((data.dns || []).join(', '));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const dns = dnsText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.setNetwork({
        method,
        ip: ip.trim(),
        prefix: Number(prefix) || 24,
        gateway: gateway.trim(),
        dns,
      });
      setApplied({
        method: res.method,
        targetUrl: res.target_url,
        fallbackUrl: res.fallback_url,
      });
      window.setTimeout(() => onRefresh(), 3500);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(480px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Network size={16} color="var(--accent)" />
            Netværk · Fast IP / DHCP
            <InfoButton topicId="network-ip-dhcp" onOpenHelp={onOpenHelp} />
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {info && (
            <div className="card">
              <div className="row-between">
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  Interface: <strong style={{ color: 'var(--text)' }}>{info.device || '–'}</strong> ({info.connection || '–'})
                </span>
                <button className="btn btn-icon btn-ghost" onClick={load} title="Opdatér">
                  <RefreshCw size={13} />
                </button>
              </div>
              <div className="row-between" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                <span>Aktuel IP: <strong>{info.ip || '–'}/{info.prefix}</strong></span>
                <span>mDNS: <strong>{info.hostname.toLowerCase()}.local</strong></span>
              </div>
            </div>
          )}

          {applied ? (
            <div className="card" style={{ borderColor: 'var(--ok)' }}>
              <div className="row" style={{ color: 'var(--ok)', fontWeight: 700 }}>
                <CheckCircle2 size={16} />
                Netværksindstillinger anvendes på Raspberry Pi’en…
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                Forbindelsen genstartes i løbet af et par sekunder. Brug linket herunder for at åbne Kerfbound igen:
              </p>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {applied.targetUrl && (
                  <a className="btn btn-primary" href={applied.targetUrl}>
                    <ExternalLink size={13} /> Åbn {applied.targetUrl}
                  </a>
                )}
                <a className="btn" href={applied.fallbackUrl}>
                  <ExternalLink size={13} /> Åbn {applied.fallbackUrl}
                </a>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="mode-switch" style={{ width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={`mode-btn ${method === 'auto' ? 'active-vinyl' : ''}`}
                  onClick={() => setMethod('auto')}
                >
                  DHCP (Automatisk)
                </button>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={`mode-btn ${method === 'manual' ? 'active-laser' : ''}`}
                  onClick={() => setMethod('manual')}
                >
                  Fast IP (Statisk)
                </button>
              </div>

              {method === 'manual' ? (
                <div className="card">
                  <div className="form-grid">
                    <div className="field">
                      <label>IPv4-adresse</label>
                      <input
                        type="text"
                        required
                        placeholder="10.0.0.145"
                        value={ip}
                        onChange={(e) => setIp(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Subnet-præfiks (CIDR)</label>
                      <input
                        type="number"
                        min={8}
                        max={30}
                        required
                        value={prefix}
                        onChange={(e) => setPrefix(Number(e.target.value) || 24)}
                      />
                    </div>
                    <div className="field">
                      <label>Gateway (Router)</label>
                      <input
                        type="text"
                        placeholder="10.0.0.1"
                        value={gateway}
                        onChange={(e) => setGateway(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>DNS-servere (komma-separeret)</label>
                      <input
                        type="text"
                        placeholder="10.0.0.11, 10.0.0.15"
                        value={dnsText}
                        onChange={(e) => setDnsText(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="card">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                    Raspberry Pi’en henter automatisk IP-adresse, gateway og DNS fra din router via DHCP.
                    Du kan altid finde den igen på <strong>{info?.hostname?.toLowerCase() || 'megacut'}.local:8080</strong>.
                  </div>
                </div>
              )}

              {info && !info.can_modify && (
                <div style={{ fontSize: 12, color: '#fca5a5' }}>
                  Bemærk: Kerfbound mangler NetworkManager-tilladelse (Polkit) på denne vært.
                </div>
              )}

              {error && <div style={{ fontSize: 12, color: '#fca5a5' }}>{error}</div>}

              <div className="row-between">
                <button type="button" className="btn" onClick={onClose}>
                  Annuller
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={saving || (info !== null && !info.can_modify)}
                >
                  {saving ? 'Gemmer…' : 'Gem og anvend netværk'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
