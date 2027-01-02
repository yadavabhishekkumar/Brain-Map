import { memo, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { renderMarkdown } from '../markdown';
import { getAiModel } from '../aiModel';
import MicButton from './MicButton';
import FormatOptionsPicker from './FormatOptionsPicker';
import NoteExportPicker from './NoteExportPicker';
import ExportPreviewPicker from './ExportPreviewPicker';
import { encryptText, isEncryptedContext } from '../e2ee';
import LevelColorPicker, { hueToHex, hexToHue, DEFAULT_LEVEL_HUES } from './LevelColorPicker';
import {
  EditIcon, FreezeIcon, PanelIcon, PaletteIcon, SparklesIcon,
  MaximizeIcon, MinimizeIcon, CloseIcon, BotIcon, ZoomInIcon, ZoomOutIcon,
} from './icons';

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
    const isOld = p && p.headings && p.bullets && p.bold;
    const isNew = p && p.heading && p.subheading && p.text;
    return isOld || isNew ? p : null;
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

function huesFromPlan(p) {
  if (p && p.heading && p.subheading && p.text) {
    return { heading: hexToHue(p.heading), subheading: hexToHue(p.subheading), text: hexToHue(p.text) };
  }
  return { ...DEFAULT_LEVEL_HUES };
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
  const [customHues, setCustomHues] = useState(() => huesFromPlan(readColorPlan(node.id)));
  const [aiBusy, setAiBusy] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [formatOptionsOpen, setFormatOptionsOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [aiHover, setAiHover] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatAsking, setChatAsking] = useState(false);
  const [chatExportPreviewOpen, setChatExportPreviewOpen] = useState(false);
  const [chatExportOpen, setChatExportOpen] = useState(false);
  const [chatExportText, setChatExportText] = useState('');
  const [chatApplying, setChatApplying] = useState(false);
  const [chatDone, setChatDone] = useState(false);
  const [chatPendingNotes, setChatPendingNotes] = useState(false);
  const chatMsgIdRef = useRef(0);

  useEffect(() => {
    setColorMode(readColorMode(node.id));
    setColorPlan(readColorPlan(node.id));
    setCustomHues(huesFromPlan(readColorPlan(node.id)));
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
      await api.updateNode(node.id, {
        label: await encryptText(titleDraft),
        content: await encryptText(draft),
      });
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

  const applyCustomColors = (hues) => {
    setCustomHues(hues);
    const plan = {
      heading: hueToHex(hues.heading),
      subheading: hueToHex(hues.subheading),
      text: hueToHex(hues.text),
    };
    setColorMode('ai');
    setColorPlan(plan);
    saveColorMode(node.id, 'ai');
    saveColorPlan(node.id, plan);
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
      const aiActions = (actions || []).filter((a) => a !== 'color');
      if (aiActions.length === 0) return;
      const r = await api.formatNote(content, getAiModel(), aiActions);
      await api.updateNode(node.id, { content: await encryptText(r.formatted) });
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

  const askChat = async () => {
    if (!chatDraft.trim() || chatAsking) return;
    const q = chatDraft.trim();
    setChatAsking(true);
    setChatDone(false);
    try {
      const history = chatMessages.map((m) => ({ question: m.question, answer: m.answer }));
      const r = await api.askAI(node.id, q, getAiModel(), '', history);
      setChatMessages((prev) => [...prev, { id: chatMsgIdRef.current++, question: q, answer: r.answer }]);
      setChatDraft('');
    } catch (e) {
      alert(e.message);
    } finally {
      setChatAsking(false);
    }
  };

  const doChatApply = async (action, mode) => {
    if (isEncryptedContext()) {
      alert('AI cannot write nodes on an encrypted canvas yet.');
      return;
    }
    if (chatApplying) return;
    setChatApplying(true);
    try {
      await api.applyAIAnswer(node.id, chatExportText.trim(), action, mode, getAiModel());
      setChatPendingNotes(false);
      setChatExportOpen(false);
      setChatDone(action);
      if (onChanged) await onChanged();
    } catch (e) {
      alert(e.message);
    } finally {
      setChatApplying(false);
    }
  };

  const applyChatAnswer = (action) => {
    setChatDone(false);
    if (action === 'notes') {
      setChatPendingNotes(true);
      return;
    }
    doChatApply(action, 'append');
  };

  const openChatExport = () => {
    setChatDone(false);
    setChatExportPreviewOpen(true);
  };

  const handleChatExportConfirm = (chosen) => {
    const text = (chosen || []).map((m) => `**Q:** ${m.question}\n\n${m.answer}`).join('\n\n---\n\n');
    setChatExportText(text);
    setChatExportPreviewOpen(false);
    setChatExportOpen(true);
  };

  return (
    <div
      className={`node-preview-wrap${fullscreen ? ' fullscreen' : ''}`}
      style={{ left, top, width: size.width || undefined }}
      onMouseMove={
        fullscreen
          ? (e) => {
              setShowActions(e.clientY < window.innerHeight * 0.1);
              setAiHover(e.clientX > window.innerWidth - 180 && e.clientY > window.innerHeight - 180);
            }
          : undefined
      }
      onMouseLeave={
        fullscreen
          ? () => {
              setShowActions(false);
              setAiHover(false);
            }
          : undefined
      }
    >
      <div className={`node-preview-actions${fullscreen && showActions ? ' visible' : ''}`}>
        {!editing && !readOnly && (
          <button className="btn btn-sm node-preview-edit" onClick={startEdit} title="Edit" aria-label="Edit">
            <EditIcon size={16} />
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
            <FreezeIcon size={16} />
          </button>
        )}
        {onOpenSidePanel && (
          <button className="btn btn-sm node-preview-open" onClick={onOpenSidePanel} title="Open side panel" aria-label="Open side panel">
            <PanelIcon size={16} />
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
              <PaletteIcon size={16} />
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
                <div className="color-menu-custom-label">Custom</div>
                <LevelColorPicker value={customHues} onChange={applyCustomColors} />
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
            {formatting ? '…' : <SparklesIcon size={16} />}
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
            {fullscreen ? <MinimizeIcon size={16} /> : <MaximizeIcon size={16} />}
          </button>
        )}
        <button className="btn btn-ghost node-preview-close" onClick={onClose} title="Close (Esc)">
          <CloseIcon size={16} />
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
          <button onClick={zoomOut} title="Zoom out" aria-label="Zoom out"><ZoomOutIcon size={16} /></button>
          <span className="note-zoom-pct">{Math.round(zoom * 100)}%</span>
          <button onClick={zoomIn} title="Zoom in" aria-label="Zoom in"><ZoomInIcon size={16} /></button>
          <button onClick={resetZoom} title="Reset zoom" aria-label="Reset zoom"><MaximizeIcon size={16} /></button>
        </div>
      )}

      {fullscreen && !readOnly && (
        <button
          className={`note-ai-fab${aiHover || aiOpen ? ' visible' : ''}`}
          onClick={() => setAiOpen((v) => !v)}
          title="Ask AI about this topic"
          aria-label="Ask AI"
        >
          <BotIcon size={24} />
        </button>
      )}

      {fullscreen && aiOpen && (
        <div className="note-chat-bar">
          <div className="note-chat-head">
            <strong>Ask AI</strong>
            <button className="note-chat-close" onClick={() => setAiOpen(false)} aria-label="Close"><CloseIcon size={16} /></button>
          </div>
          <div className="note-chat-messages">
            {chatMessages.length === 0 && <div className="muted">Ask a question about this topic.</div>}
            {chatMessages.map((m) => (
              <div key={m.id} className="note-chat-turn">
                <div className="note-chat-q"><strong>Q:</strong> {m.question}</div>
                <div className="note-chat-a">{renderMarkdown(m.answer)}</div>
              </div>
            ))}
          </div>
          <div className="note-chat-input">
            <textarea
              rows={2}
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  askChat();
                }
              }}
              placeholder={chatMessages.length ? 'Ask a follow-up question…' : 'Ask about this topic…'}
            />
            <button className="btn btn-primary btn-sm" onClick={askChat} disabled={chatAsking || !chatDraft.trim()}>
              {chatAsking ? '…' : 'Ask'}
            </button>
          </div>
          <div className="note-chat-foot">
            {chatPendingNotes ? (
              <div className="note-chat-notes-choice">
                <span className="muted">Save how?</span>
                <button className="btn btn-sm" onClick={() => doChatApply('notes', 'append')} disabled={chatApplying}>Append</button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => { if (window.confirm('Override will replace existing notes. Continue?')) doChatApply('notes', 'override'); }}
                  disabled={chatApplying}
                >
                  Override
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => setChatPendingNotes(false)}>Cancel</button>
              </div>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={openChatExport} disabled={chatMessages.length === 0}>
                {chatApplying ? 'Exporting…' : chatDone ? '✓ Exported' : 'Export it to Your Notes'}
              </button>
            )}
          </div>
        </div>
      )}

      {chatExportPreviewOpen && (
        <ExportPreviewPicker
          messages={chatMessages}
          onConfirm={handleChatExportConfirm}
          onClose={() => setChatExportPreviewOpen(false)}
        />
      )}

      {chatExportOpen && (
        <NoteExportPicker
          onSelect={(action) => applyChatAnswer(action)}
          onClose={() => setChatExportOpen(false)}
        />
      )}
    </div>
  );
}

export default memo(NodePreview);
