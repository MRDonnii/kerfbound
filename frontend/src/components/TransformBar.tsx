import React from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Grid,
  Group,
  Lock,
  Maximize2,
  Merge,
  Redo2,
  Spline,
  SquareDashed,
  Trash2,
  Undo2,
  Ungroup,
  Unlock,
} from 'lucide-react';
import { Bounds } from '../types';

interface Props {
  selectionCount: number;
  bounds: Bounds | null;
  rotation: number;
  lockAspect: boolean;
  onToggleLockAspect: () => void;
  onUpdateBounds: (patch: Partial<{ x: number; y: number; w: number; h: number }>) => void;
  onUpdateRotation: (deg: number) => void;
  onMirror: (axis: 'h' | 'v') => void;
  onAlign: (dir: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom') => void;
  onDistribute: (axis: 'h' | 'v') => void;
  onOffset: () => void;
  onWeld: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onConvertToPath: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  snapGrid: boolean;
  onToggleSnapGrid: () => void;
  onZoomFit: () => void;
}

export const TransformBar: React.FC<Props> = ({
  selectionCount,
  bounds,
  rotation,
  lockAspect,
  onToggleLockAspect,
  onUpdateBounds,
  onUpdateRotation,
  onMirror,
  onAlign,
  onDistribute,
  onOffset,
  onWeld,
  onGroup,
  onUngroup,
  onConvertToPath,
  onDuplicate,
  onDelete,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  snapGrid,
  onToggleSnapGrid,
  onZoomFit,
}) => {
  const hasSel = selectionCount > 0 && bounds !== null;

  return (
    <div className="transform-bar">
      <button className="btn btn-icon btn-ghost" disabled={!canUndo} onClick={onUndo} title="Fortryd (Ctrl+Z)">
        <Undo2 size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!canRedo} onClick={onRedo} title="Gentag (Ctrl+Y)">
        <Redo2 size={14} />
      </button>

      <div className="tb-sep" />

      <label className="num-field" title="X-position (mm)">
        X
        <input
          type="number"
          step={0.5}
          disabled={!hasSel}
          value={hasSel ? Number(bounds.minX.toFixed(2)) : ''}
          onChange={(e) => onUpdateBounds({ x: parseFloat(e.target.value) || 0 })}
        />
      </label>
      <label className="num-field" title="Y-position (mm)">
        Y
        <input
          type="number"
          step={0.5}
          disabled={!hasSel}
          value={hasSel ? Number(bounds.minY.toFixed(2)) : ''}
          onChange={(e) => onUpdateBounds({ y: parseFloat(e.target.value) || 0 })}
        />
      </label>
      <label className="num-field" title="Bredde (mm)">
        B
        <input
          type="number"
          step={0.5}
          min={0.5}
          disabled={!hasSel}
          value={hasSel ? Number(bounds.width.toFixed(2)) : ''}
          onChange={(e) => onUpdateBounds({ w: Math.max(0.5, parseFloat(e.target.value) || 1) })}
        />
      </label>
      <button
        className={`btn btn-icon ${lockAspect ? 'btn-active' : 'btn-ghost'}`}
        onClick={onToggleLockAspect}
        title="Lås højde/bredde-forhold"
      >
        {lockAspect ? <Lock size={13} /> : <Unlock size={13} />}
      </button>
      <label className="num-field" title="Højde (mm)">
        H
        <input
          type="number"
          step={0.5}
          min={0.5}
          disabled={!hasSel}
          value={hasSel ? Number(bounds.height.toFixed(2)) : ''}
          onChange={(e) => onUpdateBounds({ h: Math.max(0.5, parseFloat(e.target.value) || 1) })}
        />
      </label>
      <label className="num-field" title="Rotation (grader)">
        °
        <input
          type="number"
          step={1}
          disabled={!hasSel}
          value={hasSel ? Number(rotation.toFixed(1)) : ''}
          onChange={(e) => onUpdateRotation(parseFloat(e.target.value) || 0)}
        />
      </label>

      <div className="tb-sep" />

      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onMirror('h')} title="Spejl vandret">
        <FlipHorizontal2 size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onMirror('v')} title="Spejl lodret">
        <FlipVertical2 size={14} />
      </button>

      <div className="tb-sep" />

      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('left')} title="Justér venstre">
        <AlignStartVertical size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('cx')} title="Centrér vandret">
        <AlignCenterVertical size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('right')} title="Justér højre">
        <AlignEndVertical size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('top')} title="Justér top">
        <AlignStartHorizontal size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('cy')} title="Centrér lodret">
        <AlignCenterHorizontal size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={() => onAlign('bottom')} title="Justér bund">
        <AlignEndHorizontal size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={selectionCount < 3} onClick={() => onDistribute('h')} title="Fordel jævnt vandret (3+ valgt)">
        <AlignHorizontalSpaceAround size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={selectionCount < 3} onClick={() => onDistribute('v')} title="Fordel jævnt lodret (3+ valgt)">
        <AlignVerticalSpaceAround size={14} />
      </button>

      <div className="tb-sep" />

      <button className="btn" disabled={!hasSel} onClick={onOffset} title="Opret offset-kontur (mm)">
        <SquareDashed size={13} /> Offset
      </button>
      <button className="btn" disabled={selectionCount < 2} onClick={onWeld} title="Svejs / kombinér valgte former">
        <Merge size={13} /> Svejs
      </button>
      <button className="btn btn-icon btn-ghost" disabled={selectionCount < 2} onClick={onGroup} title="Gruppér valgte (Ctrl+G)">
        <Group size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={onUngroup} title="Opløs gruppe (Ctrl+Shift+G)">
        <Ungroup size={14} />
      </button>
      <button className="btn btn-ghost" disabled={!hasSel} onClick={onConvertToPath} title="Konvertér til redigerbar sti (noder)">
        <Spline size={13} /> Til sti
      </button>

      <div className="tb-sep" />

      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={onDuplicate} title="Duplikér (Ctrl+D)">
        <Copy size={14} />
      </button>
      <button className="btn btn-icon btn-ghost" disabled={!hasSel} onClick={onDelete} title="Slet (Del)">
        <Trash2 size={14} />
      </button>

      <div style={{ flex: 1 }} />

      <button
        className={`btn ${snapGrid ? 'btn-active' : 'btn-ghost'}`}
        onClick={onToggleSnapGrid}
        title="Snap til gitter (5 mm)"
      >
        <Grid size={13} /> Snap
      </button>
      <button className="btn btn-ghost" onClick={onZoomFit} title="Tilpas visning til arbejdsflade">
        <Maximize2 size={13} /> Tilpas
      </button>
    </div>
  );
};
