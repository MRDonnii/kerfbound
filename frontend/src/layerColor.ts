import type { LayerConfig } from './types';

/** Sort på mørk baggrund og hvid på lys kan ikke ses, så de to vises omvendt i det tema, hvor de ville forsvinde. */
export function layerColor(layer: Pick<LayerConfig, 'color'> | undefined, theme: 'dark' | 'light'): string {
  const color = layer?.color ?? '#808080';
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return color;
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16));
  const light = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (theme === 'dark' && light < 0.12) return '#dfe4e0';
  if (theme === 'light' && light > 0.9) return '#7d857f';
  return color;
}
