import { memo, useRef, useState } from 'react';
import { api } from '../api';
import { renderMarkdown } from '../markdown';
import MicButton from './MicButton';

function NodePreview({ node, left, top, onClose, onChanged, onOpenSidePanel, readOnly, freezeChildren, onToggleFreezeChildren }) {
  const content = (node.data && node.data.content) || '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [size, setSize] = useState({ width: null, height: null });
  const boxRef = useRef(null);
  const textareaRef = useRef(null);

  const beginResize = (e, axis = 'both') => {
    e.preventDefault();
    e.stopPropagation();
    const box = boxRef.current;
    const startW = size.width || (box ? box.offsetWidth : 400);
    const startH = size.height || (box ? box.offsetHeight : 200);
    const startX = e.clientX;
    const startY = e.clientY;

    const onMove = (ev) => {
      const h = Math.max(160, startH + (ev.clientY - startY));
      if (axis === 'y') {
        setSize((prev) => ({ ...prev, height: h }));
        return;
      }
      const w = Math.max(260, Math.min(window.innerWidth - 24, startW + (ev.clientX - startX)));
      setSize({ width: w, height: h });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('preview-resizing');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    document.body.classList.add('preview-resizing');
  };

  const startResize = (e) => beginResize(e, 'both');
  const startResizeY = (e) => beginResize(e, 'y');

  const startEdit = () => {
    setDraft(content);
    setEditing(true);
  };

  const cancelEdit = () => setEditing(false);

  // Wrap the currently-selected text (or insert a placeholder) with a markdown
  // marker so the popup editor can apply bold/italic/underline/highlight/strike.
  const applyFormat = (prefix, suffix = prefix) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart ?? draft.length;
    const end = ta.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end);
    const inner = selected || 'text';
    const next = draft.slice(0, start) + prefix + inner + suffix + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      ta.focus();
      const selStart = start + prefix.length;
      ta.setSelectionRange(selStart, selStart + inner.length);
    });
  };

  const saveEdit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.updateNode(node.id, { content: draft });
      setEditing(false);
      if (onChanged) onChanged();
    } catch (e) {
      alert(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="node-preview-wrap" style={{ left, top, width: size.width || undefined }}>
      <div className="node-preview-actions">
        {!editing && !readOnly && (
          <button className="btn btn-sm node-preview-edit" onClick={startEdit} title="Edit" aria-label="Edit">
            ✏️
          </button>
        )}
        {!editing && !readOnly && onToggleFreezeChildren && (
          <button
            className={`btn btn-sm node-preview-freeze${freezeChildren ? ' node-preview-freeze-on' : ''}`}
            onClick={onToggleFreezeChildren}
            title={freezeChildren ? 'Unfreeze child nodes — drag moves only this node' : 'Freeze child nodes — drag moves children together'}
            aria-label={freezeChildren ? 'Unfreeze child nodes' : 'Freeze child nodes'}
            aria-pressed={freezeChildren}
          >
            🧊
          </button>
        )}
        {onOpenSidePanel && (
          <button className="btn btn-sm node-preview-open" onClick={onOpenSidePanel} title="Open side panel" aria-label="Open side panel">
            📑
          </button>
        )}
        <button className="btn btn-ghost node-preview-close" onClick={onClose} title="Close (Esc)">
          ✕
        </button>
      </div>
      <div className="node-preview" ref={boxRef} style={{ height: size.height || undefined }}>
        <div className="node-preview-body" style={size.height ? { maxHeight: 'none', flex: 1, minHeight: 0 } : undefined}>
          {editing ? (
            <div className="node-preview-editor">
              <div className="node-preview-toolbar" role="toolbar" aria-label="Text formatting">
                <button type="button" className="fmt-btn fmt-bold" title="Bold" aria-label="Bold" onMouseDown={(e) => { e.preventDefault(); applyFormat('**'); }}>B</button>
                <button type="button" className="fmt-btn fmt-italic" title="Italic" aria-label="Italic" onMouseDown={(e) => { e.preventDefault(); applyFormat('*'); }}>I</button>
                <button type="button" className="fmt-btn fmt-underline" title="Underline" aria-label="Underline" onMouseDown={(e) => { e.preventDefault(); applyFormat('__'); }}>U</button>
                <button type="button" className="fmt-btn" title="Highlight" aria-label="Highlight" onMouseDown={(e) => { e.preventDefault(); applyFormat('=='); }}><span className="fmt-mark">A</span></button>
                <button type="button" className="fmt-btn fmt-strike" title="Strikethrough" aria-label="Strikethrough" onMouseDown={(e) => { e.preventDefault(); applyFormat('~~'); }}>S</button>
              </div>
              <div className="voice-field">
                <textarea
                  ref={textareaRef}
                  rows={6}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Write the description…"
                />
                <MicButton onText={(t) => setDraft((v) => (v ? v + ' ' + t : t))} />
              </div>
              <div className="node-preview-editor-actions">
                <button className="btn btn-primary btn-sm" onClick={saveEdit} disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={cancelEdit}>Cancel</button>
              </div>
            </div>
          ) : (
            content ? renderMarkdown(content) : <div className="muted">No notes for this topic.</div>
          )}
        </div>
        <button
          className="node-preview-resize"
          onPointerDown={startResize}
          title="Drag to resize"
          aria-label="Drag to resize"
        />
        <button
          className="node-preview-resize-bottom"
          onPointerDown={startResizeY}
          title="Drag to resize vertically"
          aria-label="Drag to resize vertically"
        />
      </div>
    </div>
  );
}

export default memo(NodePreview);
