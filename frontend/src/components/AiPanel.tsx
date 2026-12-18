import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Copy, ImagePlus, Send, Settings, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../api';
import { AiConfig, CadShape, LaserJobOptions, LaserView, LayerConfig, MachineMode, VinylConfig } from '../types';

interface Props {
  mode: MachineMode;
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  laserOptions: LaserJobOptions;
  vinylConfig: VinylConfig;
  laser: LaserView | null;
  onApplyLayerPreset?: (patch: Partial<LayerConfig>) => void;
  onApplyMultipleLayers?: (presets: Partial<LayerConfig>[]) => void;
  onApplyVinylPreset?: (patch: Partial<VinylConfig>) => void;
  onInsertText?: (text: string) => void;
  onInsertBatchTexts?: (texts: string[]) => void;
  onInsertSvg?: (svg: string, label: string) => void;
  onOpenAiSettings: () => void;
}

function normalizeLaserObj(obj: Record<string, unknown>): Partial<LayerConfig> | null {
  const speed = Number(obj.speed);
  const power = Number(obj.power);
  if (!Number.isFinite(speed) || !Number.isFinite(power)) return null;
  const modeVal = obj.mode === 'fill' || obj.mode === 'line' || obj.mode === 'offset-fill' ? obj.mode : 'line';
  return {
    mode: modeVal,
    speed: Math.max(50, Math.min(20000, Math.round(speed))),
    power: Math.max(1, Math.min(100, Math.round(power))),
    passes: Math.max(1, Math.min(20, Math.round(Number(obj.passes) || 1))),
    airAssist: typeof obj.airAssist === 'boolean' ? obj.airAssist : modeVal === 'line',
    tabsEnabled: typeof obj.tabsEnabled === 'boolean' ? obj.tabsEnabled : undefined,
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined,
  };
}

