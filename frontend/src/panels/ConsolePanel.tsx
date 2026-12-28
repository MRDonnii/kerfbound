import React, { useMemo, useState } from 'react';
import { LockOpen, Send, Trash2 } from 'lucide-react';
import { api } from '../api';
import { laserPhase, machine, unlockLaser, useMachine } from '../state/machine';
import { notifyError } from '../state/ui';
import { Button, cx, formatNumber, Section, TextInput } from '../ui';
import './panels.css';

interface LogEntry {
  dir: 'tx' | 'rx' | 'err';
  text: string;
  note?: string;
}

const ALARM_TEXT: Record<number, string> = {
  1: 'Endestop blev ramt. Tjek om hovedet står fri, lås op, og kør hjem.',
  2: 'Bevægelse uden for bordet. Mindsk motivet eller flyt startpunktet.',
  3: 'Stoppet midt i en bevægelse. Kør laseren hjem, før du fortsætter.',
  4: 'Målesonden svarede ikke som forventet.',
  5: 'Målesonden fandt ikke emnet.',
  6: 'Kørslen hjem blev afbrudt.',
  7: 'Nulstillet midt i kørslen hjem. Kør hjem igen.',
  8: 'Endestoppet slap ikke under kørsel hjem. Tjek kablet eller kontakten.',
  9: 'Endestoppet blev ikke fundet. Tjek at intet blokerer hovedet.',
  10: 'Endestop er aktiveret ved opstart. Lås op, og flyt hovedet fri.',
};

const ERROR_TEXT: Record<number, string> = {
  1: 'Ukendt G-kode kommando.',
  2: 'Forkert talformat i kommandoen.',
  3: 'Ukendt $-kommando.',
  4: 'Negativ værdi hvor kun positiv er tilladt.',
  5: 'Kørsel hjem ($H) er slået fra i opsætningen ($22=0).',
  7: 'Kunne ikke læse opsætningen fra styringen.',
  8: 'Kommandoen kræver, at maskinen står stille.',
  9: 'Kommandoen er blokeret, mens laseren står i alarm. Lås op ($X) først.',
  10: 'Bløde grænser kræver, at kørsel hjem er slået til.',
  11: 'Linjen er for lang.',
  14: 'Indstillingen er for lang.',
  15: 'Målpunktet er uden for bordets mål.',
  20: 'Kommandoen understøttes ikke af styringen.',
  21: 'To modstridende bevægelseskommandoer på samme linje.',
  22: 'Fart mangler.',
  24: 'To kommandoer i samme gruppe på samme linje.',
};

const SETTING_NAMES: Record<string, { label: string; unit?: string }> = {
  '0': { label: 'Pulsbredde', unit: 'µs' },
  '1': { label: 'Ventetid før motorer slappes', unit: 'ms' },
  '10': { label: 'Statusrapport-format' },
  '11': { label: 'Hjørneafvigelse', unit: 'mm' },
  '12': { label: 'Bue-tolerance', unit: 'mm' },
  '20': { label: 'Bløde grænser (0/1)' },
  '21': { label: 'Hårde endestop (0/1)' },
  '22': { label: 'Kør hjem slået til (0/1)' },
  '23': { label: 'Retning for kørsel hjem' },
  '24': { label: 'Fart ved fin-hjemkørsel', unit: 'mm/min' },
  '25': { label: 'Fart ved hurtig hjemkørsel', unit: 'mm/min' },
  '27': { label: 'Tilbagetrækning fra endestop', unit: 'mm' },
  '30': { label: 'Maks. laser-værdi (max S)' },
  '31': { label: 'Min. laser-værdi (min S)' },
  '32': { label: 'Laser-tilstand (1 = til)' },
  '100': { label: 'Trin pr. mm (X)' },
  '101': { label: 'Trin pr. mm (Y)' },
  '102': { label: 'Trin pr. mm (Z)' },
  '110': { label: 'Maks. fart (X)', unit: 'mm/min' },
  '111': { label: 'Maks. fart (Y)', unit: 'mm/min' },
  '112': { label: 'Maks. fart (Z)', unit: 'mm/min' },
  '120': { label: 'Acceleration (X)', unit: 'mm/s²' },
  '121': { label: 'Acceleration (Y)', unit: 'mm/s²' },
  '122': { label: 'Acceleration (Z)', unit: 'mm/s²' },
  '130': { label: 'Bordbredde (X)', unit: 'mm' },
  '131': { label: 'Borddybde (Y)', unit: 'mm' },
  '132': { label: 'Højde (Z)', unit: 'mm' },
};

