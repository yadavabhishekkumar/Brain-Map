import { memo, useState } from 'react';
import { renderMarkdown } from '../markdown';

function ExportPreviewPicker({ messages, onConfirm, onClose }) {
  const [selected, setSelected] = useState(() => new Set(messages.map((m) => m.id)));

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const confirm = () => {
    const chosen = messages.filter((m) => selected.has(m.id));
    if (chosen.length) onConfirm(chosen);
  };

  return (
    <div className="export-overlay" onClick={onClose}>
      <div className="export-popup export-preview" onClick={(e) => e.stopPropagation()}>
        <div className="export-popup-head">
          <strong>Responses to export</strong>
          <button className="export-popup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="export-preview-list">
          {messages.map((m, i) => (
            <label key={m.id} className={`export-preview-item${selected.has(m.id) ? '' : ' unselected'}`}>
              <input type="checkbox" checked={selected.has(m.id)} onChange={() => toggle(m.id)} />
              <div className="export-preview-body">
                <div className="export-preview-q">Q{i + 1}: {m.question}</div>
                <div className="export-preview-a">{renderMarkdown(m.answer)}</div>
              </div>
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

export default memo(ExportPreviewPicker);
