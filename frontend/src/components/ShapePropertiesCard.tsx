import React, { useRef, useState } from 'react';
import { Image as ImageIcon, Sliders, Spline, Upload } from 'lucide-react';
import { CadShape, DitherMode, ImageShape, TextShape } from '../types';
import { InfoButton } from './HelpModal';

interface Props {
  shape: CadShape;
  fontFamilies: string[];
  onUpdate: (patch: Partial<CadShape>) => void;
  onVectorizeText: (txt: TextShape) => void;
  onUploadFont: (file: File) => Promise<void>;
  onOpenTrace: (img: ImageShape) => void;
  onOpenHelp: (topicId: string) => void;
}

export const ShapePropertiesCard: React.FC<Props> = ({
  shape,
  fontFamilies,
  onUpdate,
  onVectorizeText,
  onUploadFont,
  onOpenTrace,
  onOpenHelp,
}) => {
  const fontInputRef = useRef<HTMLInputElement>(null);
  const [uploadingFont, setUploadingFont] = useState(false);
  if (shape.kind === 'rect') {
    return (
      <div className="card">
        <div className="card-title">
          <span className="row"><Sliders size={12} /> Rektangel · Egenskaber</span>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Hjørneradius (mm)</label>
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={shape.cornerRadius}
              onChange={(e) => onUpdate({ cornerRadius: Math.max(0, Number(e.target.value) || 0) } as Partial<CadShape>)}
            />
          </div>
          <div className="field">
            <label>Navn</label>
            <input
              type="text"
              value={shape.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
            />
          </div>
        </div>
      </div>
    );
  }

  if (shape.kind === 'polygon') {
    return (
      <div className="card">
        <div className="card-title">
          <span className="row"><Sliders size={12} /> Polygon · Egenskaber</span>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Antal sider (3–24)</label>
            <input
              type="number"
              min={3}
              max={24}
              value={shape.sides}
              onChange={(e) =>
                onUpdate({ sides: Math.max(3, Math.min(24, Number(e.target.value) || 6)) } as Partial<CadShape>)
              }
            />
          </div>
          <div className="field">
            <label>Radius (mm)</label>
            <input
              type="number"
              min={1}
              step={0.5}
              value={Number(shape.radius.toFixed(1))}
              onChange={(e) => onUpdate({ radius: Math.max(1, Number(e.target.value) || 10) } as Partial<CadShape>)}
            />
          </div>
        </div>
      </div>
    );
  }

  if (shape.kind === 'text') {
    return (
      <div className="card">
        <div className="card-title">
          <span className="row"><Sliders size={12} /> Tekst · Egenskaber</span>
        </div>
        <div className="field">
          <label>Tekstindhold</label>
          <input
            type="text"
            value={shape.text}
            onChange={(e) => onUpdate({ text: e.target.value, name: `Tekst "${e.target.value}"` } as Partial<CadShape>)}
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Højde (mm)</label>
            <input
              type="number"
              min={3}
              max={400}
              step={1}
              value={Number(shape.fontSize.toFixed(1))}
              onChange={(e) => onUpdate({ fontSize: Math.max(3, Number(e.target.value) || 16) } as Partial<CadShape>)}
            />
          </div>
          <div className="field">
            <label>Skrifttype (TrueType)</label>
            <div className="row" style={{ gap: 4 }}>
              <select
                style={{ flex: 1 }}
                value={shape.fontFamily}
                onChange={(e) => onUpdate({ fontFamily: e.target.value } as Partial<CadShape>)}
              >
                <option value="sans-serif">Sans-Serif</option>
                <option value="serif">Serif</option>
                <option value="monospace">Monospace</option>
                {fontFamilies.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-icon"
                disabled={uploadingFont}
                title="Upload egen .ttf / .otf / .ttc skrifttype til Pi’en"
                onClick={() => fontInputRef.current?.click()}
              >
                <Upload size={13} />
              </button>
              <input
                ref={fontInputRef}
                type="file"
                accept=".ttf,.otf,.ttc"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  setUploadingFont(true);
                  try {
                    await onUploadFont(f);
                  } finally {
                    setUploadingFont(false);
                  }
                }}
              />
            </div>
          </div>
        </div>
        <button className="btn btn-primary" onClick={() => onVectorizeText(shape)}>
          <Spline size={13} /> Konvertér til ægte vektor-bogstaver (.ttf)
        </button>
      </div>
    );
  }

  if (shape.kind === 'image') {
    return (
      <div className="card">
        <div className="card-title">
          <span className="row">
            <ImageIcon size={12} /> Billede · Raster &amp; Dithering
            <InfoButton topicId="image-dithering" onOpenHelp={onOpenHelp} />
          </span>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Dither-tilstand (LightBurn)</label>
            <select
              value={shape.dither}
              onChange={(e) => onUpdate({ dither: e.target.value as DitherMode } as Partial<CadShape>)}
            >
              <option value="jarvis">Jarvis (Foto-standard)</option>
              <option value="stucki">Stucki (Skarp foto)</option>
              <option value="atkinson">Atkinson (Høj kontrast)</option>
              <option value="floyd">Floyd-Steinberg</option>
              <option value="halftone">Halftone (Bayer raster)</option>
              <option value="threshold">Threshold (Sort/Hvid)</option>
              <option value="grayscale">Grayscale (M4 variabel)</option>
            </select>
          </div>
          <div className="field">
            <label>Opløsning (DPI)</label>
            <input
              type="number"
              min={72}
              max={318}
              step={10}
              value={shape.dpi}
              onChange={(e) =>
                onUpdate({ dpi: Math.max(72, Math.min(318, Number(e.target.value) || 200)) } as Partial<CadShape>)
              }
            />
          </div>
          <div className="field">
            <label>Kontrast ({shape.contrast})</label>
            <input
              type="range"
              min={-80}
              max={80}
              value={shape.contrast}
              onChange={(e) => onUpdate({ contrast: Number(e.target.value) } as Partial<CadShape>)}
            />
          </div>
          <div className="field">
            <label>Lysstyrke ({shape.brightness})</label>
            <input
              type="range"
              min={-80}
              max={80}
              value={shape.brightness}
              onChange={(e) => onUpdate({ brightness: Number(e.target.value) } as Partial<CadShape>)}
            />
          </div>
          <div className="field">
            <label>Gamma ({shape.gamma.toFixed(1)})</label>
            <input
              type="range"
              min={0.3}
              max={2.5}
              step={0.1}
              value={shape.gamma}
              onChange={(e) => onUpdate({ gamma: Number(e.target.value) } as Partial<CadShape>)}
            />
          </div>
          {shape.dither === 'threshold' && (
            <div className="field">
              <label>Tærskel ({shape.threshold})</label>
              <input
                type="range"
                min={10}
                max={245}
                value={shape.threshold}
                onChange={(e) => onUpdate({ threshold: Number(e.target.value) } as Partial<CadShape>)}
              />
            </div>
          )}
        </div>

        <div className="row-between">
          <label className="row" style={{ cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={shape.invert}
              onChange={(e) => onUpdate({ invert: e.target.checked } as Partial<CadShape>)}
            />
            Negativ (til skifer/glas)
          </label>
          <button className="btn btn-primary" onClick={() => onOpenTrace(shape)}>
            <Spline size={13} /> Spor → Vektor
          </button>
        </div>
      </div>
    );
  }

  return null;
};
