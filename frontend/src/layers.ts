import { CadShape, LayerConfig, MaterialPreset, VinylConfig, LaserJobOptions } from './types';

const PALETTE_COLORS: string[] = [
  '#f8fafc', // C00 Hvid/Sort (kontrast på mørk baggrund)
  '#3b82f6', // C01 Blå
  '#ef4444', // C02 Rød
  '#22c55e', // C03 Grøn
  '#eab308', // C04 Gul
  '#f97316', // C05 Orange
  '#06b6d4', // C06 Cyan
  '#d946ef', // C07 Magenta
  '#a855f7', // C08 Lilla
  '#14b8a6', // C09 Turkis
  '#84cc16', // C10 Lime
  '#f43f5e', // C11 Rosa
  '#60a5fa', // C12 Lyseblå
  '#fb923c', // C13 Rav
  '#34d399', // C14 Mint
  '#facc15', // C15 Solgul
  '#c084fc', // C16 Lavendel
  '#38bdf8', // C17 Himmelblå
  '#fb7185', // C18 Koral
  '#4ade80', // C19 Smaragd
  '#fbbf24', // C20 Guld
  '#818cf8', // C21 Indigo
  '#2dd4bf', // C22 Havgrøn
  '#a3e635', // C23 Æblegrøn
  '#e879f9', // C24 Orkidé
  '#94a3b8', // C25 Skifer
  '#d6d3d1', // C26 Sten
  '#fda4af', // C27 Fersken
  '#67e8f9', // C28 Isblå
  '#fde047', // C29 Citron
];

const CUT = 0;
const ENGRAVE = 1;
const MARK = 2;
const IMAGE = 3;

const NAMED_LAYERS: Record<number, Partial<LayerConfig>> = {
  [CUT]: { name: 'Gennemskæring', mode: 'line', speed: 350, power: 85, airAssist: true, order: 90 },
  [ENGRAVE]: { name: 'Gravering', mode: 'fill', speed: 3000, power: 35, order: 0 },
  [MARK]: { name: 'Markering', order: 2 },
  [IMAGE]: { name: 'Billede', mode: 'image', speed: 3000, power: 45, minPower: 0, lineInterval: 0.12, order: 1 },
};

/** Nye figurer af denne slags må ikke lande på skærelaget. */
export function defaultLayerFor(
  kind: CadShape['kind'] | 'qr' | 'barcode',
  layers: Record<number, LayerConfig> = createDefaultLayers()
): number {
  const wanted = kind === 'image' ? IMAGE : kind === 'text' || kind === 'qr' || kind === 'barcode' ? ENGRAVE : CUT;
  if (wanted === CUT) return CUT;
  const mode = wanted === IMAGE ? 'image' : 'fill';
  const fits = (l?: LayerConfig) => Boolean(l && l.output && !l.isTool && l.mode === mode);
  if (fits(layers[wanted])) return wanted;
  return Object.values(layers).find(fits)?.id ?? ENGRAVE;
}

export function createDefaultLayers(): Record<number, LayerConfig> {
  const layers: Record<number, LayerConfig> = {};
  for (let i = 0; i < PALETTE_COLORS.length; i++) {
    const code = `C${String(i).padStart(2, '0')}`;
    const isFill = i === 4 || i === 7;
    layers[i] = {
      id: i,
      code,
      name: `Lag ${code}`,
      color: PALETTE_COLORS[i],
      order: i,
      mode: isFill ? 'fill' : 'line',
      speed: isFill ? 3000 : 1200,
      power: isFill ? 35 : 30,
      minPower: 10,
      passes: 1,
      zStep: 0,
      lineInterval: 0.15,
      fillAngle: 0,
      overscan: 5,
      kerf: 0,
      airAssist: false,
      output: true,
      show: true,
      tabsEnabled: false,
      tabSpacing: 40,
      tabSize: 1.0,
      tabCount: 2,
      ...NAMED_LAYERS[i],
    };
  }
  // LightBurn T1 / T2 Tool Layers (never output to laser)
  layers[30] = {
    id: 30,
    code: 'T1',
    name: 'Hjælpelag T1 (skæres ikke)',
    color: '#fb923c',
    isTool: true,
    order: 98,
    mode: 'line',
    speed: 1000,
    power: 0,
    minPower: 0,
    passes: 1,
    zStep: 0,
    lineInterval: 0.15,
    fillAngle: 0,
    overscan: 0,
    kerf: 0,
    airAssist: false,
    output: false,
    show: true,
    tabsEnabled: false,
    tabSpacing: 40,
    tabSize: 1.0,
  };
  layers[31] = {
    id: 31,
    code: 'T2',
    name: 'Hjælpelag T2 (skæres ikke)',
    color: '#38bdf8',
    isTool: true,
    order: 99,
    mode: 'line',
    speed: 1000,
    power: 0,
    minPower: 0,
    passes: 1,
    zStep: 0,
    lineInterval: 0.15,
    fillAngle: 0,
    overscan: 0,
    kerf: 0,
    airAssist: false,
    output: false,
    show: true,
    tabsEnabled: false,
    tabSpacing: 40,
    tabSize: 1.0,
  };
  return layers;
}

