import type { Pt } from '../../pipeline/geometry';
import { useObjectUrl } from '../hooks';

export interface OverlayShape {
  id: string;
  polygon: Pt[]; // normalised
  tone: 'high' | 'mid' | 'low' | 'accepted' | 'rejected' | 'highlight' | 'none';
  label?: string;
}

/** Photo with spine polygons drawn on top (SVG in normalised coordinates). */
export function PhotoOverlay({ blob, width, height, shapes, selected, onSelect }: {
  blob: Blob;
  width: number;
  height: number;
  shapes: OverlayShape[];
  selected?: string;
  onSelect?: (id: string) => void;
}) {
  const url = useObjectUrl(blob);
  return (
    <div class="photo-overlay" style={{ aspectRatio: `${width} / ${height}` }}>
      {url && <img src={url} alt="Fotografie police" />}
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {shapes.map((s) => (
          <g key={s.id} class={`shape tone-${s.tone} ${selected === s.id ? 'sel' : ''}`} onClick={() => onSelect?.(s.id)}>
            <polygon points={s.polygon.map(([x, y]) => `${x * width},${y * height}`).join(' ')} />
            {s.label && (
              <text x={s.polygon[0][0] * width + 4} y={s.polygon[0][1] * height + 18}>
                {s.label}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}
