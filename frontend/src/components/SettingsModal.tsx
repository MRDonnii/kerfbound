import React, { useEffect, useState } from 'react';
import { Bell, Cpu, History, RefreshCw, Save, Send, Settings, Usb, X } from 'lucide-react';
import { api } from '../api';
import { JobHistoryEntry, LaserView, NotifyConfig } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  laser: LaserView | null;
  version: string;
  onRefresh: () => void;
  onOpenHelp: (topicId: string) => void;
  onClose: () => void;
}

const GRBL_LABELS: Record<string, string> = {
  '30': 'Max laser-effekt (S-værdi)',
  '31': 'Min laser-effekt',
  '32': 'Laser-tilstand (1 = Til)',
  '100': 'X steps/mm',
  '101': 'Y steps/mm',
  '110': 'X max hastighed (mm/min)',
  '111': 'Y max hastighed (mm/min)',
  '120': 'X acceleration (mm/s²)',
  '121': 'Y acceleration (mm/s²)',
  '130': 'Arbejdsbredde X (mm)',
  '131': 'Arbejdsdybde Y (mm)',
};

export const SettingsModal: React.FC<Props> = ({
  laser,
  version,
  onRefresh,
  onOpenHelp,
  onClose,
}) => {
  const [tab, setTab] = useState<'grbl' | 'usb' | 'history' | 'system'>('grbl');
  const [ports, setPorts] = useState<{ path: string; target: string | null }[]>([]);
  const [history, setHistory] = useState<JobHistoryEntry[]>([]);
  const [notifyCfg, setNotifyCfg] = useState<NotifyConfig>({ enabled: false, webhook_url: '' });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPorts = () => {
    api.getSerialPorts().then(setPorts).catch(() => {});
  };

  useEffect(() => {
    loadPorts();
    api.getJobHistory().then((h) => Array.isArray(h) && setHistory(h)).catch(() => {});
    api.getNotifyConfig().then(setNotifyCfg).catch(() => {});
    if (laser?.profile?.settings) {
      const init: Record<string, string> = {};
      for (const k of Object.keys(GRBL_LABELS)) {
        if (laser.profile.settings[k] !== undefined) {
          init[k] = String(laser.profile.settings[k]);
        }
      }
      setEdits(init);
    }
  }, [laser]);

  const handleWriteGrbl = async (key: string) => {
    const val = edits[key];
    if (val === undefined || val === '') return;
    setBusy(true);
    setMsg(null);
    try {
      await api.consoleLaser(`$${key}=${val}`);
      await api.readLaserProfile();
      onRefresh();
      setMsg(`Gemte $${key}=${val} i GRBL-controlleren.`);
    } catch (e) {
      setMsg(`Fejl: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(640px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="row">
            <Settings size={16} color="var(--accent)" />
            Maskin- &amp; Systemindstillinger
            <InfoButton topicId="grbl-console" onOpenHelp={onOpenHelp} />
          </span>
          <button className="btn btn-icon btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="dock-tabs">
          <button className={`dock-tab ${tab === 'grbl' ? 'active' : ''}`} onClick={() => setTab('grbl')}>
            <Cpu size={13} /> GRBL Firmware ($$)
          </button>
          <button className={`dock-tab ${tab === 'usb' ? 'active' : ''}`} onClick={() => setTab('usb')}>
            <Usb size={13} /> USB-porte
          </button>
          <button className={`dock-tab ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
            <History size={13} /> Historik &amp; Besked
          </button>
          <button className={`dock-tab ${tab === 'system' ? 'active' : ''}`} onClick={() => setTab('system')}>
            <Settings size={13} /> System &amp; Info
          </button>
        </div>

        <div className="modal-body">
          {tab === 'grbl' && (
            <>
              <div className="row-between">
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Firmware: <strong style={{ color: 'var(--text)' }}>{laser?.profile?.firmware || 'Ikke indlæst'}</strong>
                </span>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api.readLaserProfile();
                      onRefresh();
                      setMsg('GRBL-profil indlæst fra laseren.');
                    } catch (e) {
                      setMsg(`Fejl: ${(e as Error).message}`);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <RefreshCw size={13} /> Læs fra laser
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {Object.entries(GRBL_LABELS).map(([k, label]) => (
                  <div
                    key={k}
                    className="row-between"
                    style={{
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '6px 10px',
                    }}
                  >
                    <div style={{ fontSize: 12 }}>
                      <code style={{ color: 'var(--accent)', marginRight: 8 }}>${k}</code>
                      <span>{label}</span>
                    </div>
                    <div className="row">
                      <input
                        type="text"
                        value={edits[k] ?? ''}
                        onChange={(e) => setEdits({ ...edits, [k]: e.target.value })}
                        style={{
                          width: 82,
                          background: 'var(--bg-panel)',
                          border: '1px solid var(--border)',
                          borderRadius: 5,
                          padding: '4px 6px',
                          color: 'var(--text)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 12,
                          textAlign: 'right',
                        }}
                      />
                      <button
                        className="btn btn-icon"
                        disabled={busy || !laser?.connected}
                        onClick={() => handleWriteGrbl(k)}
                        title={`Skriv $${k} til GRBL`}
                      >
                        <Save size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'usb' && (
            <>
              <div className="row-between">
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Fundne serielle USB-enheder på Raspberry Pi’en
                </span>
                <button className="btn" onClick={loadPorts}>
                  <RefreshCw size={13} /> Opdatér
                </button>
              </div>
              {ports.length === 0 ? (
                <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Ingen USB-serielle porte fundet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {ports.map((p) => (
                    <div
                      key={p.path}
                      style={{
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        padding: '8px 10px',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                      }}
                    >
                      <div style={{ color: 'var(--text)' }}>{p.path}</div>
                      {p.target && <div style={{ color: 'var(--text-dim)' }}>→ {p.target}</div>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'history' && (
            <>
              <div className="card">
                <div className="card-title">
                  <span className="row"><Bell size={12} /> Færdig-notifikation (Webhook / Home Assistant)</span>
                </div>
                <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={notifyCfg.enabled}
                    onChange={(e) => setNotifyCfg({ ...notifyCfg, enabled: e.target.checked })}
                  />
                  Send besked når et laser- eller vinyljob afslutter
                </label>
                <div className="field">
                  <label>Webhook URL (fx Home Assistant automation webhook)</label>
                  <input
                    type="url"
                    placeholder="http://10.0.0.25:8123/api/webhook/kerfbound_done"
                    value={notifyCfg.webhook_url}
                    onChange={(e) => setNotifyCfg({ ...notifyCfg, webhook_url: e.target.value })}
                  />
                </div>
                <div className="row">
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.saveNotifyConfig(notifyCfg);
                        setMsg('Notifikationsopsætning gemt på Pi.');
                      } catch (e) {
                        setMsg(`Fejl: ${(e as Error).message}`);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Save size={12} /> Gem opsætning
                  </button>
                  <button
                    className="btn"
                    disabled={busy || !notifyCfg.webhook_url.trim()}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.saveNotifyConfig(notifyCfg);
                        await api.testNotify();
                        setMsg('Test-notifikation sendt!');
                      } catch (e) {
                        setMsg(`Fejl: ${(e as Error).message}`);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Send size={12} /> Send test
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Seneste kørte jobs ({history.length})</span>
                </div>
                {history.length === 0 ? (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>Ingen jobs logget endnu.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {history.slice(0, 25).map((h) => (
                      <div
                        key={h.id}
                        className="row-between"
                        style={{
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          padding: '6px 9px',
                          fontSize: 11,
                        }}
                      >
                        <span>
                          <strong style={{ color: h.machine === 'laser' ? '#fdba74' : '#67e8f9', marginRight: 6 }}>
                            {h.machine === 'laser' ? 'LASER' : 'VINYL'}
                          </strong>
                          {h.name}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                          {Math.round(h.durationSec)}s · {new Date(h.timestamp).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'system' && (
            <div className="card">
              <div className="row-between">
                <span>Kerfbound Studio version</span>
                <strong style={{ fontFamily: 'var(--font-mono)' }}>v{version}</strong>
              </div>
              <div className="row-between">
                <span>Platform</span>
                <span style={{ color: 'var(--text-muted)' }}>Raspberry Pi · Rust + Embedded React/TS</span>
              </div>
              <div className="row-between">
                <span>Auto-gem af arbejdsflade</span>
                <span style={{ color: 'var(--ok)' }}>Aktiv (localStorage)</span>
              </div>
            </div>
          )}

          {msg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{msg}</div>}
        </div>
      </div>
    </div>
  );
};