export const DEFAULT_VINYL_CONFIG: VinylConfig = {
  machineWidth: 1350,
  foilPreset: '610',
  areaX: 610,
  areaY: 1000,
  copies: 1,
  columns: 1,
  spacing: 5,
  weed: 5,
  overcut: 0.3,
  insideFirst: true,
  returnToOrigin: true,
  mirrorX: false,
  bladeOffset: 0.25,
};

export const DEFAULT_LASER_OPTIONS: LaserJobOptions = {
  startFrom: 'absolute',
  originAnchor: 'bl',
  bedWidth: 810,
  bedHeight: 460,
  maxS: 1000,
  useM4: true,
  returnToOrigin: true,
};

export const DEFAULT_MATERIALS: MaterialPreset[] = [
  {
    id: 'birch-3mm-cut',
    material: 'Birkekrydsfiner',
    thickness: '3 mm',
    operation: 'Gennemskæring',
    mode: 'line',
    speed: 320,
    power: 90,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'birch-3mm-engrave',
    material: 'Birkekrydsfiner',
    thickness: '3 mm',
    operation: 'Mørk gravering',
    mode: 'fill',
    speed: 3500,
    power: 45,
    passes: 1,
    lineInterval: 0.12,
    airAssist: false,
  },
  {
    id: 'acrylic-3mm-cut',
    material: 'Sort akryl',
    thickness: '3 mm',
    operation: 'Skæring',
    mode: 'line',
    speed: 250,
    power: 95,
    passes: 2,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'leather-2mm-engrave',
    material: 'Læder',
    thickness: '2 mm',
    operation: 'Logo-gravering',
    mode: 'fill',
    speed: 4000,
    power: 28,
    passes: 1,
    lineInterval: 0.14,
    airAssist: false,
  },
  {
    id: 'slate-engrave',
    material: 'Skifer',
    thickness: '5 mm',
    operation: 'Hvid gravering',
    mode: 'fill',
    speed: 3000,
    power: 55,
    passes: 1,
    lineInterval: 0.12,
    airAssist: false,
  },
  {
    id: 'cardboard-cut',
    material: 'Bølgepap',
    thickness: '3 mm',
    operation: 'Hurtig skæring',
    mode: 'line',
    speed: 1200,
    power: 55,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'birch-4mm-cut',
    material: 'Birkekrydsfiner',
    thickness: '4 mm',
    operation: 'Gennemskæring',
    mode: 'line',
    speed: 240,
    power: 95,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'birch-6mm-cut',
    material: 'Birkekrydsfiner',
    thickness: '6 mm',
    operation: 'Gennemskæring (2 gange)',
    mode: 'line',
    speed: 220,
    power: 95,
    passes: 2,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'mdf-3mm-cut',
    material: 'MDF',
    thickness: '3 mm',
    operation: 'Gennemskæring',
    mode: 'line',
    speed: 260,
    power: 90,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'mdf-3mm-engrave',
    material: 'MDF',
    thickness: '3 mm',
    operation: 'Kontrast-gravering',
    mode: 'fill',
    speed: 3200,
    power: 40,
    passes: 1,
    lineInterval: 0.12,
    airAssist: false,
  },
  {
    id: 'poplar-3mm-cut',
    material: 'Poppelkrydsfiner',
    thickness: '3 mm',
    operation: 'Let skæring',
    mode: 'line',
    speed: 420,
    power: 85,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'bamboo-engrave',
    material: 'Bambus (skærebræt)',
    thickness: '10 mm',
    operation: 'Foto-gravering',
    mode: 'image',
    speed: 3000,
    power: 48,
    passes: 1,
    lineInterval: 0.12,
    airAssist: false,
  },
  {
    id: 'cork-3mm-engrave',
    material: 'Kork',
    thickness: '3 mm',
    operation: 'Blød gravering',
    mode: 'fill',
    speed: 4200,
    power: 22,
    passes: 1,
    lineInterval: 0.14,
    airAssist: false,
  },
  {
    id: 'anodized-alu-engrave',
    material: 'Eloxeret aluminium',
    thickness: '1 mm',
    operation: 'Hvid gravering',
    mode: 'fill',
    speed: 2800,
    power: 70,
    passes: 1,
    lineInterval: 0.08,
    airAssist: false,
  },
  {
    id: 'stainless-marking',
    material: 'Rustfrit stål',
    thickness: '1 mm',
    operation: 'Sort mærkning',
    mode: 'fill',
    speed: 600,
    power: 100,
    passes: 1,
    lineInterval: 0.06,
    airAssist: false,
  },
  {
    id: 'kraft-paper-cut',
    material: 'Karton',
    thickness: '0,5 mm',
    operation: 'Skæring',
    mode: 'line',
    speed: 2200,
    power: 40,
    passes: 1,
    lineInterval: 0.15,
    airAssist: true,
  },
  {
    id: 'denim-engrave',
    material: 'Denim',
    thickness: '1 mm',
    operation: 'Lys gravering',
    mode: 'fill',
    speed: 4500,
    power: 18,
    passes: 1,
    lineInterval: 0.15,
    airAssist: false,
  },
];