function parseLaserSuggestions(text: string): Partial<LayerConfig>[] {
  const jsonBlocks = text.match(/```json\s*([\s\S]*?)```/gi) || [];
  for (const block of jsonBlocks) {
    const inner = block.replace(/```json\s*/i, '').replace(/```$/, '').trim();
    try {
      const parsed = JSON.parse(inner);
      if (parsed && Array.isArray(parsed.layers)) {
        const list = parsed.layers
          .map((item: unknown) => (item && typeof item === 'object' ? normalizeLaserObj(item as Record<string, unknown>) : null))
          .filter((x: Partial<LayerConfig> | null): x is Partial<LayerConfig> => x !== null);
        if (list.length > 0) return list;
      }
      if (parsed && typeof parsed === 'object') {
        const single = normalizeLaserObj(parsed as Record<string, unknown>);
        if (single) return [single];
      }
    } catch { /* fall through to regex */ }
  }

  // Fallback: inline JSON object
  const inline = text.match(/\{[^{}]*"speed"\s*:\s*\d+[^{}]*\}/i);
  if (inline) {
    try {
      const single = normalizeLaserObj(JSON.parse(inline[0]));
      if (single) return [single];
    } catch { /* fall through */ }
  }

  // Fallback: Danish prose ("1200 mm/min" + "45%" / "45 %")
  const speedM = text.match(/(\d{2,5})\s*mm\/min/i);
  const powerM = text.match(/(\d{1,3})\s*%/);
  if (speedM && powerM) {
    const speed = Math.max(50, Math.min(20000, Number(speedM[1])));
    const power = Math.max(1, Math.min(100, Number(powerM[1])));
    const passesM = text.match(/(\d{1,2})\s*(?:pass|passes|gennemløb|gange)/i);
    const isFill = /graver|fill/i.test(text) && !/skær\s+(?:igennem|omrids)/i.test(text);
    const airAssist = !/air\s*assist\s*:\s*(?:fra|nej|off|false)/i.test(text);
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
  const jsonBlocks = text.match(/```json\s*([\s\S]*?)```/gi) || [];
  for (const block of jsonBlocks) {
    const inner = block.replace(/```json\s*/i, '').replace(/```$/, '').trim();
    try {
      const obj = JSON.parse(inner);
      if (obj && typeof obj === 'object') {
        const patch: Partial<VinylConfig> = {};
        if (typeof obj.mirrorX === 'boolean') patch.mirrorX = obj.mirrorX;
        if (Number.isFinite(Number(obj.overcut))) patch.overcut = Math.max(0, Math.min(5, Number(obj.overcut)));
        if (Number.isFinite(Number(obj.bladeOffset))) patch.bladeOffset = Math.max(0, Math.min(2, Number(obj.bladeOffset)));
        if (Number.isFinite(Number(obj.weed))) patch.weed = Math.max(0, Math.min(50, Number(obj.weed)));
        if (Object.keys(patch).length > 0) return patch;
      }
    } catch { /* fall through */ }
  }
  const patch: Partial<VinylConfig> = {};
  const oc = text.match(/overcut[:\s]*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (oc) patch.overcut = Math.max(0, Math.min(5, Number(oc[1].replace(',', '.'))));
  const bo = text.match(/(?:blade\s*)?offset[:\s]*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (bo) patch.bladeOffset = Math.max(0, Math.min(2, Number(bo[1].replace(',', '.'))));
  if (/spejlvend\w*\s*(?::|=)?\s*(?:til|ja|true)/i.test(text) || /husk.*spejlvend/i.test(text)) {
    patch.mirrorX = true;
  } else if (/spejlvend\w*\s*(?::|=)?\s*(?:fra|nej|false)/i.test(text)) {
    patch.mirrorX = false;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

interface ChatMsg {
  role: 'user' | 'assistant' | 'error';
  text: string;
  meta?: string;
}

function providerLabel(cfg: AiConfig | null): string {
  if (!cfg) return 'AI indlæses...';
  if (!cfg.enabled) return 'AI slået fra';
  if (cfg.provider === 'ollama') return `Ollama · ${cfg.ollama_model}`;
  if (cfg.provider === 'gemini') return `Gemini · ${cfg.gemini_model}`;
  if (cfg.provider === 'openai') return `ChatGPT · ${cfg.openai_model}`;
  return `Custom · ${cfg.custom_model || 'ikke sat'}`;
}

export const AiPanel: React.FC<Props> = ({
  mode,
  shapes,
  layers,
  laserOptions,
  vinylConfig,
  laser,
  onApplyLayerPreset,
  onApplyMultipleLayers,
  onApplyVinylPreset,
  onInsertText,
  onInsertBatchTexts,
  onInsertSvg,
  onOpenAiSettings,
}) => {
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.getAiConfig().then(setCfg).catch(() => {});
  }, []);

  const contextText = useMemo(() => {
    const lines: string[] = [];
    lines.push(`Tilstand: ${mode === 'laser' ? 'GRBL Laser' : 'HPGL Vinylplotter'}`);
    lines.push(`Antal objekter på canvas: ${shapes.length}`);
    if (mode === 'laser') {
      lines.push(`Arbejdsområde: ${laserOptions.bedWidth}×${laserOptions.bedHeight} mm, maxS=${laserOptions.maxS}, M4=${laserOptions.useM4}`);
      const usedLayerIds = Array.from(new Set(shapes.map((s) => s.layerId)));
      for (const id of usedLayerIds.slice(0, 8)) {
        const l = layers[id];
        if (!l) continue;
        lines.push(`Lag C${String(id).padStart(2, '0')} (${l.name}): mode=${l.mode}, speed=${l.speed} mm/min, power=${l.power}%, passes=${l.passes}, air=${l.airAssist}, tabs=${l.tabsEnabled}`);
      }
      if (laser?.profile?.firmware) {
        lines.push(`GRBL firmware: ${laser.profile.firmware}`);
      }
      lines.push(`Laser tilsluttet: ${laser?.connected ? 'ja' : 'nej'}, homed: ${laser?.homed ? 'ja' : 'nej'}`);
    } else {
      lines.push(`Foliebredde: ${vinylConfig.areaX} mm (maskine ${vinylConfig.machineWidth} mm)`);
      lines.push(`Spejlvendt (HTV): ${vinylConfig.mirrorX ? 'ja' : 'nej'}, weeding-margen: ${vinylConfig.weed} mm, overcut: ${vinylConfig.overcut} mm`);
      lines.push(`Pris: ${vinylConfig.foilPricePerSqm ?? 95} kr/m²`);
    }
    return lines.join('\n');
  }, [mode, shapes, layers, laserOptions, vinylConfig, laser]);

  const ask = async (prompt: string, image?: { base64: string; mime: string; label: string }) => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: image ? `🖼️ ${image.label}: ${trimmed}` : trimmed },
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
      setMessages((prev) => [
        ...prev,
        { role: 'error', text: (err as Error).message || 'AI-kald fejlede.' },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      ask(
        mode === 'laser'
          ? 'Vurdér billedet til lasergravering: hvilken dither-metode (Jarvis, Stucki, Atkinson, Halftone eller Image Trace) passer bedst, og hvilke råd giver du om kontrast/lysstyrke og opløsning?'
          : 'Vurdér billedet til vinylskæring: egner det sig til Image Trace/kontur, og hvad skal jeg forenkle for at få nem afpilning?',
        { base64: dataUrl, mime: file.type || 'image/png', label: file.name },
      );
    };
    reader.readAsDataURL(file);
  };

  const quickActions =
    mode === 'laser'
      ? [
          {
            label: 'Pre-flight tjek',
            prompt: 'Gennemgå mit aktive laserprojekt og advar kort om fejl eller forbedringer (tabs, hastighed/effekt, air assist, sikkerhed).',
          },
          {
            label: 'Lag-forslag',
            prompt: 'Foreslå gode start-indstillinger (gravering + skæring) til 3 mm birkefiner på min diode-laser.',
          },
          {
            label: 'Kundetilbud',
            prompt: 'Skriv en kort, venlig dansk tilbudstekst til kunden ud fra projektet (med pladsholdere til pris/levering).',
          },
          {
            label: 'GRBL-hjælp',
            prompt: 'Forklar kort den aktuelle GRBL-status og hvad jeg bør tjekke, hvis noget ikke vil køre.',
          },
        ]
      : [
          {
            label: 'Vinyl-tjek',
            prompt: 'Gennemgå min aktive vinyl-opsætning (foliebredde, HTV-spejlvending, weeding-ramme, overcut) og giv korte råd.',
          },
          {
            label: 'Folie-indstillinger',
            prompt: 'Giv anbefalede indstillinger for Oracal 651 og HTV flex (spejlvending, overcut, blade offset, afpilning).',
          },
          {
            label: 'Kundetilbud',
            prompt: 'Skriv en kort, venlig dansk tilbudstekst for denne vinylopgave (med pladsholder til pris/levering).',
          },
          {
            label: 'Afpilnings-tips',
            prompt: 'Giv 3 korte tips til nemmere afpilning og montering af denne type vinyl-design.',
          },
        ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, height: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Sparkles size={15} color="#a78bfa" />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>AI Værksteds-hjælper</div>
            <div style={{ fontSize: 10, opacity: 0.72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {providerLabel(cfg)}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              title="Ryd samtale"
              style={{ padding: '4px 6px' }}
              onClick={() => setMessages([])}
            >
              <Trash2 size={13} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            title="AI-opsætning (Ollama / Gemini / ChatGPT)"
            style={{ padding: '4px 6px' }}
            onClick={onOpenAiSettings}
          >
            <Settings size={13} />
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        {quickActions.map((qa) => (
          <button
            key={qa.label}
            type="button"
            className="btn"
            disabled={busy}
            style={{ fontSize: 11, padding: '6px 8px', justifyContent: 'center' }}
            onClick={() => ask(qa.prompt)}
          >
            {qa.label}
          </button>
        ))}
      </div>

      <select
        defaultValue=""
        disabled={busy}
        aria-label="Vælg materiale til AI-anbefaling"
        onChange={(e) => {
          const mat = e.target.value;
          e.target.value = '';
          if (!mat) return;
          ask(
            mode === 'laser'
              ? `Giv mig præcise start-indstillinger (gravering + skæring: hastighed mm/min, effekt %, passes, air assist, tabs og fokus-tip) til "${mat}" på min GRBL-laser. Nævn kort sikkerhed hvis relevant. Afslut med én kompakt \`\`\`json\`\`\`-blok for den vigtigste indstilling med felterne: {"name":"${mat}","mode":"line","speed":600,"power":80,"passes":1,"airAssist":true}.`
              : `Giv mig præcise skære-indstillinger (overcut, blade offset, spejlvending, knivvinkel og afpilningstips) til "${mat}" på min vinylplotter.`,
          );
        }}
        style={{
          background: 'var(--bg-input)',
          border: '1px solid var(--border)',
          color: 'var(--text)',
          borderRadius: 6,
          padding: '6px 8px',
          fontSize: 11.5,
        }}
      >
        <option value="">Materiale-råd (1 klik)...</option>
        {mode === 'laser' ? (
          <>
            <option value="3 mm birkefiner">3 mm birkefiner</option>
            <option value="5 mm krydsfiner">5 mm krydsfiner</option>
            <option value="3 mm sort akryl">3 mm sort akryl</option>
            <option value="Ægte læder (2 mm)">Ægte læder (2 mm)</option>
            <option value="Skifer / granit (gravering)">Skifer / granit (gravering)</option>
            <option value="Anodiseret aluminium">Anodiseret aluminium</option>
            <option value="Kork / bordskåner">Kork / bordskåner</option>
            <option value="Bølgepap / karton">Bølgepap / karton</option>
          </>
        ) : (
          <>
            <option value="Oracal 651 (Mat/Blank)">Oracal 651 (Mat/Blank)</option>
            <option value="HTV Flex (T-shirt)">HTV Flex (T-shirt)</option>
            <option value="Refleksfolie">Refleksfolie</option>
            <option value="Frostet vinduesfolie">Frostet vinduesfolie</option>
            <option value="Print & Cut klistermærke-vinyl">Print &amp; Cut klistermærke-vinyl</option>
          </>
        )}
      </select>

      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          style={{ flex: 1, fontSize: 11, padding: '6px 8px', justifyContent: 'center', border: '1px dashed var(--border)' }}
          onClick={() => fileRef.current?.click()}
        >
          <ImagePlus size={13} /> Analysér billede
        </button>
        {mode === 'laser' && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            title="Hent live billede fra laserens kamera og analysér placering eller materialetest"
            style={{ flex: 1, fontSize: 11, padding: '6px 8px', justifyContent: 'center', border: '1px dashed var(--border)' }}
            onClick={async () => {
              try {
                const res = await fetch('/api/laser/camera');
                if (!res.ok) throw new Error('Kamera er ikke konfigureret eller offline');
                const blob = await res.blob();
                const reader = new FileReader();
                reader.onload = () => {
                  ask(
                    'Analysér billedet fra laserens kamera: hvordan ser materialeplacering, evt. materialetestgitter eller brandmærker ud? Hvilke konkrete råd giver du?',
                    { base64: String(reader.result || ''), mime: blob.type || 'image/jpeg', label: 'Laser-kamera' },
                  );
                };
                reader.readAsDataURL(blob);
              } catch (err) {
                setMessages((prev) => [
                  ...prev,
                  { role: 'error', text: (err as Error).message || 'Kunne ikke hente kamerabillede.' },
                ]);
              }
            }}
          >
            <Camera size={13} /> Analysér kamera
          </button>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleImagePick}
      />

      {onInsertSvg && (
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn"
            disabled={busy}
            style={{ flex: 1, fontSize: 10.5, padding: '6px 6px', justifyContent: 'center' }}
            onClick={() => {
              const desc = window.prompt('Beskriv figuren du vil tegne (fx: hjerte med hul i toppen til nøglering):');
              if (!desc?.trim()) return;
              ask(
                `Tegn en enkel, skæreklar sort-streg SVG-vektor for: "${desc.trim()}". Returnér KUN én ren \`\`\`svg\`\`\`-blok med viewBox="0 0 100 100", fill="none", stroke="#000", stroke-width="1". Ingen forklaring.`,
              );
            }}
          >
            <Sparkles size={12} /> Tegn figur (SVG)
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            style={{ flex: 1, fontSize: 10.5, padding: '6px 6px', justifyContent: 'center' }}
            onClick={() => {
              const err = window.prompt('Indsæt fejltekst, GRBL-alarm eller problem du vil have forklaret:');
              if (!err?.trim()) return;
              ask(`Forklar denne fejl/alarm på almindeligt dansk og giv 2-3 konkrete løsningstrin:\n"${err.trim()}"`);
            }}
          >
            Forklar fejl
          </button>
        </div>
      )}

      <div
        style={{
          flex: '1 1 auto',
          minHeight: 160,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: 8,
          borderRadius: 8,
          background: 'rgba(0,0,0,0.22)',
          border: '1px solid var(--border)',
        }}
      >
        {messages.length === 0 && (
          <div style={{ fontSize: 11.5, opacity: 0.72, lineHeight: 1.45 }}>
            Spørg om materialer, hastighed/effekt, fejlfinding, skilte-tekster eller klik en hurtigknap ovenfor.
            <br />
            <br />
            Understøtter <strong>Ollama</strong> (lokal), <strong>Google Gemini</strong>, <strong>ChatGPT</strong> og <strong>Custom</strong>.
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            style={{
              alignSelf: m.role === 'user' ? 'flex-end' : 'stretch',
              maxWidth: m.role === 'user' ? '92%' : '100%',
              padding: '7px 9px',
              borderRadius: 7,
              fontSize: 11.5,
              lineHeight: 1.45,
              whiteSpace: 'pre-wrap',
              background:
                m.role === 'user'
                  ? 'rgba(139, 92, 246, 0.25)'
                  : m.role === 'error'
                  ? 'rgba(239, 68, 68, 0.18)'
                  : 'rgba(255,255,255,0.06)',
              border:
                m.role === 'error' ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid rgba(255,255,255,0.08)',
            }}
          >
            {m.text}
            {(m.meta || m.role === 'assistant') && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 9.5, opacity: 0.55 }}>{m.meta ?? ''}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {m.role === 'assistant' && mode === 'laser' && (onApplyMultipleLayers || onApplyLayerPreset) && (() => {
                    const suggestions = parseLaserSuggestions(m.text);
                    if (suggestions.length === 0) return null;
                    return (
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ fontSize: 10, padding: '3px 8px', fontWeight: 600 }}
                        onClick={() => {
                          if (suggestions.length > 1 && onApplyMultipleLayers) {
                            onApplyMultipleLayers(suggestions);
                          } else if (onApplyLayerPreset) {
                            onApplyLayerPreset(suggestions[0]);
                          }
                        }}
                      >
                        ✓ Brug forslag{suggestions.length > 1 ? ` (${suggestions.length} lag)` : ''}
                      </button>
                    );
                  })()}
                  {m.role === 'assistant' && mode === 'vinyl' && onApplyVinylPreset && (() => {
                    const patch = parseVinylSuggestion(m.text);
                    if (!patch) return null;
                    return (
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ fontSize: 10, padding: '3px 8px', fontWeight: 600 }}
                        onClick={() => onApplyVinylPreset(patch)}
                      >
                        ✓ Brug forslag
                      </button>
                    );
                  })()}
                  {m.role === 'assistant' && onInsertSvg && m.text.includes('<svg') && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ fontSize: 9.5, padding: '2px 6px' }}
                      onClick={() => {
                        const match = m.text.match(/<svg[\s\S]*?<\/svg>/i);
                        if (match) onInsertSvg(match[0], 'AI-figur.svg');
                      }}
                    >
                      + Indsæt SVG
                    </button>
                  )}
                  {m.role === 'assistant' && onInsertBatchTexts && (() => {
                    const lines = m.text
                      .replace(/```[\s\S]*?```/g, '')
                      .split('\n')
                      .filter((l) => /^[-*•\d]+[.)]?\s+/.test(l.trim()))
                      .map((l) => l.trim().replace(/^[-*•\d]+[.)]?\s+/, '').replace(/^["']|["']$/g, '').trim())
                      .filter((l) => l.length > 0 && l.length <= 45);
                    if (lines.length < 2) return null;
                    return (
                      <button
                        type="button"
                        className="btn"
                        style={{ fontSize: 9.5, padding: '2px 6px' }}
                        title="Opret alle listepunkterne som separate tekster på canvas"
                        onClick={() => onInsertBatchTexts(lines.slice(0, 12))}
                      >
                        + Opret {Math.min(lines.length, 12)} skilte
                      </button>
                    );
                  })()}
                  {m.role === 'assistant' && onInsertText && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ fontSize: 9.5, padding: '2px 5px', opacity: 0.85 }}
                      title="Indsæt AI-svarets første linje som tekst på canvas"
                      onClick={() => {
                        const line = m.text
                          .replace(/```[\s\S]*?```/g, '')
                          .split('\n')
                          .map((l) => l.replace(/^[-*•\d.)\s"]+/, '').replace(/["]+$/, '').trim())
                          .find((l) => l.length > 0 && l.length <= 60);
                        if (line) onInsertText(line);
                      }}
                    >
                      + Indsæt tekst
                    </button>
                  )}
                  {m.role === 'assistant' && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ fontSize: 9.5, padding: '2px 5px', opacity: 0.8 }}
                      onClick={() => {
                        navigator.clipboard?.writeText(m.text).then(() => {
                          setCopiedIdx(i);
                          setTimeout(() => setCopiedIdx(null), 1500);
                        }).catch(() => {});
                      }}
                    >
                      <Copy size={10} /> {copiedIdx === i ? 'Kopieret' : 'Kopiér'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
        {busy && <div style={{ fontSize: 11, opacity: 0.7 }}>Tænker...</div>}
      </div>

      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Spørg AI om dit projekt..."
          disabled={busy}
          style={{
            flex: 1,
            minWidth: 0,
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            color: 'var(--text)',
            borderRadius: 6,
            padding: '7px 9px',
            fontSize: 12,
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !input.trim()} style={{ padding: '7px 10px' }}>
          <Send size={13} />
        </button>
      </form>
    </div>
  );
};
