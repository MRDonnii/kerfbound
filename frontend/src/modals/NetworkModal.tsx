import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api';
import { machine, useMachine } from '../state/machine';
import { confirmDialog, notify, ui } from '../state/ui';
import { NetworkInfo } from '../types';
import {
  Button,
  Field,
  Modal,
  Notice,
  NumberField,
  Section,
  Segmented,
  TextInput,
  copyText,
} from '../ui';

const isIpv4 = (value: string) => {
  const parts = value.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
};

const QrSvg: React.FC<{ value: string }> = ({ value }) => {
  const qr = useMemo(() => {
    try {
      const code = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const { size, data } = code.modules;
      const margin = 2;
      let path = '';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (data[r * size + c]) {
            path += `M${c + margin},${r + margin}h1v1h-1z`;
          }
        }
      }
      return { total: size + margin * 2, path };
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;
  return (
    <svg
      width="120"
      height="120"
      viewBox={`0 0 ${qr.total} ${qr.total}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`QR-kode til ${value}`}
    >
      <rect width={qr.total} height={qr.total} fill="#ffffff" />
      <path d={qr.path} fill="#000000" />
    </svg>
  );
};

export const NetworkModal: React.FC<{ detail?: string; onClose: () => void }> = ({ onClose }) => {
  const cached = useMachine((s) => s.network);
  const [info, setInfo] = useState<NetworkInfo | null>(cached);
  const [method, setMethod] = useState<'auto' | 'manual'>(cached?.method === 'manual' ? 'manual' : 'auto');
  const [ip, setIp] = useState(cached?.ip ?? '');
  const [prefix, setPrefix] = useState(cached?.prefix || 24);
  const [gateway, setGateway] = useState(cached?.gateway ?? '');
  const [dnsText, setDnsText] = useState((cached?.dns ?? []).join(', '));
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ targetUrl: string | null; fallbackUrl: string } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.getNetwork();
      setInfo(data);
      machine.set({ network: data });
      setMethod(data.method === 'manual' ? 'manual' : 'auto');
      setIp(data.ip || '');
      setPrefix(data.prefix || 24);
      setGateway(data.gateway || '');
      setDnsText((data.dns ?? []).join(', '));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke læse netværksindstillinger.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const remoteUrl = info?.ip
    ? `http://${info.ip}:8080/`
    : info?.hostname
      ? `http://${info.hostname.toLowerCase()}.local:8080/`
      : null;

  const validate = (): { dns: string[] } | null => {
    if (method === 'auto') return { dns: [] };
    if (!isIpv4(ip)) {
      setError('Skriv en gyldig IPv4-adresse (fx 192.168.1.50).');
      return null;
    }
    if (prefix < 8 || prefix > 30) {
      setError('Netmaske-præfikset skal være mellem 8 og 30.');
      return null;
    }
    if (gateway.trim() && !isIpv4(gateway)) {
      setError('Gateway skal være en gyldig IPv4-adresse (fx 192.168.1.1).');
      return null;
    }
    const dns = dnsText
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const d of dns) {
      if (!isIpv4(d)) {
        setError(`»${d}« er ikke en gyldig DNS-adresse.`);
        return null;
      }
    }
    return { dns };
  };

  const handleSave = async () => {
    setError(null);
    const valid = validate();
    if (!valid) return;
    const ok = await confirmDialog({
      title: method === 'manual' ? `Skift til fast IP ${ip.trim()}?` : 'Skift til automatisk IP (DHCP)?',
      body: 'Netværket på Pi’en genstartes i et par sekunder. Du skal derefter måske åbne den nye adresse.',
      confirm: 'Anvend netværk',
    });
    if (!ok) return;

    setSaving(true);
    try {
      const res = await api.setNetwork({
        method,
        ip: method === 'manual' ? ip.trim() : undefined,
        prefix: method === 'manual' ? Math.round(prefix) : undefined,
        gateway: method === 'manual' ? gateway.trim() : undefined,
        dns: method === 'manual' ? valid.dns : undefined,
      });
      setApplied({ targetUrl: res.target_url, fallbackUrl: res.fallback_url });
      window.setTimeout(() => void load(), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Netværket kunne ikke ændres.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Netværk og fjernbetjening"
      size="md"
      onClose={onClose}
      footer={
        applied ? (
          <Button onClick={onClose}>Luk</Button>
        ) : (
          <>
            <Button onClick={onClose}>Annuller</Button>
            <Button
              variant="primary"
              busy={saving}
              disabled={info !== null && !info.can_modify}
              onClick={() => void handleSave()}
            >
              Anvend netværk
            </Button>
          </>
        )
      }
    >
      <div className="stack">
        <Section
          title="Aktuel forbindelse"
          actions={
            <Button size="sm" variant="quiet" busy={loading} onClick={() => void load()}>
              Opdatér
            </Button>
          }
        >
          {info ? (
            <dl className="facts">
              <dt>IP-adresse</dt>
              <dd className="mono">{info.ip ? `${info.ip}/${info.prefix}` : '–'}</dd>
              <dt>Opsætning</dt>
              <dd>{info.method === 'manual' ? 'Fast IP-adresse' : 'Automatisk (DHCP)'}</dd>
              <dt>Forbindelse</dt>
              <dd>{info.connection || '–'}</dd>
              <dt>Enhed</dt>
              <dd className="mono">{info.device || '–'}</dd>
              <dt>Gateway</dt>
              <dd className="mono">{info.gateway || '–'}</dd>
              <dt>DNS</dt>
              <dd className="mono">{info.dns?.length ? info.dns.join(', ') : '–'}</dd>
              <dt>Værtsnavn</dt>
              <dd className="mono">{info.hostname ? `${info.hostname.toLowerCase()}.local` : '–'}</dd>
            </dl>
          ) : (
            <p className="muted">Henter netværksstatus …</p>
          )}
        </Section>

        <Section title="Mobil- og iPad-fjernbetjening">
          <div className="row">
            {info?.ip && remoteUrl && <QrSvg value={remoteUrl} />}
            <div className="stack grow">
              <p className="muted">
                Scan koden med telefon eller iPad, eller åbn adressen direkte for at styre maskinen ude i værkstedet.
              </p>
              {remoteUrl && (
                <a className="mono" href={remoteUrl}>
                  {remoteUrl}
                </a>
              )}
              <div className="row row-wrap">
                {remoteUrl && (
                  <Button
                    size="sm"
                    onClick={() => {
                      void copyText(remoteUrl).then((ok) =>
                        notify(ok ? 'Adressen er kopieret.' : 'Kunne ikke kopiere adressen.', ok ? 'ok' : 'warn')
                      );
                    }}
                  >
                    Kopiér adresse
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={() => {
                    ui.set({ remote: true });
                    onClose();
                  }}
                >
                  Åbn fjernbetjening på denne skærm
                </Button>
              </div>
            </div>
          </div>
        </Section>

        {applied ? (
          <Section title="Indstillinger anvendes">
            <Notice tone="ok">
              Pi’en genstarter forbindelsen i et par sekunder. Åbn Kerfbound på en af adresserne herunder.
            </Notice>
            <div className="row row-wrap">
              {applied.targetUrl && (
                <a className="btn btn-primary" href={applied.targetUrl}>
                  Åbn {applied.targetUrl}
                </a>
              )}
              <a className="btn" href={applied.fallbackUrl}>
                Åbn {applied.fallbackUrl}
              </a>
            </div>
          </Section>
        ) : (
          <Section title="IP-opsætning">
            <Segmented
              label="IP-metode"
              value={method}
              onChange={(v) => {
                setMethod(v);
                setError(null);
              }}
              options={[
                { value: 'auto', label: 'Automatisk (DHCP)' },
                { value: 'manual', label: 'Fast IP-adresse' },
              ]}
            />

            {method === 'manual' ? (
              <div className="grid-2">
                <Field label="IP-adresse">
                  {({ id }) => (
                    <TextInput id={id} placeholder="192.168.1.50" value={ip} onChange={setIp} />
                  )}
                </Field>
                <NumberField
                  label="Netmaske"
                  prefix="/"
                  min={8}
                  max={30}
                  step={1}
                  digits={0}
                  value={prefix}
                  onChange={setPrefix}
                />
                <Field label="Gateway">
                  {({ id }) => (
                    <TextInput id={id} placeholder="192.168.1.1" value={gateway} onChange={setGateway} />
                  )}
                </Field>
                <Field label="DNS-servere" hint="Adskilt med komma.">
                  {({ id, describedBy }) => (
                    <TextInput
                      id={id}
                      aria-describedby={describedBy}
                      placeholder="1.1.1.1, 8.8.8.8"
                      value={dnsText}
                      onChange={setDnsText}
                    />
                  )}
                </Field>
              </div>
            ) : (
              <p className="muted">
                Pi’en henter selv IP-adresse, gateway og DNS fra routeren. Du kan altid finde den på{' '}
                <span className="mono">{info?.hostname ? `${info.hostname.toLowerCase()}.local:8080` : 'megacut.local:8080'}</span>.
              </p>
            )}

            {info && !info.can_modify && (
              <Notice tone="warn">
                Kerfbound har ikke tilladelse til at ændre netværket på denne maskine.
              </Notice>
            )}
            {error && <Notice tone="error">{error}</Notice>}
          </Section>
        )}
      </div>
    </Modal>
  );
};
