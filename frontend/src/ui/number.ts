/** Dansk talformat: komma som decimaltegn, højst `digits` decimaler, ingen overflødige nuller. */
export function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded).replace('.', ',');
}

/**
 * Læser et tal, som et menneske skriver det: »2,5«, »2.5«, »1.200«, »1 200,5«, »-3«, »12 mm«.
 * Returnerer null, når det ikke er et tal.
 */
export function parseNumber(raw: string): number | null {
  let text = raw.trim().replace(/[\s\u00a0']/g, '').replace(/[a-zæøå%°²/]+$/i, '').replace(/^\+/, '').replace('−', '-');
  if (!text) return null;
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    // Begge tegn: det sidste er decimaltegnet.
    text = comma > dot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (comma >= 0) {
    text = text.replace(',', '.');
  } else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '');
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} t ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleString('da-DK', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
