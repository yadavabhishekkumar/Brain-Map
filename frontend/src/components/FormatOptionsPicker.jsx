import { memo, useState } from 'react';

const FORMAT_ACTIONS = [
  { id: 'headings', icon: '#', label: 'Section headings', desc: 'Detect topics and add headings' },
  { id: 'bold', icon: 'B', label: 'Bold key terms', desc: 'Emphasize important keywords' },
  { id: 'underline', icon: 'U', label: 'Underline phrases', desc: 'Underline key phrases' },
  { id: 'math', icon: '∑', label: 'LaTeX math', desc: 'Convert formulas to $…$ / $$…$$' },
  { id: 'code', icon: '</>', label: 'Code blocks', desc: 'Wrap code in fenced blocks' },
  { id: 'color', icon: '🎨', label: 'Color scheme', desc: 'Apply colors picked in Note color' },
  { id: 'rewrite', icon: '✎', label: 'Rewrite', desc: 'Improve clarity & wording', defaultOff: true },
  { id: 'summarize', icon: '≡', label: 'Summarize', desc: 'Condense into key points', defaultOff: true },
  { id: 'details', icon: '＋', label: 'Fill details', desc: 'Expand with more detail', defaultOff: true },
];

function FormatOptionsPicker({ onConfirm, onClose }) {
  const [selected, setSelected] = useState(() => new Set(FORMAT_ACTIONS.filter((a) => !a.defaultOff).map((a) => a.id)));

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const confirm = () => {
    onConfirm(FORMAT_ACTIONS.map((a) => a.id).filter((id) => selected.has(id)));
  };

  return (
    <div className="export-overlay" onClick={onClose}>
      <div className="export-popup" onClick={(e) => e.stopPropagation()}>
        <div className="export-popup-head">
          <strong>Formatting actions</strong>
          <button className="export-popup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="format-actions-list">
          {FORMAT_ACTIONS.map((a) => (
            <label key={a.id} className={`format-action-item${selected.has(a.id) ? '' : ' unselected'}`}>
              <input type="checkbox" checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
              <span className="format-action-icon">{a.icon}</span>
              <span className="format-action-text">
                <span className="format-action-label">{a.label}</span>
                <span className="format-action-desc">{a.desc}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="export-preview-actions">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={confirm} disabled={selected.size === 0}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

export default memo(FormatOptionsPicker);
