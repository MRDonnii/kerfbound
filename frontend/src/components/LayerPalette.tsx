import React from 'react';
import { LayerConfig } from '../types';

interface Props {
  layers: Record<number, LayerConfig>;
  activeLayerId: number;
  usedLayerIds: Set<number>;
  onSelectLayer: (layerId: number) => void;
}

export const LayerPalette: React.FC<Props> = ({
  layers,
  activeLayerId,
  usedLayerIds,
  onSelectLayer,
}) => {
  const ordered = Object.values(layers).sort((a, b) => a.id - b.id);

  return (
    <div className="layer-palette" aria-label="Farvelag C00 til C29">
      {ordered.map((layer) => {
        const isUsed = usedLayerIds.has(layer.id);
        const isActive = activeLayerId === layer.id;
        return (
          <button
            key={layer.id}
            type="button"
            className={`swatch-btn ${isActive ? 'active' : ''}`}
            style={{
              backgroundColor: layer.color,
              borderStyle: layer.isTool ? 'dashed' : 'solid',
              marginLeft: layer.id === 30 ? 8 : 0,
            }}
            onClick={() => onSelectLayer(layer.id)}
            title={
              layer.isTool
                ? `${layer.code} · ${layer.name} (skæres aldrig)`
                : `${layer.code} · ${layer.name} (${layer.mode}, ${layer.speed} mm/min, ${layer.power}%)`
            }
          >
            {layer.isTool ? layer.code : String(layer.id).padStart(2, '0')}
            {isUsed && <span className="swatch-used" />}
          </button>
        );
      })}
    </div>
  );
};
