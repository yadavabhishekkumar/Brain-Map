import { useRef } from 'react';

const LEVELS = [
  { key: 'heading', label: 'Heading', size: 34 },
  { key: 'subheading', label: 'Sub-heading', size: 26 },
  { key: 'text', label: 'Text', size: 18 },
];

export const DEFAULT_LEVEL_HUES = { heading: 221, subheading: 142, text: 35 };

export function hueToHex(hue) {
  const h = ((hue % 360) + 360) % 360;
  const s = 0.7;
  const l = 0.5;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const hex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function hexToHue(hex) {
  const s = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return DEFAULT_LEVEL_HUES.heading;
  const r = parseInt(s.slice(0, 2), 16) / 255;
  const g = parseInt(s.slice(2, 4), 16) / 255;
  const b = parseInt(s.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let hue;
  if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue *= 60;
  return Math.round(((hue % 360) + 360) % 360);
}

function ColorStrip({ hue, onChange, label }) {
  const stripRef = useRef(null);
  const dragging = useRef(false);

  const hueFromEvent = (e) => {
    const rect = stripRef.current.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onChange(Math.round(t * 360));
  };

  return (
    <div
      className="color-strip"
      ref={stripRef}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hue)}
      onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); hueFromEvent(e); }}
      onPointerMove={(e) => { if (dragging.current) hueFromEvent(e); }}
      onPointerUp={() => { dragging.current = false; }}
      onPointerCancel={() => { dragging.current = false; }}
    >
      <div className="color-strip-thumb" style={{ top: `${(hue / 360) * 100}%`, background: hueToHex(hue) }} />
    </div>
  );
}

export default function LevelColorPicker({ value, onChange }) {
  return (
    <div className="level-color-picker">
      {LEVELS.map((lvl) => (
        <div key={lvl.key} className="level-color-column">
          <span className="level-color-circle" style={{ width: lvl.size, height: lvl.size, background: hueToHex(value[lvl.key]) }} />
          <ColorStrip hue={value[lvl.key]} onChange={(h) => onChange({ ...value, [lvl.key]: h })} label={lvl.label} />
          <span className="level-color-label">{lvl.label}</span>
        </div>
      ))}
    </div>
  );
}
