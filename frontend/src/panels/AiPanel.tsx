import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Check, Copy, ImagePlus, Plus, Send, Settings, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../api';
import { parseSvg, uid } from '../geometry';
import { defaultLayerFor } from '../layers';
import { addShapes } from '../state/actions';
import { edit, updateVinyl, useMode, useWork, work } from '../state/doc';
import { chooseFiles } from '../state/files';
import { activeProfile, laserSetup, useMachine } from '../state/machine';
import { notify, notifyError, openModal, promptDialog } from '../state/ui';
import { AiConfig, LayerConfig, LayerMode, TextShape, VinylConfig } from '../types';
import { Button, copyText, cx, Field, Section, Select, TextInput } from '../ui';
import './panels.css';

interface ChatMsg {
  role: 'user' | 'assistant' | 'error';
  text: string;
  meta?: string;
}

function providerLabel(cfg: AiConfig | null): string {
  if (!cfg) return 'Henter opsætning …';
  if (!cfg.enabled) return 'AI er slået fra';
  if (cfg.provider === 'ollama') return `Ollama · ${cfg.ollama_model}`;
  if (cfg.provider === 'gemini') return `Gemini · ${cfg.gemini_model}`;
  if (cfg.provider === 'openai') return `ChatGPT · ${cfg.openai_model}`;
  return `Egen · ${cfg.custom_model || 'ikke sat op'}`;
}

function normalizeLaserObj(obj: Record<string, unknown>): Partial<LayerConfig> | null {
  const speed = Number(obj.speed);
  const power = Number(obj.power);
  if (!Number.isFinite(speed) || !Number.isFinite(power)) return null;
  const modeVal: LayerMode =
    obj.mode === 'fill' || obj.mode === 'line' || obj.mode === 'offset-fill' || obj.mode === 'image'
      ? obj.mode
      : 'line';
  const patch: Partial<LayerConfig> = {
    mode: modeVal,
    speed: Math.max(10, Math.min(20000, Math.round(speed))),
    power: Math.max(0, Math.min(100, Math.round(power))),
    passes: Math.max(1, Math.min(50, Math.round(Number(obj.passes) || 1))),
    airAssist: typeof obj.airAssist === 'boolean' ? obj.airAssist : modeVal === 'line',
  };
  if (typeof obj.tabsEnabled === 'boolean') patch.tabsEnabled = obj.tabsEnabled;
  if (typeof obj.name === 'string' && obj.name.trim()) patch.name = obj.name.trim();
  if (Number.isFinite(Number(obj.lineInterval)) && Number(obj.lineInterval) >= 0.04) {
    patch.lineInterval = Math.min(5, Number(obj.lineInterval));
  }
  return patch;
}

function parseLaserSuggestions(text: string): Partial<LayerConfig>[] {
  const jsonBlocks = text.match(/```json\s*([\s\S]*?)```/gi) ?? [];
  for (const block of jsonBlocks) {
    const inner = block.replace(/```json\s*/i, '').replace(/```$/, '').trim();
    try {
      const parsed = JSON.parse(inner);
      if (parsed && Array.isArray(parsed.layers)) {
        const list = parsed.layers
          .map((item: unknown) =>
            item && typeof item === 'object' ? normalizeLaserObj(item as Record<string, unknown>) : null
          )
          .filter((x: Partial<LayerConfig> | null): x is Partial<LayerConfig> => x !== null);
        if (list.length > 0) return list;
      }
      if (Array.isArray(parsed)) {
        const list = parsed
          .map((item: unknown) =>
            item && typeof item === 'object' ? normalizeLaserObj(item as Record<string, unknown>) : null
          )
          .filter((x: Partial<LayerConfig> | null): x is Partial<LayerConfig> => x !== null);
        if (list.length > 0) return list;
      }
      if (parsed && typeof parsed === 'object') {
        const single = normalizeLaserObj(parsed as Record<string, unknown>);
        if (single) return [single];
      }
    } catch { /* fald tilbage til regex */ }
  }

  const inline = text.match(/\{[^{}]*"speed"\s*:\s*\d+[^{}]*\}/i);
  if (inline) {
    try {
      const single = normalizeLaserObj(JSON.parse(inline[0]));
      if (single) return [single];
    } catch { /* fald tilbage */ }
  }

  const speedM = text.match(/(\d{2,5})\s*mm\/min/i);
  const powerM = text.match(/(\d{1,3})\s*%/);
  if (speedM && powerM) {
    const speed = Math.max(50, Math.min(20000, Number(speedM[1])));
    const power = Math.max(1, Math.min(100, Number(powerM[1])));
    const passesM = text.match(/(\d{1,2})\s*(?:pass|passes|gennemløb|gange)/i);
    const isFill = /graver|udfyld|fill/i.test(text) && !/skær\s+(?:igennem|omrids)/i.test(text);
    const airAssist = !/luft\s*:\s*(?:fra|nej)|air\s*assist\s*:\s*(?:fra|nej|off|false)/i.test(text);
    return [{
      mode: isFill ? 'fill' : 'line',
      speed,
      power,
      passes: passesM ? Math.max(1, Math.min(20, Number(passesM[1]))) : 1,
      airAssist,
    }];
  }
  return [];
}