function explainLine(line: string): string | undefined {
  const alarm = line.match(/ALARM:(\d+)/i);
  if (alarm) return ALARM_TEXT[Number(alarm[1])] ?? `Alarmkode ${alarm[1]}.`;
  const err = line.match(/error:(\d+)/i);
  if (err) return ERROR_TEXT[Number(err[1])] ?? `Fejlkode ${err[1]}.`;
  return undefined;
}

const QUICK_BUTTONS = [
  { label: 'Læs $$', cmd: '$$' },
  { label: 'Nulpunkter $#', cmd: '$#' },
  { label: 'Tilstand $G', cmd: '$G' },
  { label: 'Version $I', cmd: '$I' },
  { label: 'Status ?', cmd: '?' },
];

export const ConsolePanel = () => {
  const phase = useMachine(laserPhase);
  const profileSettings = useMachine((s) => s.laser?.profile?.settings);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [cmd, setCmd] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async (command: string) => {
    const trimmed = command.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setLog((prev) => [...prev.slice(-199), { dir: 'tx', text: trimmed }]);
    try {
      const res = await api.consoleLaser(trimmed);
      if (res.laser) machine.set({ laser: res.laser });
      const rxEntries: LogEntry[] = (res.lines ?? []).map((line) => ({
        dir: /^(ALARM|error):/i.test(line) ? 'err' : 'rx',
        text: line,
        note: explainLine(line),
      }));
      setLog((prev) => [...prev, ...rxEntries].slice(-250));
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : 'Kunne ikke sende kommandoen.';
      setLog((prev) => [...prev, { dir: 'err' as const, text: message }].slice(-250));
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const parsedSettings = useMemo(() => {
    const map = new Map<string, number>();
    if (profileSettings) {
      for (const [k, v] of Object.entries(profileSettings)) {
        map.set(k, v);
      }
    }
    for (const entry of log) {
      const m = entry.text.match(/^\$(\d+)=(-?\d+(?:\.\d+)?)/);
      if (m) map.set(m[1], Number(m[2]));
    }
    return Array.from(map.entries())
      .filter(([k]) => SETTING_NAMES[k])
      .sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [profileSettings, log]);

  return (
    <div className="panel-stack">
      <Section
        title="Kommandoer"
        actions={
          <Button size="sm" variant="quiet" icon={<Trash2 size={13} />} disabled={!log.length} onClick={() => setLog([])}>
            Ryd
          </Button>
        }
      >
        <div className="row-wrap">
          {QUICK_BUTTONS.map((q) => (
            <Button
              key={q.cmd}
              size="sm"
              disabled={busy || phase === 'offline'}
              onClick={() => void send(q.cmd)}
            >
              {q.label}
            </Button>
          ))}
          <Button
            size="sm"
            icon={<LockOpen size={13} />}
            disabled={busy || phase === 'offline'}
            onClick={() => void unlockLaser()}
          >
            Lås op $X
          </Button>
        </div>

        <div className="console-log" role="log" aria-live="polite">
          {log.length === 0 ? (
            <span className="muted">Ingen kommandoer sendt endnu.</span>
          ) : (
            log.map((entry, idx) => (
              <div key={idx}>
                <div className={cx(entry.dir === 'tx' ? 'console-tx' : entry.dir === 'err' ? 'console-err' : 'console-rx')}>
                  {entry.dir === 'tx' ? '> ' : entry.dir === 'err' ? '! ' : ''}
                  {entry.text}
                </div>
                {entry.note && <div className="console-note">{entry.note}</div>}
              </div>
            ))
          )}
        </div>

        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const value = cmd;
            setCmd('');
            void send(value);
          }}
        >
          <TextInput
            className="grow mono"
            value={cmd}
            disabled={busy || phase === 'offline'}
            onChange={setCmd}
            placeholder="Fx G0 X10 Y10"
            aria-label="GRBL-kommando"
          />
          <Button type="submit" variant="primary" icon={<Send size={14} />} busy={busy} disabled={!cmd.trim() || phase === 'offline'}>
            Send
          </Button>
        </form>
      </Section>

      <Section title={`Læste indstillinger (${parsedSettings.length})`} foldKey="console.settings" defaultOpen={false}>
        {parsedSettings.length === 0 ? (
          <p className="muted">Tryk på »Læs $$« for at se styringens indstillinger på dansk.</p>
        ) : (
          <dl className="facts">
            {parsedSettings.map(([k, val]) => {
              const info = SETTING_NAMES[k];
              return (
                <React.Fragment key={k}>
                  <dt>
                    <span className="mono">${k}</span> {info.label}
                  </dt>
                  <dd>
                    {formatNumber(val, 2)}{info.unit ? ` ${info.unit}` : ''}
                  </dd>
                </React.Fragment>
              );
            })}
          </dl>
        )}
      </Section>
    </div>
  );
};
