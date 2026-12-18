import { MachineProfile } from './types';

export const DEFAULT_MACHINES: MachineProfile[] = [
  {
    id: 'default-laser',
    name: 'GRBL Laser · 810×460',
    kind: 'laser',
    widthMm: 810,
    heightMm: 460,
    maxS: 1000,
    maxSpeedMmMin: 10000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'default-vinyl',
    name: 'Megacut 1350',
    kind: 'vinyl',
    widthMm: 1350,
    heightMm: 5000,
    protocol: 'HPGL / DMPL',
  },
];

export const MACHINE_CATALOG: MachineProfile[] = [
  // GRBL Diode & CO2 Lasers
  {
    id: 'cat-sculpfun-s9',
    name: 'Sculpfun S9 / S10 / S30',
    kind: 'laser',
    widthMm: 410,
    heightMm: 400,
    maxS: 1000,
    maxSpeedMmMin: 6000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'cat-sculpfun-ext',
    name: 'Sculpfun S30 Pro Max (Ext.)',
    kind: 'laser',
    widthMm: 935,
    heightMm: 905,
    maxS: 1000,
    maxSpeedMmMin: 6000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'cat-xtool-d1',
    name: 'xTool D1 Pro',
    kind: 'laser',
    widthMm: 430,
    heightMm: 390,
    maxS: 1000,
    maxSpeedMmMin: 12000,
    useM4: true,
    protocol: 'GRBL',
  },
  {
    id: 'cat-ortur-lm3',
    name: 'Ortur Laser Master 3',
    kind: 'laser',
    widthMm: 400,
    heightMm: 400,
    maxS: 1000,
    maxSpeedMmMin: 20000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'cat-atomstack-a5',
    name: 'Atomstack A5 / X20 Pro',
    kind: 'laser',
    widthMm: 410,
    heightMm: 400,
    maxS: 1000,
    maxSpeedMmMin: 10000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'cat-creality-falcon2',
    name: 'Creality Falcon2',
    kind: 'laser',
    widthMm: 400,
    heightMm: 415,
    maxS: 1000,
    maxSpeedMmMin: 12000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  {
    id: 'cat-k40-grbl',
    name: 'K40 CO2 (GRBL-konv.)',
    kind: 'laser',
    widthMm: 300,
    heightMm: 200,
    maxS: 1000,
    maxSpeedMmMin: 15000,
    useM4: true,
    protocol: 'GRBL 1.1+',
  },
  // HPGL / DMPL Vinyl Plotters
  {
    id: 'cat-vevor-720',
    name: 'Vevor / PCut 720',
    kind: 'vinyl',
    widthMm: 720,
    heightMm: 5000,
    protocol: 'HPGL / DMPL',
  },
  {
    id: 'cat-refine-mh1351',
    name: 'Vevor / Refine MH-1351',
    kind: 'vinyl',
    widthMm: 1350,
    heightMm: 5000,
    protocol: 'HPGL / DMPL',
  },
  {
    id: 'cat-uscutter-sc2',
    name: 'USCutter SC2 / Titan 28"',
    kind: 'vinyl',
    widthMm: 710,
    heightMm: 5000,
    protocol: 'HPGL',
  },
  {
    id: 'cat-roland-gs24',
    name: 'Roland CAMM-1 GS-24',
    kind: 'vinyl',
    widthMm: 584,
    heightMm: 5000,
    protocol: 'HPGL',
  },
  {
    id: 'cat-graphtec-ce7000',
    name: 'Graphtec CE7000-60',
    kind: 'vinyl',
    widthMm: 603,
    heightMm: 5000,
    protocol: 'HPGL / GP-GL',
  },
  {
    id: 'cat-summacut-d60',
    name: 'SummaCut D60',
    kind: 'vinyl',
    widthMm: 630,
    heightMm: 5000,
    protocol: 'HPGL / DMPL',
  },
];

const BRAND_KEYWORDS = [
  'sculpfun',
  'xtool',
  'ortur',
  'atomstack',
  'creality',
  'falcon',
  'k40',
  'roland',
  'graphtec',
  'summa',
  'summacut',
  'uscutter',
  'vevor',
  'refine',
  'pcut',
  'megacut',
];

/** Match a connected GRBL laser against the saved machine library using $130/$131/$110/$30 and firmware/USB clues. */
export function matchLaserProfile(
  machines: MachineProfile[],
  info: { widthMm?: number; heightMm?: number; maxS?: number; maxSpeedMmMin?: number; firmware?: string; portHint?: string },
): MachineProfile | null {
  const candidates = machines.filter((m) => m.kind === 'laser');
  if (!candidates.length) return null;

  const fw = `${info.firmware ?? ''} ${info.portHint ?? ''}`.toLowerCase();
  let best: MachineProfile | null = null;
  let bestScore = 0;

  for (const m of candidates) {
    let score = 0;
    const nameL = m.name.toLowerCase();

    if (info.widthMm && info.heightMm) {
      const dw = Math.abs(m.widthMm - info.widthMm);
      const dh = Math.abs(m.heightMm - info.heightMm);
      if (dw <= 5 && dh <= 5) {
        score += 100;
      } else if (dw <= 25 && dh <= 25) {
        score += 40;
      }
    }

    for (const kw of BRAND_KEYWORDS) {
      if (fw.includes(kw) && nameL.includes(kw)) {
        score += 50;
        break;
      }
    }

    if (info.maxSpeedMmMin && m.maxSpeedMmMin) {
      if (Math.abs(m.maxSpeedMmMin - info.maxSpeedMmMin) <= 1500) {
        score += 15;
      }
    }

    if (info.maxS && m.maxS && Math.abs(m.maxS - info.maxS) <= 5) {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }

  return bestScore >= 50 ? best : null;
}
