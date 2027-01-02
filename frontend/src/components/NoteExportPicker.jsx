import { memo } from 'react';

const ACTIONS = [
  { key: 'notes', label: 'Save to this topic', variant: 'notes' },
  { key: 'child', label: 'New child topic', variant: 'child' },
  { key: 'map', label: 'Create a map', variant: 'map' },
  { key: 'canvas', label: 'New canvas & link', variant: 'canvas' },
];

function Node({ x, y, kind = 'normal' }) {
  return (
    <rect
      className={`export-node export-node-${kind}`}
      x={x - 26}
      y={y - 11}
      width={52}
      height={22}
      rx={7}
    />
  );
}

function Link({ x1, y1, x2, y2 }) {
  return <line className="export-link" x1={x1} y1={y1} x2={x2} y2={y2} />;
}

// A small dummy tree. The gold-highlighted node(s) show where the answer lands.
function Diagram({ variant }) {
  if (variant === 'notes') {
    return (
      <svg viewBox="0 0 200 118" className="export-diagram" aria-hidden="true">
        <Link x1={100} y1={29} x2={100} y2={43} />
        <Link x1={100} y1={65} x2={70} y2={81} />
        <Link x1={100} y1={65} x2={130} y2={81} />
        <Node x={100} y={18} />
        <Node x={100} y={54} kind="hl" />
        <Node x={70} y={92} />
        <Node x={130} y={92} />
      </svg>
    );
  }
  if (variant === 'child') {
    return (
      <svg viewBox="0 0 200 118" className="export-diagram" aria-hidden="true">
        <Link x1={100} y1={29} x2={100} y2={43} />
        <Link x1={100} y1={65} x2={100} y2={81} />
        <Node x={100} y={18} />
        <Node x={100} y={54} />
        <Node x={100} y={92} kind="new" />
      </svg>
    );
  }
  if (variant === 'map') {
    return (
      <svg viewBox="0 0 200 118" className="export-diagram" aria-hidden="true">
        <Link x1={100} y1={29} x2={100} y2={43} />
        <Link x1={100} y1={65} x2={48} y2={81} />
        <Link x1={100} y1={65} x2={100} y2={81} />
        <Link x1={100} y1={65} x2={152} y2={81} />
        <Node x={100} y={18} />
        <Node x={100} y={54} />
        <Node x={48} y={92} kind="new" />
        <Node x={100} y={92} kind="new" />
        <Node x={152} y={92} kind="new" />
      </svg>
    );
  }
  // canvas
  return (
    <svg viewBox="0 0 200 118" className="export-diagram" aria-hidden="true">
      <Link x1={100} y1={29} x2={100} y2={43} />
      <Link x1={100} y1={65} x2={74} y2={81} />
      <Link x1={100} y1={92} x2={120} y2={92} />
      <Node x={100} y={18} />
      <Node x={100} y={54} />
      <Node x={74} y={92} kind="hl" />
      <Node x={146} y={92} kind="new" />
    </svg>
  );
}

function NoteExportPicker({ onSelect, onClose }) {
  return (
    <div className="export-overlay" onClick={onClose}>
      <div className="export-popup" onClick={(e) => e.stopPropagation()}>
        <div className="export-popup-head">
          <strong>Export to your notes</strong>
          <button className="export-popup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="export-grid">
          {ACTIONS.map((a) => (
            <button key={a.key} className="export-option" onClick={() => onSelect(a.key)}>
              <Diagram variant={a.variant} />
              <span className="export-option-label">{a.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default memo(NoteExportPicker);
