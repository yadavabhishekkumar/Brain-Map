import { memo, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { renderMarkdown } from '../markdown';
import { getAiModel } from '../aiModel';
import MicButton from './MicButton';
import FormatOptionsPicker from './FormatOptionsPicker';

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
  const [titleDraft, setTitleDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [size, setSize] = useState({ width: null, height: null });
  const boxRef = useRef(null);
  const textareaRef = useRef(null);
  const [colorMode, setColorMode] = useState(() => readColorMode(node.id));
  const [colorPlan, setColorPlan] = useState(() => readColorPlan(node.id));
  const [colorOpen, setColorOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [formatOptionsOpen, setFormatOptionsOpen] = useState(false);
  const [zoom, setZoom] = useState(1);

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
    setTitleDraft((node.data && node.data.label) || '');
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
      await api.updateNode(node.id, { label: titleDraft, content: draft });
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

  const openFormatOptions = () => {
    if (!content.trim()) {
      alert('This topic has no notes to format.');
      return;
    }
    setFormatOptionsOpen(true);
  };

  const applyAiFormat = async (actions) => {
    if (!content.trim()) return;
    if (formatting) return;
    setFormatting(true);
    try {
      const r = await api.formatNote(content, getAiModel(), actions);
      await api.updateNode(node.id, { content: r.formatted });
      if (actions && actions.includes('color')) {
        saveColorMode(node.id, 'ai');
        saveColorPlan(node.id, r.plan);
        setColorMode('ai');
        setColorPlan(r.plan);
      }
      if (onChanged) await onChanged();
    } catch (e) {
      alert(e.message);
    } finally {
      setFormatting(false);
    }
  };

  const toggleFullscreen = () => {
    if (fullscreen) setZoom(1);
    setFullscreen((v) => !v);
  };

  const zoomIn = () => setZoom((z) => Math.min(3, Math.round(z * 1.2 * 100) / 100));
  const zoomOut = () => setZoom((z) => Math.max(0.5, Math.round((z / 1.2) * 100) / 100));
  const resetZoom = () => setZoom(1);

  // Ctrl/Cmd + scroll zooms the note, just like the canvas.
  useEffect(() => {
    if (!fullscreen) return;
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.min(3, Math.max(0.5, z * (e.deltaY < 0 ? 1.1 : 0.9))));
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [fullscreen]);

  return (
    <div
      className={`node-preview-wrap${fullscreen ? ' fullscreen' : ''}`}
      style={{ left, top, width: size.width || undefined }}
      onMouseMove={fullscreen ? (e) => setShowActions(e.clientY < window.innerHeight * 0.1) : undefined}
      onMouseLeave={fullscreen ? () => setShowActions(false) : undefined}
    >
      <div className={`node-preview-actions${fullscreen && showActions ? ' visible' : ''}`}>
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
        {!editing && !readOnly && (
          <button
            className="btn btn-sm node-preview-format"
            onClick={openFormatOptions}
            disabled={formatting}
            title="AI format — add headings, bold, underline and colors"
            aria-label="AI format"
          >
            {formatting ? '⏳' : '✨'}
          </button>
        )}
        {!editing && (
          <button
            className={`btn btn-sm node-preview-fullscreen${fullscreen ? ' active' : ''}`}
            onClick={toggleFullscreen}
            title={fullscreen ? 'Exit full screen' : 'Full screen'}
            aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
            aria-pressed={fullscreen}
          >
            {fullscreen ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 3v3a3 3 0 0 1-3 3H3" />
                <path d="M21 9h-3a3 3 0 0 1-3-3V3" />
                <path d="M3 15h3a3 3 0 0 1 3 3v3" />
                <path d="M15 21v-3a3 3 0 0 1 3-3h3" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
                <path d="M3 16v3a2 2 0 0 0 2 2h3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            )}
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
              <input
                className="node-preview-edit-title"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                placeholder="Topic title"
                aria-label="Topic title"
              />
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
            <div className="note-zoom-content" style={fullscreen ? { zoom } : undefined}>
              {content ? renderMarkdown(content, colorMode, colorPlan) : <div className="muted">No notes for this topic.</div>}
            </div>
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

      {formatOptionsOpen && (
        <FormatOptionsPicker
          onConfirm={(actions) => {
            setFormatOptionsOpen(false);
            applyAiFormat(actions);
          }}
          onClose={() => setFormatOptionsOpen(false)}
        />
      )}

      {fullscreen && (
        <div className="note-zoom-control">
          <button onClick={zoomOut} title="Zoom out" aria-label="Zoom out">−</button>
          <span className="note-zoom-pct">{Math.round(zoom * 100)}%</span>
          <button onClick={zoomIn} title="Zoom in" aria-label="Zoom in">＋</button>
          <button onClick={resetZoom} title="Reset zoom" aria-label="Reset zoom">⤢</button>
        </div>
      )}
    </div>
  );
}

export default memo(NodePreview);
