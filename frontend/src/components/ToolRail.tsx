import React from 'react';
import {
  Circle,
  Crosshair,
  Hexagon,
  Minus,
  MousePointer2,
  Pencil,
  PenTool,
  Ruler,
  Square,
  Type,
} from 'lucide-react';
import { MachineMode, ToolId } from '../types';

interface Props {
  mode: MachineMode;
  activeTool: ToolId;
  onSelectTool: (tool: ToolId) => void;
}

const TOOLS: { id: ToolId; label: string; key: string; icon: React.ReactNode; laserOnly?: boolean }[] = [
  { id: 'select', label: 'Vælg & transformér', key: 'V', icon: <MousePointer2 size={17} /> },
  { id: 'node', label: 'Redigér noder (punkter)', key: 'N', icon: <PenTool size={17} /> },
  { id: 'rect', label: 'Rektangel', key: 'R', icon: <Square size={17} /> },
  { id: 'ellipse', label: 'Ellipse / Cirkel', key: 'E', icon: <Circle size={17} /> },
  { id: 'polygon', label: 'Polygon (6-kant)', key: 'P', icon: <Hexagon size={17} /> },
  { id: 'line', label: 'Linje', key: 'L', icon: <Minus size={17} /> },
  { id: 'pen', label: 'Polylinje-pen (klik punkter, dobbeltklik for at afslutte)', key: 'K', icon: <Pencil size={17} /> },
  { id: 'text', label: 'Tekst', key: 'T', icon: <Type size={17} /> },
  { id: 'measure', label: 'Måleværktøj (mm)', key: 'M', icon: <Ruler size={17} /> },
  { id: 'move-laser', label: 'Click-to-Move (flyt laserhoved til klik)', key: 'G', icon: <Crosshair size={17} />, laserOnly: true },
];

export const ToolRail: React.FC<Props> = ({ mode, activeTool, onSelectTool }) => {
  return (
    <aside className="tool-rail" aria-label="Tegneværktøjer">
      {TOOLS.filter((t) => !t.laserOnly || mode === 'laser').map((t) => (
        <button
          key={t.id}
          type="button"
          className={`tool-btn ${activeTool === t.id ? 'active' : ''}`}
          onClick={() => onSelectTool(t.id)}
          title={`${t.label} (${t.key})`}
        >
          {t.icon}
          <span className="tool-key">{t.key}</span>
        </button>
      ))}
    </aside>
  );
};