function parseVinylSuggestion(text: string): Partial<VinylConfig> | null {
  const jsonBlocks = text.match(/```json\s*([\s\S]*?)```/gi) ?? [];
  for (const block of jsonBlocks) {
    const inner = block.replace(/```json\s*/i, '').replace(/```$/, '').trim();
    try {
      const obj = JSON.parse(inner);
      if (obj && typeof obj === 'object') {
        const patch: Partial<VinylConfig> = {};
        if (typeof obj.mirrorX === 'boolean') patch.mirrorX = obj.mirrorX;
        if (obj.overcut !== undefined && Number.isFinite(Number(obj.overcut))) {
          patch.overcut = Math.max(0, Math.min(5, Number(obj.overcut)));
        }
        if (obj.bladeOffset !== undefined && Number.isFinite(Number(obj.bladeOffset))) {
          patch.bladeOffset = Math.max(0, Math.min(2, Number(obj.bladeOffset)));
        }
        if (obj.weed !== undefined && Number.isFinite(Number(obj.weed))) {
          patch.weed = Math.max(0, Math.min(50, Number(obj.weed)));
        }
        if (Object.keys(patch).length > 0) return patch;
      }
    } catch { /* fald tilbage */ }
  }
  const patch: Partial<VinylConfig> = {};
  const oc = text.match(/overcut[:\s]*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (oc) patch.overcut = Math.max(0, Math.min(5, Number(oc[1].replace(',', '.'))));
  const bo = text.match(/(?:blade\s*|kniv)?(?:offset|forskydning)[:\s]*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (bo) patch.bladeOffset = Math.max(0, Math.min(2, Number(bo[1].replace(',', '.'))));
  const wd = text.match(/afpilningsramme[:\s]*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (wd) patch.weed = Math.max(0, Math.min(50, Number(wd[1].replace(',', '.'))));
  if (/spejlvend\w*\s*(?::|=)?\s*(?:til|ja|true)/i.test(text) || /husk.*spejlvend/i.test(text)) {
    patch.mirrorX = true;
  } else if (/spejlvend\w*\s*(?::|=)?\s*(?:fra|nej|false)/i.test(text)) {
    patch.mirrorX = false;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

function extractSignLines(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .filter((l) => /^[-*•\d]+[.)]?\s+/.test(l.trim()))
    .map((l) => l.trim().replace(/^[-*•\d]+[.)]?\s+/, '').replace(/^["»']|["«']$/g, '').trim())
    .filter((l) => l.length > 0 && l.length <= 45)
    .slice(0, 12);
}

const LASER_MATERIALS = [
  { value: '', label: 'Vælg materiale …' },
  { value: '3 mm birkefiner', label: '3 mm birkefiner' },
  { value: '5 mm krydsfiner', label: '5 mm krydsfiner' },
  { value: '3 mm sort akryl', label: '3 mm sort akryl' },
  { value: 'Ægte læder (2 mm)', label: 'Ægte læder (2 mm)' },
  { value: 'Skifer / granit', label: 'Skifer / granit' },
  { value: 'Eloxeret aluminium', label: 'Eloxeret aluminium' },
  { value: 'Kork / bordskåner', label: 'Kork / bordskåner' },
  { value: 'Bølgepap / karton', label: 'Bølgepap / karton' },
];

const VINYL_MATERIALS = [
  { value: '', label: 'Vælg folie …' },
  { value: 'Oracal 651', label: 'Oracal 651 (mat/blank)' },
  { value: 'Strygefolie (HTV)', label: 'Strygefolie / HTV' },
  { value: 'Refleksfolie', label: 'Refleksfolie' },
  { value: 'Frostet vinduesfolie', label: 'Frostet vinduesfolie' },
  { value: 'Klistermærke-vinyl', label: 'Klistermærke-vinyl' },
];

export const AiPanel = () => {
  const mode = useMode();
  const { shapes, layers, activeLayer, vinyl } = useWork((w) => ({
    shapes: w.shapes,
    layers: w.layers,
    activeLayer: w.activeLayer,
    vinyl: w.vinyl,
  }));
  const { laser, bedWidth, bedHeight, maxS, useM4, profileName } = useMachine((s) => {
    const setup = laserSetup(s);
    return {
      laser: s.laser,
      bedWidth: setup.bedWidth,
      bedHeight: setup.bedHeight,
      maxS: setup.maxS,
      useM4: setup.useM4,
      profileName: activeProfile(s, mode).name,
    };
  });
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [svgPrompt, setSvgPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.getAiConfig().then(setCfg).catch(() => {});
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, busy]);

  const contextText = useMemo(() => {
    const lines: string[] = [
      `Tilstand: ${mode === 'laser' ? 'Laser (GRBL)' : 'Vinylskærer (HPGL)'}`,
      `Maskine: ${profileName}`,
      `Antal figurer på bordet: ${shapes.length}`,
    ];
    if (mode === 'laser') {
      lines.push(`Bord: ${bedWidth}×${bedHeight} mm, maxS=${maxS}, M4=${useM4}`);
      const usedIds = Array.from(new Set(shapes.map((s) => s.layerId)));
      for (const id of usedIds.slice(0, 8)) {
        const l = layers[id];
        if (!l) continue;
        lines.push(`Lag ${l.code} (${l.name}): mode=${l.mode}, fart=${l.speed} mm/min, styrke=${l.power}%, gennemløb=${l.passes}, luft=${l.airAssist}, holdebroer=${l.tabsEnabled}`);
      }
      if (laser?.profile?.firmware) lines.push(`Firmware: ${laser.profile.firmware}`);
      lines.push(`Tilsluttet: ${laser?.connected ? 'ja' : 'nej'}, kørt hjem: ${laser?.homed ? 'ja' : 'nej'}`);
    } else {
      lines.push(`Foliebredde: ${vinyl.areaX} mm (maskine ${vinyl.machineWidth} mm)`);
      lines.push(`Spejlvendt (HTV): ${vinyl.mirrorX ? 'ja' : 'nej'}, afpilningsramme: ${vinyl.weed} mm, overcut: ${vinyl.overcut} mm, knivforskydning: ${vinyl.bladeOffset ?? 0.25} mm`);
      lines.push(`Pris: ${vinyl.foilPricePerSqm ?? 95} kr./m²`);
    }
    return lines.join('\n');
  }, [mode, profileName, shapes, layers, bedWidth, bedHeight, maxS, useM4, laser, vinyl]);

  const ask = async (prompt: string, image?: { base64: string; mime: string; label: string }) => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: image ? `[${image.label}] ${trimmed}` : trimmed },
    ]);
    setInput('');
    try {
      const resp = await api.aiChat({
        prompt: trimmed,
        context: contextText,
        image_base64: image?.base64,
        image_mime: image?.mime,
      });
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: resp.reply, meta: `${resp.provider} · ${resp.model}` },
      ]);
    } catch (err) {
      const text = err instanceof Error && err.message ? err.message : 'AI-svaret fejlede.';
      setMessages((prev) => [...prev, { role: 'error', text }]);
    } finally {
      setBusy(false);
    }
  };

  const handlePickPhoto = () => {
    chooseFiles(
      'image/*',
      (files) => {
        const file = files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          void ask(
            mode === 'laser'
              ? 'Vurdér billedet til lasergravering: hvilken raster-metode passer bedst, og hvordan bør kontrast, lysstyrke og opløsning indstilles?'
              : 'Vurdér billedet til vinylskæring: egner det sig til omrids/vektor, og hvad bør forenkles for nem afpilning?',
            { base64: String(reader.result || ''), mime: file.type || 'image/png', label: file.name }
          );
        };
        reader.readAsDataURL(file);
      },
      false
    );
  };

  const handleAnalyzeCamera = async () => {
    try {
      const res = await fetch(`/api/laser/camera/still?t=${Date.now()}`);
      if (!res.ok) throw new Error('Kameraet er ikke sat op eller svarer ikke.');
      const blob = await res.blob();
      const reader = new FileReader();
      reader.onload = () => {
        void ask(
          'Analysér billedet fra laserens kamera: hvordan ser placeringen, materialet og eventuelle brændmærker ud? Giv konkrete råd.',
          { base64: String(reader.result || ''), mime: blob.type || 'image/jpeg', label: 'Kamerabillede' }
        );
      };
      reader.readAsDataURL(blob);
    } catch (err) {
      notifyError(err);
    }
  };

  const handleExplainError = async () => {
    const errText = await promptDialog({
      title: 'Forklar fejl eller alarm',
      confirm: 'Forklar',
      input: {
        label: 'Indsæt fejltekst eller alarmkode',
        value: '',
        placeholder: 'Fx ALARM:2 eller error:22',
      },
    });
    if (!errText?.trim()) return;
    void ask(`Forklar denne fejl eller alarm på almindeligt dansk, og giv 2–3 konkrete trin til at løse den:\n"${errText.trim()}"`);
  };

  const handleDrawSvg = (e: React.FormEvent) => {
    e.preventDefault();
    const desc = svgPrompt.trim();
    if (!desc) return;
    setSvgPrompt('');
    void ask(
      `Tegn en enkel, skæreklar sort-streg SVG-vektor for: "${desc}". Returnér KUN én ren \`\`\`svg\`\`\`-blok med viewBox="0 0 100 100", fill="none", stroke="#000", stroke-width="1". Ingen forklaring.`
    );
  };

  const applyLaserSuggestions = (suggestions: Partial<LayerConfig>[]) => {
    const w = work();
    const nextLayers = { ...w.layers };
    const nextPinned = [...w.pinnedLayers];
    const targetIds: number[] = [];

    suggestions.forEach((patch, idx) => {
      let id = w.activeLayer;
      if (idx > 0) {
        const candidate = Array.from({ length: 30 }, (_, i) => i).find(
          (i) => i !== w.activeLayer && !targetIds.includes(i) && !w.shapes.some((s) => s.layerId === i)
        );
        id = candidate ?? Math.min(29, w.activeLayer + idx);
      }
      targetIds.push(id);
      if (!nextPinned.includes(id)) nextPinned.push(id);
      nextLayers[id] = { ...nextLayers[id], ...patch, output: true, show: true };
    });

    edit({ layers: nextLayers, pinnedLayers: nextPinned });
    notify(
      suggestions.length === 1
        ? `Indstillinger lagt på ${nextLayers[targetIds[0]].code}.`
        : `${suggestions.length} lag opdateret ud fra AI-forslaget.`
    );
  };

  const applyVinylSuggestion = (patch: Partial<VinylConfig>) => {
    updateVinyl(patch);
    notify('Folieindstillingerne er opdateret ud fra AI-forslaget.');
  };

  const insertSvgFromReply = (reply: string) => {
    const match = reply.match(/<svg[\s\S]*?<\/svg>/i);
    if (!match) {
      notify('Fandt ingen gyldig SVG-tegning i svaret.', 'warn');
      return;
    }
    try {
      const parsed = parseSvg(match[0], {
        layers,
        activeLayerId: activeLayer,
        bedWidth,
        bedHeight,
      });
      if (!parsed.shapes.length) {
        notify('Tegningen indeholdt ingen streger at indsætte.', 'warn');
        return;
      }
      addShapes(parsed.shapes, parsed.layerPatches);
      notify(`${parsed.shapes.length} figurer indsat på bordet.`);
    } catch (err) {
      notifyError(err);
    }
  };

  const insertSingleText = (reply: string) => {
    const line = reply
      .replace(/```[\s\S]*?```/g, '')
      .split('\n')
      .map((l) => l.replace(/^[-*•\d.)\s"]+/, '').replace(/["]+$/, '').trim())
      .find((l) => l.length > 0 && l.length <= 60);
    if (!line) return;
    const shape: TextShape = {
      id: uid(),
      kind: 'text',
      name: `Tekst "${line}"`,
      layerId: defaultLayerFor('text', layers),
      rotation: 0,
      x: 20,
      y: 20,
      text: line,
      fontSize: 16,
      fontFamily: 'sans-serif',
      letterSpacing: 0,
      lineHeight: 1.2,
      align: 'left',
    };
    addShapes([shape]);
    notify(`Teksten »${line}« er sat ind på bordet.`);
  };

  const insertBatchSigns = (lines: string[]) => {
    const layerId = defaultLayerFor('text', layers);
    const cols = lines.length <= 4 ? 1 : 2;
    const created: TextShape[] = lines.map((text, idx) => ({
      id: uid(),
      kind: 'text',
      name: `Skilt "${text}"`,
      layerId,
      rotation: 0,
      x: 20 + (idx % cols) * 140,
      y: 20 + Math.floor(idx / cols) * 28,
      text,
      fontSize: 14,
      fontFamily: 'sans-serif',
      letterSpacing: 0,
      lineHeight: 1.2,
      align: 'left',
    }));
    addShapes(created);
    notify(`${created.length} skilte er lagt på bordet.`);
  };

  const handleCopy = async (idx: number, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx(null), 1500);
    }
  };

  const quickActions =
    mode === 'laser'
      ? [
          { label: 'Tjek tegningen', prompt: 'Gennemgå min aktive lasertegning og peg kort på fejl eller forbedringer (holdebroer, fart, styrke, luft og sikkerhed).' },
          { label: 'Foreslå indstillinger', prompt: 'Foreslå start-indstillinger (gravering og skæring) til 3 mm birkefiner. Afslut med en ```json```-blok med {"layers":[{"name":"Gravering","mode":"fill","speed":3000,"power":35,"passes":1,"airAssist":false},{"name":"Skæring","mode":"line","speed":350,"power":85,"passes":1,"airAssist":true}]}.' },
          { label: 'Lav kundetilbud', prompt: 'Skriv en kort, venlig dansk tilbudstekst til kunden ud fra opgaven, med pladsholdere til pris og leveringstid.' },
        ]
      : [
          { label: 'Tjek tegningen', prompt: 'Gennemgå min aktive folieopsætning (foliebredde, spejlvending, afpilningsramme, overcut og knivforskydning) og giv korte råd.' },
          { label: 'Foreslå indstillinger', prompt: 'Foreslå start-indstillinger til almindelig Oracal 651 og strygefolie (HTV). Afslut med en ```json```-blok med {"mirrorX":false,"overcut":0.4,"bladeOffset":0.25,"weed":5}.' },
          { label: 'Lav kundetilbud', prompt: 'Skriv en kort, venlig dansk tilbudstekst for denne folieopgave, med pladsholdere til pris og leveringstid.' },
        ];

  return (
    <div className="ai-panel">
      <Section
        title="AI-hjælper"
        actions={
          <div className="row">
            {messages.length > 0 && (
              <Button size="sm" variant="quiet" icon={<Trash2 size={13} />} onClick={() => setMessages([])}>
                Ryd
              </Button>
            )}
            <Button size="sm" icon={<Settings size={13} />} onClick={() => openModal('settings', 'ai')}>
              Opsætning
            </Button>
          </div>
        }
      >
        <small className="ellipsis">{providerLabel(cfg)}</small>

        <div className="grid-2">
          {quickActions.map((qa) => (
            <Button key={qa.label} size="sm" disabled={busy} onClick={() => void ask(qa.prompt)}>
              {qa.label}
            </Button>
          ))}
          <Button size="sm" disabled={busy} onClick={() => void handleExplainError()}>
            Forklar fejl
          </Button>
        </div>

        <Field label="Råd til materiale">
          {({ id }) => (
            <Select
              id={id}
              value=""
              disabled={busy}
              options={mode === 'laser' ? LASER_MATERIALS : VINYL_MATERIALS}
              onChange={(mat) => {
                if (!mat) return;
                void ask(
                  mode === 'laser'
                    ? `Giv mig start-indstillinger (fart mm/min, styrke %, gennemløb, luft og holdebroer) til "${mat}". Afslut med én \`\`\`json\`\`\`-blok med {"name":"${mat}","mode":"line","speed":600,"power":80,"passes":1,"airAssist":true}.`
                    : `Giv mig start-indstillinger (spejlvending, overcut, knivforskydning og afpilningsramme) til "${mat}". Afslut med én \`\`\`json\`\`\`-blok med {"mirrorX":false,"overcut":0.4,"bladeOffset":0.25,"weed":5}.`
                );
              }}
            />
          )}
        </Field>

        <div className="grid-2">
          <Button icon={<ImagePlus size={14} />} disabled={busy} onClick={handlePickPhoto}>
            Vælg foto
          </Button>
          {mode === 'laser' && (
            <Button icon={<Camera size={14} />} disabled={busy} onClick={() => void handleAnalyzeCamera()}>
              Kamerabillede
            </Button>
          )}
        </div>

        <form className="row" onSubmit={handleDrawSvg}>
          <TextInput
            className="grow"
            value={svgPrompt}
            disabled={busy}
            onChange={setSvgPrompt}
            placeholder="Tegn en figur (SVG), fx hjerte med hul …"
            aria-label="Beskriv en figur der skal tegnes som SVG"
          />
          <Button type="submit" icon={<Sparkles size={14} />} disabled={busy || !svgPrompt.trim()}>
            Tegn
          </Button>
        </form>
      </Section>

      <Section title="Samtale" className="grow">
        <div className="chat-list">
          {messages.length === 0 && (
            <p className="muted">
              Stil et spørgsmål om materialer, indstillinger, fejl eller skilte-tekster.
            </p>
          )}
          {messages.map((m, idx) => {
            const laserSuggestions = m.role === 'assistant' && mode === 'laser' ? parseLaserSuggestions(m.text) : [];
            const vinylSuggestion = m.role === 'assistant' && mode === 'vinyl' ? parseVinylSuggestion(m.text) : null;
            const hasSvg = m.role === 'assistant' && m.text.includes('<svg');
            const signLines = m.role === 'assistant' ? extractSignLines(m.text) : [];

            return (
              <div
                key={idx}
                className={cx(
                  'chat-msg',
                  m.role === 'user' && 'chat-msg-user',
                  m.role === 'error' && 'chat-msg-error'
                )}
              >
                <div>{m.text}</div>
                {m.role === 'assistant' && (
                  <div className="stack chat-footer">
                    {m.meta && <span className="chat-meta">{m.meta}</span>}
                    <div className="row-wrap">
                      {laserSuggestions.length > 0 && (
                        <Button
                          size="sm"
                          icon={<Check size={13} />}
                          onClick={() => applyLaserSuggestions(laserSuggestions)}
                        >
                          Brug forslag{laserSuggestions.length > 1 ? ` (${laserSuggestions.length} lag)` : ''}
                        </Button>
                      )}
                      {vinylSuggestion && (
                        <Button
                          size="sm"
                          icon={<Check size={13} />}
                          onClick={() => applyVinylSuggestion(vinylSuggestion)}
                        >
                          Brug forslag
                        </Button>
                      )}
                      {hasSvg && (
                        <Button size="sm" icon={<Plus size={13} />} onClick={() => insertSvgFromReply(m.text)}>
                          Indsæt figur på bordet
                        </Button>
                      )}
                      {signLines.length >= 2 && (
                        <Button size="sm" icon={<Plus size={13} />} onClick={() => insertBatchSigns(signLines)}>
                          Opret {signLines.length} skilte
                        </Button>
                      )}
                      <Button size="sm" variant="quiet" icon={<Plus size={13} />} onClick={() => insertSingleText(m.text)}>
                        Indsæt som tekst
                      </Button>
                      <Button size="sm" variant="quiet" icon={<Copy size={13} />} onClick={() => void handleCopy(idx, m.text)}>
                        {copiedIdx === idx ? 'Kopieret' : 'Kopiér svar'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {busy && <small>Tænker …</small>}
          <div ref={endRef} />
        </div>
      </Section>

      <Section title="Spørg AI">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
        >
          <TextInput
            className="grow"
            value={input}
            disabled={busy}
            onChange={setInput}
            placeholder="Skriv et spørgsmål …"
            aria-label="Spørgsmål til AI"
          />
          <Button type="submit" variant="primary" icon={<Send size={14} />} busy={busy} disabled={!input.trim()}>
            Send
          </Button>
        </form>
      </Section>
    </div>
  );
};
