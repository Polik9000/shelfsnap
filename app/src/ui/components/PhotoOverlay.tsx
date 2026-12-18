import type { Pt } from '../../pipeline/geometry';
import { useObjectUrl } from '../hooks';

export interface OverlayShape {
  id: string;
  polygon: Pt[]; // normalised
  tone: 'high' | 'mid' | 'low' | 'accepted' | 'rejected' | 'highlight' | 'none';
  label?: string;
}

/** Photo with spine polygons drawn on top (SVG in normalised coordinates). */
export function PhotoOverlay({ blob, width, height, shapes, selected, onSelect, fill }: {
  blob: Blob;
  width: number;
  height: number;
  shapes: OverlayShape[];
  selected?: string;
  onSelect?: (id: string) => void;
  /** fill the parent instead of keeping the photo's aspect ratio (used by ZoomedOverlay) */
  fill?: boolean;
}) {
  const url = useObjectUrl(blob);
  return (
    <div class="photo-overlay" style={fill ? { position: 'absolute', inset: 0, borderRadius: 0 } : { aspectRatio: `${width} / ${height}` }}>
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

/** Show only the neighbourhood of one polygon, enlarged (helps with thin spines on a phone). */
export function ZoomedOverlay({ blob, width, height, polygon, margin = 0.6 }: { blob: Blob; width: number; height: number; polygon: [number, number][]; margin?: number }) {
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  // enlarge the box, keep at least 25 % of the photo width visible for context
  const w = Math.max(x1 - x0, 0.25) * (1 + margin);
  const h = Math.max(y1 - y0, 0.15) * (1 + margin * 0.3);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  x0 = Math.min(Math.max(cx - w / 2, 0), Math.max(0, 1 - w));
  y0 = Math.min(Math.max(cy - h / 2, 0), Math.max(0, 1 - h));
  const fw = Math.min(1, w), fh = Math.min(1, h);
  return (
    <div class="zoomed" style={{ aspectRatio: `${fw * width} / ${fh * height}` }}>
      <div style={{ position: 'absolute', left: `${(-x0 / fw) * 100}%`, top: `${(-y0 / fh) * 100}%`, width: `${100 / fw}%`, height: `${100 / fh}%` }}>
        <PhotoOverlay blob={blob} width={width} height={height} fill shapes={[{ id: 'z', polygon, tone: 'highlight' }]} />
      </div>
    </div>
  );
}
