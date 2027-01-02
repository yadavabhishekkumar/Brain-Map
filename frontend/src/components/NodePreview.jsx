import { memo, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { renderMarkdown } from '../markdown';
import { getAiModel } from '../aiModel';
import MicButton from './MicButton';

const NOTE_COLORS = [
  { value: 'default', label: 'Default', swatch: null, mix: false, ai: false },
  { value: 'red', label: 'Red', swatch: '#dc2626', mix: false, ai: false },
  { value: 'blue', label: 'Blue', swatch: '#2563eb', mix: false, ai: false },
  { value: 'green', label: 'Green', swatch: '#16a34a', mix: false, ai: false },
  { value: 'mix', label: 'Mix', swatch: null, mix: true, ai: false },
  { value: 'ai', label: 'AI Coloring', swatch: null, mix: false, ai: true },
];

function colorKey(nodeId) {
  return `note_color:${nodeId}`;
}

function readColorMode(nodeId) {
  try {
    const v = localStorage.getItem(colorKey(nodeId));
    return NOTE_COLORS.some((c) => c.value === v) ? v : 'default';
  } catch (e) {
    return 'default';
  }
}

function saveColorMode(nodeId, mode) {
  try {
    localStorage.setItem(colorKey(nodeId), mode);
  } catch (e) {
    /* ignore */
  }
}

function planKey(nodeId) {
  return `note_color_plan:${nodeId}`;
}

function readColorPlan(nodeId) {
  try {
    const raw = localStorage.getItem(planKey(nodeId));
    if (!raw) return null;
    const p = JSON.parse(raw);
    return p && p.headings && p.bullets && p.bold ? p : null;
  } catch (e) {
    return null;
  }
}

function saveColorPlan(nodeId, plan) {
  try {
    localStorage.setItem(planKey(nodeId), JSON.stringify(plan));
  } catch (e) {
    /* ignore */
  }
}

function NodePreview({ node, left, top, onClose, onChanged, onOpenSidePanel, readOnly, freezeChildren, onToggleFreezeChildren }) {
  const content = (node.data && node.data.content) || '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [size, setSize] = useState({ width: null, height: null });
  const boxRef = useRef(null);
  const textareaRef = useRef(null);
  const [colorMode, setColorMode] = useState(() => readColorMode(node.id));
  const [colorPlan, setColorPlan] = useState(() => readColorPlan(node.id));
  const [colorOpen, setColorOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);

  useEffect(() => {
    setColorMode(readColorMode(node.id));
    setColorPlan(readColorPlan(node.id));
    setColorOpen(false);
  }, [node.id]);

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

  const applyAiColor = async () => {
    if (!content.trim()) {
      alert('This topic has no notes to color.');
      setColorOpen(false);
      return;
    }
    if (aiBusy) return;
    setAiBusy(true);
    try {
      const r = await api.colorNote(content, getAiModel());
      saveColorMode(node.id, 'ai');
      saveColorPlan(node.id, r.plan);
      setColorPlan(r.plan);
      setColorMode('ai');
      setColorOpen(false);
    } catch (e) {
      alert(e.message);
    } finally {
      setAiBusy(false);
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
        {!editing && (
          <div className="node-preview-color">
            <button
              className="btn btn-sm node-preview-color-btn"
              onClick={() => setColorOpen((v) => !v)}
              title="Note color"
              aria-label="Note color"
              aria-expanded={colorOpen}
              aria-haspopup="menu"
            >
              🎨
            </button>
            {colorOpen && (
              <div className="node-preview-color-menu" role="menu">
                {NOTE_COLORS.map((o) => (
                  <button
                    key={o.value}
                    role="menuitemradio"
                    aria-checked={colorMode === o.value}
                    className={`node-preview-color-option${colorMode === o.value ? ' active' : ''}`}
                    disabled={o.ai && aiBusy}
                    onClick={() => {
                      if (o.ai) {
                        applyAiColor();
                        return;
                      }
                      setColorMode(o.value);
                      setColorPlan(null);
                      saveColorMode(node.id, o.value);
                      setColorOpen(false);
                    }}
                  >
                    <span
                      className="color-swatch"
                      style={
                        o.ai
                          ? { background: 'conic-gradient(#7c3aed, #2563eb, #0d9488, #db2777, #7c3aed)' }
                          : o.mix
                            ? { background: 'conic-gradient(#dc2626, #2563eb, #16a34a, #dc2626)' }
                            : o.swatch
                              ? { background: o.swatch }
                              : { background: 'transparent', border: '1px solid var(--muted)' }
                      }
                    />
                    {aiBusy && o.ai ? 'Analyzing…' : o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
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
            content ? renderMarkdown(content, colorMode, colorPlan) : <div className="muted">No notes for this topic.</div>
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
