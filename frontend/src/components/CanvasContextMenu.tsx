import React, { useEffect, useRef } from 'react';
import {
  AlignCenterHorizontal,
  Circle,
  Copy,
  Flame,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  Maximize2,
  Merge,
  RotateCw,
  Scissors,
  Sparkles,
  Spline,
  Square,
  SquareDashed,
  Trash2,
  Type,
  Ungroup,
} from 'lucide-react';
import { CadShape, ImageShape, LayerConfig, MachineMode, Point, TextShape } from '../types';
import { BooleanOp } from '../boolean';

export interface ContextMenuState {
  screenX: number;
  screenY: number;
  mm: Point;
}

interface Props {
  menu: ContextMenuState;
  mode: MachineMode;
  selectedShapes: CadShape[];
  layers: Record<number, LayerConfig>;
  onClose: () => void;
  onQuickMode: (preset: 'cut' | 'engrave' | 'fine' | 'outline') => void;
  onCreateCutOutline: (offsetMm: number) => void;
  onMultiOutline: () => void;
  onBlockShadow: () => void;
  onCustomOffset: () => void;
  onConvertToPath: () => void;
  onTraceImage: (img: ImageShape) => void;
  onToggleImageInvert: (img: ImageShape) => void;
  onDuplicate: () => void;
  onDuplicateMirror?: () => void;
  onAddHangingHole?: () => void;
  onAddCutBox?: () => void;
  onRemoveDuplicates?: () => void;
  onMirror: (axis: 'h' | 'v') => void;
  onRotate90: () => void;
  onCenterOnBed: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onBoolean: (op: BooleanOp) => void;
  onMaskImage: () => void;
  onVectorizeText: (txt: TextShape) => void;
  onAssignLayer: (layerId: number) => void;
  onDelete: () => void;
  onQuickAddAt: (kind: 'text' | 'rect' | 'ellipse', mm: Point) => void;
  onSelectAll: () => void;
  onZoomFit: () => void;
}

export const CanvasContextMenu: React.FC<Props> = ({
  menu,
  mode,
  selectedShapes,
  layers,
  onClose,
  onQuickMode,
  onCreateCutOutline,
  onMultiOutline,
  onBlockShadow,
  onCustomOffset,
  onConvertToPath,
  onTraceImage,
  onToggleImageInvert,
  onDuplicate,
  onDuplicateMirror,
  onAddHangingHole,
  onAddCutBox,
  onRemoveDuplicates,
  onMirror,
  onRotate90,
  onCenterOnBed,
  onGroup,
  onUngroup,
  onBoolean,
  onMaskImage,
  onVectorizeText,
  onAssignLayer,
  onDelete,
  onQuickAddAt,
  onSelectAll,
  onZoomFit,
}) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const hasSel = selectedShapes.length > 0;
  const singleImg =
    selectedShapes.length === 1 && selectedShapes[0].kind === 'image'
      ? (selectedShapes[0] as ImageShape)
      : null;
  const singleText =
    selectedShapes.length === 1 && selectedShapes[0].kind === 'text'
      ? (selectedShapes[0] as TextShape)
      : null;
  const hasGroup = selectedShapes.some((s) => Boolean(s.groupId));
  const canMaskImage =
    selectedShapes.length === 2 &&
    selectedShapes.some((s) => s.kind === 'image') &&
    selectedShapes.some((s) => s.kind !== 'image');

  // Keep menu inside viewport
  const left = Math.min(menu.screenX, window.innerWidth - 265);
  const top = Math.min(menu.screenY, window.innerHeight - (hasSel ? 460 : 210));

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div ref={ref} className="ctx-menu" style={{ left: Math.max(8, left), top: Math.max(8, top) }}>
      {hasSel ? (
        <>
          {mode === 'laser' && (
            <>
              <div className="ctx-section">Laser-operation ({selectedShapes.length} valgt)</div>
              <button className="ctx-item" onClick={() => run(() => onQuickMode('cut'))}>
                <span className="row"><Scissors size={13} color="#f8fafc" /> Skær helt igennem (Line)</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onQuickMode('engrave'))}>
                <span className="row"><Flame size={13} color="#3b82f6" /> Gravér fyld (Fill)</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onQuickMode('fine'))}>
                <span className="row"><Sparkles size={13} color="#22c55e" /> Fin gravering</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onQuickMode('outline'))}>
                <span className="row"><SquareDashed size={13} color="#ef4444" /> Kun omrids / markering</span>
              </button>
              <div className="ctx-sep" />
            </>
          )}

          <div className="ctx-section">Omrids &amp; Kontur</div>
          <button className="ctx-item" onClick={() => run(() => onCreateCutOutline(3))}>
            <span className="row"><SquareDashed size={13} color="var(--accent)" /> Lav udskærings-omrids (+3 mm)</span>
          </button>
          <button className="ctx-item" onClick={() => run(onMultiOutline)}>
            <span className="row"><SquareDashed size={13} /> Multi-Outline (+2 mm &amp; +5 mm)</span>
          </button>
          <button className="ctx-item" onClick={() => run(onBlockShadow)}>
            <span className="row"><Copy size={13} /> Block Shadow (skygge-lag)</span>
          </button>
          <button className="ctx-item" onClick={() => run(onCustomOffset)}>
            <span className="row"><SquareDashed size={13} /> Brugerdefineret offset (mm)…</span>
          </button>
          {singleText && (
            <button className="ctx-item" onClick={() => run(() => onVectorizeText(singleText))}>
              <span className="row"><Type size={13} color="var(--accent)" /> Konvertér til vektor-bogstaver (.ttf)</span>
            </button>
          )}
          {!singleImg && !singleText && (
            <button className="ctx-item" onClick={() => run(onConvertToPath)}>
              <span className="row"><Spline size={13} /> Konvertér til redigerbar sti</span>
            </button>
          )}

          {singleImg && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-section">Billede</div>
              <button className="ctx-item" onClick={() => run(() => onTraceImage(singleImg))}>
                <span className="row"><Spline size={13} color="var(--accent)" /> Spor billede → Vektor</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onToggleImageInvert(singleImg))}>
                <span className="row"><Sparkles size={13} /> {singleImg.invert ? 'Slå negativ fra' : 'Negativ (skifer/glas)'}</span>
              </button>
            </>
          )}

          <div className="ctx-sep" />
          <div className="ctx-section">Justér &amp; Redigér</div>
          <button className="ctx-item" onClick={() => run(onDuplicate)}>
            <span className="row"><Copy size={13} /> Duplikér</span>
            <span className="ctx-shortcut">Ctrl+D</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onMirror('h'))}>
            <span className="row"><FlipHorizontal2 size={13} /> Spejl vandret</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onMirror('v'))}>
            <span className="row"><FlipVertical2 size={13} /> Spejl lodret</span>
          </button>
          <button className="ctx-item" onClick={() => run(onRotate90)}>
            <span className="row"><RotateCw size={13} /> Rotér 90°</span>
          </button>
          <button className="ctx-item" onClick={() => run(onCenterOnBed)}>
            <span className="row"><AlignCenterHorizontal size={13} /> Centrér på arbejdsflade</span>
          </button>

          {canMaskImage && (
            <button className="ctx-item" onClick={() => run(onMaskImage)}>
              <span className="row"><Sparkles size={13} color="var(--accent)" /> Klip billede efter form (Image Mask)</span>
            </button>
          )}
          {selectedShapes.length >= 1 && (
            <>
              {onAddCutBox && (
                <button className="ctx-item" onClick={() => run(onAddCutBox)}>
                  <span className="row"><Square size={13} /> Skæreboks omkring (+5 mm)</span>
                </button>
              )}
              {onAddHangingHole && (
                <button className="ctx-item" onClick={() => run(onAddHangingHole)}>
                  <span className="row"><Circle size={13} /> Tilføj ophængningshul (Ø4 mm)</span>
                </button>
              )}
              {onDuplicateMirror && (
                <button className="ctx-item" onClick={() => run(onDuplicateMirror)}>
                  <span className="row"><FlipHorizontal2 size={13} /> Duplikér &amp; spejl makker</span>
                </button>
              )}
              {onRemoveDuplicates && (
                <button className="ctx-item" onClick={() => run(onRemoveDuplicates)}>
                  <span className="row"><Sparkles size={13} /> Fjern duplikat-linjer (DXF/SVG)</span>
                </button>
              )}
            </>
          )}
          {selectedShapes.length >= 2 && (
            <>
              <button className="ctx-item" onClick={() => run(onGroup)}>
                <span className="row"><Group size={13} /> Gruppér valgte</span>
                <span className="ctx-shortcut">Ctrl+G</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onBoolean('union'))}>
                <span className="row"><Merge size={13} /> Svejs sammen (Union)</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onBoolean('subtract'))}>
                <span className="row"><Merge size={13} /> Klip ud (Subtract / Knockout)</span>
              </button>
              <button className="ctx-item" onClick={() => run(() => onBoolean('intersect'))}>
                <span className="row"><Merge size={13} /> Fællesmængde (Intersect)</span>
              </button>
            </>
          )}
          {hasGroup && (
            <button className="ctx-item" onClick={() => run(onUngroup)}>
              <span className="row"><Ungroup size={13} /> Opløs gruppe</span>
              <span className="ctx-shortcut">Ctrl+Shift+G</span>
            </button>
          )}

          {mode === 'laser' && (
            <>
              <div className="ctx-sep" />
              <div className="ctx-section">Tildel farvelag</div>
              <div className="row" style={{ padding: '4px 6px', gap: 4, flexWrap: 'wrap' }}>
                {[0, 1, 2, 3, 4, 5, 6, 7].map((lid) => (
                  <button
                    key={lid}
                    type="button"
                    title={`${layers[lid].code} · ${layers[lid].name}`}
                    onClick={() => run(() => onAssignLayer(lid))}
                    style={{
                      width: 24,
                      height: 20,
                      borderRadius: 4,
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: layers[lid].color,
                      color: '#0b0e14',
                      fontSize: 9,
                      fontWeight: 700,
                      fontFamily: 'var(--font-mono)',
                      cursor: 'pointer',
                    }}
                  >
                    {String(lid).padStart(2, '0')}
                  </button>
                ))}
              </div>
            </>
          )}

          <div className="ctx-sep" />
          <button className="ctx-item ctx-item-danger" onClick={() => run(onDelete)}>
            <span className="row"><Trash2 size={13} /> Slet</span>
            <span className="ctx-shortcut">Del</span>
          </button>
        </>
      ) : (
        <>
          <div className="ctx-section">Indsæt her ({menu.mm.x.toFixed(0)}, {menu.mm.y.toFixed(0)} mm)</div>
          <button className="ctx-item" onClick={() => run(() => onQuickAddAt('text', menu.mm))}>
            <span className="row"><Type size={13} /> Indsæt tekst</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onQuickAddAt('rect', menu.mm))}>
            <span className="row"><Square size={13} /> Indsæt rektangel (60×40 mm)</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onQuickAddAt('ellipse', menu.mm))}>
            <span className="row"><Circle size={13} /> Indsæt cirkel (Ø50 mm)</span>
          </button>
          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => run(onSelectAll)}>
            <span className="row"><Group size={13} /> Markér alle objekter</span>
            <span className="ctx-shortcut">Ctrl+A</span>
          </button>
          <button className="ctx-item" onClick={() => run(onZoomFit)}>
            <span className="row"><Maximize2 size={13} /> Tilpas visning</span>
          </button>
        </>
      )}
    </div>
  );
};
