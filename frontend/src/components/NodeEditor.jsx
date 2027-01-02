import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fileUrl } from '../api';
import { renderMarkdown } from '../markdown';
import MicButton from './MicButton';
import AiModelBadge from './AiModelBadge';
import { getAiModel } from '../aiModel';
import NoteExportPicker from './NoteExportPicker';
import ExportPreviewPicker from './ExportPreviewPicker';
import { decryptText, encryptText, isEncryptedContext } from '../e2ee';

const DEFAULT_REARRANGE_PROMPT =
  'Break all child Nodes into individual Nodes, and then based on Title of each of those individual Nodes and description, Connect them based on their relationship. If they are independent, then should exist parallel to each other. If they are somehow connected then connect them sequentially.';

export default function NodeEditor({ nodeId, nodes, onChanged, onClose, onOpenCanvas, editMode, readOnly, onDeleteNode, onMergeNode, onImportCanvas, refreshSignal = 0, width, onResize, tempNode, onSaveLocal }) {
  const [node, setNode] = useState(null);
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [parentId, setParentId] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(true);
  const nodesRef = useRef(nodes);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [extractingId, setExtractingId] = useState(null);
  const [extractedText, setExtractedText] = useState('');
  const [activeAttachmentId, setActiveAttachmentId] = useState(null);
  const [applying, setApplying] = useState(false);
  const [question, setQuestion] = useState('');
  const [context, setContext] = useState('');
  const [messages, setMessages] = useState([]);
  const [asking, setAsking] = useState(false);
  const [applyingAnswer, setApplyingAnswer] = useState(false);
  const [chats, setChats] = useState([]);
  const [showChats, setShowChats] = useState(false);
  const [agentMode, setAgentMode] = useState(false);
  const [agentSteps, setAgentSteps] = useState([]);
  const [pendingApply, setPendingApply] = useState(null);
  const [doneAction, setDoneAction] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportText, setExportText] = useState('');
  const msgIdRef = useRef(0);
  const [exporting, setExporting] = useState(false);
  const [mergeChoiceOpen, setMergeChoiceOpen] = useState(false);
  const [rearrangePrompt, setRearrangePrompt] = useState(DEFAULT_REARRANGE_PROMPT);
  const [rearrangeMode, setRearrangeMode] = useState('keep');
  const [rearranging, setRearranging] = useState(false);
  const resizeRef = useRef({ active: false, startX: 0, startWidth: width });
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const closeDragRef = useRef(null);

  const startResize = (e) => {
    e.preventDefault();
    resizeRef.current = { active: true, startX: e.clientX, startWidth: width };
    document.body.classList.add('resizing');
  };

  const onCloseHandlePointerDown = (e) => {
    closeDragRef.current = { startX: e.clientX, startY: e.clientY, x: 0 };
    setDragging(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  };

  const onCloseHandlePointerMove = (e) => {
    if (!closeDragRef.current) return;
    const dx = e.clientX - closeDragRef.current.startX;
    const dy = e.clientY - closeDragRef.current.startY;
    if (Math.abs(dx) > Math.abs(dy)) {
      closeDragRef.current.x = Math.max(0, dx);
      setDragX(closeDragRef.current.x);
    }
  };

  const onCloseHandlePointerEnd = () => {
    if (!closeDragRef.current) return;
    const shouldClose = closeDragRef.current.x > 100;
    closeDragRef.current = null;
    setDragging(false);
    setDragX(0);
    if (shouldClose) onClose();
  };

  useEffect(() => {
    const onMove = (e) => {
      if (!resizeRef.current.active) return;
      const dx = e.clientX - resizeRef.current.startX;
      onResize(Math.min(820, Math.max(260, resizeRef.current.startWidth - dx)));
    };
    const onUp = () => {
      resizeRef.current.active = false;
      document.body.classList.remove('resizing');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('resizing');
    };
  }, [onResize]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const load = useCallback(async () => {
    // Newly created nodes (edit mode) have temp ids and aren't in the DB yet.
    if (tempNode) {
      const d = tempNode.data || {};
      setNode({
        id: tempNode.id,
        label: d.label || '',
        content: d.content || '',
        parent_id: d.parent_id || null,
        depth: d.depth || 0,
        linked_canvas_id: d.linked_canvas_id || null,
        linked_canvas_name: d.linked_canvas_name || '',
        attachment_count: d.attachmentCount || 0,
      });
      setLabel(d.label || '');
      setContent(d.content || '');
      setParentId(d.parent_id || '');
      setAttachments([]);
      setAttachmentsLoading(false);
      return;
    }
    // Seed instantly from the already-loaded canvas data so the panel paints
    // immediately (no network round trip) while attachments load in the background.
    const cached = nodesRef.current.find((n) => n.id === nodeId);
    if (cached) {
      const d = cached.data || {};
      setNode({
        id: cached.id,
        label: d.label || '',
        content: d.content || '',
        parent_id: d.parent_id || null,
        depth: d.depth || 0,
        linked_canvas_id: d.linked_canvas_id || null,
        linked_canvas_name: d.linked_canvas_name || '',
        attachment_count: d.attachmentCount || 0,
      });
      setLabel(d.label || '');
      setContent(d.content || '');
      setParentId(d.parent_id || '');
    }
    setAttachmentsLoading(true);
    try {
      const n = await api.getNode(nodeId);
      const label = await decryptText(n.label);
      const content = await decryptText(n.content);
      setNode({ ...n, label, content });
      setLabel(label);
      setContent(content || '');
      setParentId(n.parent_id || '');
      setAttachments(n.attachments || []);
    } catch (e) {
      alert(e.message);
    } finally {
      setAttachmentsLoading(false);
    }
  }, [nodeId, tempNode, refreshSignal]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setDoneAction(null);
  }, [nodeId]);

  // Build an editable study-context string from this node's title/description
  // and its ancestors (parent topics) — passed along with the user's question.
  const buildContext = useCallback(() => {
    const list = nodesRef.current;
    const byId = new Map(list.map((n) => [n.id, n]));
    const self = byId.get(nodeId);
    if (!self) return '';

    const ancestors = [];
    let pid = self.data && self.data.parent_id;
    while (pid && byId.has(pid)) {
      const p = byId.get(pid);
      ancestors.unshift(p);
      pid = p.data && p.data.parent_id;
    }

    const fmt = (n) => {
      const label = (n.data && n.data.label) || n.label || '';
      const content = (n.data && n.data.content) || n.content || '';
      return `Title: ${label}\nDescription: ${content || '(no description)'}`;
    };

    const parts = [];
    ancestors.forEach((a) => parts.push(fmt(a)));
    parts.push(fmt(self));
    const intro =
      'The study context below is derived from a mind-map knowledge graph. ' +
      'Topics are listed in tree order — starting with the root topic, then its child topics, then their children, and so on. ' +
      'Each topic has a Title followed by its Description.';
    return `${intro}\n\n${parts.join('\n\n')}`;
  }, [nodeId]);

  useEffect(() => {
    setContext(buildContext());
  }, [buildContext]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (editMode) {
        // Staged edit: keep plaintext locally; saveEdit encrypts on sync.
        const payload = { label, content, parent_id: parentId || null };
        if (onSaveLocal) onSaveLocal(nodeId, payload);
      } else {
        const payload = {
          label: await encryptText(label),
          content: await encryptText(content),
          parent_id: parentId || null,
        };
        await api.updateNode(nodeId, payload);
        await onChanged();
      }
    } catch (e) {
      alert(e.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    const isLinked = node && node.linked_canvas_id;
    const msg = isLinked
      ? 'Remove this link? The linked canvas itself will NOT be deleted.'
      : 'Delete this node and its entire subtree?';
    if (!window.confirm(msg)) return;
    onDeleteNode(nodeId);
    onClose();
  };

  const mergeIntoParent = (mode) => {
    onMergeNode(nodeId, mode);
    onClose();
  };

  const exportNode = async () => {
    if (tempNode) {
      alert('This node is new — save the canvas first to export it.');
      return;
    }
    if (
      !window.confirm(
        'Export this topic and its children to a new linked canvas? The children will move to the new canvas.'
      )
    )
      return;
    setExporting(true);
    try {
      await api.exportNode(nodeId);
      await load();
      await onChanged();
    } catch (err) {
      alert(err.message);
    } finally {
      setExporting(false);
    }
  };

  const onUpload = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (tempNode) {
      alert('This node is new — save the canvas first to attach notes to it.');
      return;
    }
    setUploading(true);
    try {
      await api.uploadAttachment(nodeId, file);
      await load();
      await onChanged();
    } catch (err) {
      alert(err.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const extract = async (attId, mode = 'auto') => {
    setExtractingId(attId);
    try {
      const r = await api.extractAttachment(attId, mode);
      setExtractedText(r.extracted_text);
      setActiveAttachmentId(attId);
      await load();
    } catch (err) {
      alert(err.message);
    } finally {
      setExtractingId(null);
    }
  };

  const apply = async (action) => {
    if (editMode) return;
    setApplying(true);
    try {
      await api.applyAttachment(activeAttachmentId, action, extractedText);
      setActiveAttachmentId(null);
      setExtractedText('');
      await load();
      await onChanged();
    } catch (err) {
      alert(err.message);
    } finally {
      setApplying(false);
    }
  };

  const removeAttachment = async (attId) => {
    if (!window.confirm('Delete this attachment?')) return;
    try {
      await api.deleteAttachment(attId);
      if (activeAttachmentId === attId) {
        setActiveAttachmentId(null);
        setExtractedText('');
      }
      await load();
      await onChanged();
    } catch (err) {
      alert(err.message);
    }
  };

  const ask = async () => {
    if (tempNode) {
      alert('This node is new — save the canvas first to ask AI about it.');
      return;
    }
    if (!question.trim() || asking) return;
    if (agentMode && (!node || !node.canvas_id)) {
      alert('This topic is still loading — try again in a moment.');
      return;
    }
    if (agentMode && isEncryptedContext()) {
      alert('Agent mode is unavailable on an encrypted canvas.');
      return;
    }
    const q = question.trim();
    setAsking(true);
    setDoneAction(null);
    setAgentSteps([]);
    try {
      if (agentMode) {
        const r = await api.agent(node.canvas_id, q, getAiModel(), nodeId, context);
        setMessages([{ id: msgIdRef.current++, question: q, answer: r.answer }]);
        setAgentSteps(r.steps || []);
        await load();
        await onChanged();
      } else {
        const history = messages.map((m) => ({ question: m.question, answer: m.answer }));
        const r = await api.askAI(nodeId, q, getAiModel(), context, history);
        setMessages((prev) => [...prev, { id: msgIdRef.current++, question: q, answer: r.answer }]);
      }
      setQuestion('');
    } catch (err) {
      alert(err.message);
    } finally {
      setAsking(false);
    }
  };

  const loadChats = useCallback(async () => {
    try {
      setChats(await api.listChats(nodeId));
    } catch (e) {
      // ignore — chat history is optional
    }
  }, [nodeId]);

  const doApply = async (action, mode) => {
    if (isEncryptedContext()) {
      alert('AI cannot write nodes on an encrypted canvas yet.');
      return;
    }
    if (editMode || !exportText.trim() || applyingAnswer) return;
    setApplyingAnswer(true);
    try {
      await api.applyAIAnswer(nodeId, exportText.trim(), action, mode, getAiModel());
      setPendingApply(null);
      await load();
      await onChanged();
      setDoneAction(action);
      if (showChats) await loadChats();
    } catch (err) {
      alert(err.message);
    } finally {
      setApplyingAnswer(false);
    }
  };

  // 'notes' asks for append/override first; child & map apply directly.
  const applyAnswer = (action) => {
    if (editMode) return;
    setDoneAction(null);
    if (action === 'notes') {
      setPendingApply('notes');
      return;
    }
    doApply(action, 'append');
  };

  // Combine the selected Q&A responses into one exportable text block.
  const handleConfirmExport = (chosen) => {
    const text = (chosen || [])
      .map((m) => `**Q:** ${m.question}\n\n${m.answer}`)
      .join('\n\n---\n\n');
    setExportText(text);
    setExportPreviewOpen(false);
    setExportOpen(true);
  };

  const confirmOverride = () => {
    const ok = window.confirm(
      'Override will replace the existing notes in this topic and you will lose the current information. Continue?'
    );
    if (ok) doApply('notes', 'override');
    else setPendingApply(null);
  };

  const rearrangeChildren = async () => {
    if (isEncryptedContext()) {
      alert('Rearranging is unavailable on an encrypted canvas.');
      return;
    }
    if (editMode || !rearrangePrompt.trim() || rearranging) return;
    setRearranging(true);
    try {
      await api.rearrangeNode(nodeId, rearrangePrompt.trim(), rearrangeMode, getAiModel());
      await load();
      await onChanged();
    } catch (err) {
      alert(err.message);
    } finally {
      setRearranging(false);
    }
  };

  const openChat = (chat) => {
    setQuestion(chat.question);
    setMessages([{ id: msgIdRef.current++, question: chat.question, answer: chat.answer }]);
    setShowChats(false);
  };

  const toggleChats = async () => {
    if (showChats) {
      setShowChats(false);
    } else {
      await loadChats();
      setShowChats(true);
    }
  };

  const truncateStepResult = (result) => {
    let str;
    try {
      str = JSON.stringify(result);
    } catch (e) {
      str = String(result);
    }
    if (!str) return '';
    return str.length > 240 ? str.slice(0, 240) + '…' : str;
  };

  if (!node) {
    return (
      <aside className="node-editor">
        <div className="muted">Loading…</div>
      </aside>
    );
  }

  return (
    <aside
      className="node-editor"
      style={{
        width,
        transform: dragX ? `translateX(${dragX}px)` : undefined,
        transition: dragging ? 'none' : 'transform 0.2s ease',
      }}
    >
      <div className="resize-handle" onMouseDown={startResize} title="Drag to resize" />
      <div
        className="mobile-close-handle"
        onPointerDown={onCloseHandlePointerDown}
        onPointerMove={onCloseHandlePointerMove}
        onPointerUp={onCloseHandlePointerEnd}
        onPointerCancel={onCloseHandlePointerEnd}
        title="Drag right to close"
        aria-label="Drag right to close"
      >
        <span className="mobile-close-grip" />
      </div>
      <div className="panel-header">
        <h3>Topic</h3>
        <button className="btn btn-ghost" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="panel-body">
        <label>Title</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} disabled={readOnly} />

        <label>Notes / content</label>
        <div className="voice-field">
          <textarea rows={5} value={content} onChange={(e) => setContent(e.target.value)} disabled={readOnly} />
          {!readOnly && <MicButton onText={(t) => setContent((v) => (v ? v + ' ' + t : t))} />}
        </div>

        {node.linked_canvas_id && (
          <div className="linked-canvas-box">
            <span>📁 Linked canvas: {node.linked_canvas_name || node.label}</span>
            <button
              className="btn btn-sm"
              onClick={() => onOpenCanvas(node.linked_canvas_id, node.linked_canvas_name || node.label)}
            >
              Open ↗
            </button>
          </div>
        )}

        <label>Parent topic</label>
        <select value={parentId} onChange={(e) => setParentId(e.target.value)} disabled={readOnly}>
          <option value="">— root —</option>
          {nodes
            .filter((n) => n.id !== nodeId)
            .map((n) => (
              <option key={n.id} value={n.id}>
                {n.data ? n.data.label : n.id}
              </option>
            ))}
        </select>

        {!readOnly && (
          <div className="panel-actions">
            <button className="btn btn-primary" onClick={save} disabled={saving || readOnly}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button className="btn" onClick={exportNode} disabled={exporting || !!tempNode}>
              {exporting ? 'Exporting…' : '📤 Export to new canvas'}
            </button>
            {!editMode && (
              <button className="btn" onClick={onImportCanvas}>
                📥 Import existing canvas
              </button>
            )}
            {editMode && node.parent_id && (
              !mergeChoiceOpen ? (
                <button className="btn" onClick={() => setMergeChoiceOpen(true)}>
                  🧲 Merge into parent
                </button>
              ) : (
                <div className="merge-choice">
                  <span className="muted">Merge into parent — keep this node's info?</span>
                  <div className="merge-choice-actions">
                    <button className="btn btn-sm" onClick={() => mergeIntoParent('drop')}>🗑 Drop info</button>
                    <button className="btn btn-sm btn-primary" onClick={() => mergeIntoParent('append')}>📎 Append to parent</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setMergeChoiceOpen(false)}>✕</button>
                  </div>
                </div>
              )
            )}
            {editMode && (
              <button className="btn btn-danger" onClick={remove}>
                {node.linked_canvas_id ? 'Remove link' : 'Delete'}
              </button>
            )}
          </div>
        )}

        <h4>📎 Notes &amp; screenshots</h4>
        {!readOnly && (
          <label className="upload-btn">
            <input type="file" accept="image/*" hidden onChange={onUpload} />
            {uploading ? 'Uploading…' : '＋ Attach screenshot'}
          </label>
        )}

        <div className="attachments">
          {attachmentsLoading && <div className="muted">Loading attachments…</div>}
          {!attachmentsLoading && attachments.length === 0 && <div className="muted">No attachments yet.</div>}
          {attachments.map((a) => (
            <div key={a.id} className="attachment">
              <img
                src={fileUrl(a.id)}
                alt={a.original_filename}
                className="attachment-thumb"
                onClick={() => window.open(fileUrl(a.id), '_blank')}
              />
              <div className="attachment-meta">
                <div className="attachment-name" title={a.original_filename}>
                  {a.original_filename}
                </div>
                <div className="attachment-status">{a.status}</div>
                {!readOnly && (
                  <div className="attachment-actions">
                    <button
                      className="btn btn-sm"
                      disabled={extractingId === a.id}
                      onClick={() => extract(a.id, 'auto')}
                    >
                      {extractingId === a.id ? 'Extracting…' : '✨ Extract text'}
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => removeAttachment(a.id)}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {activeAttachmentId && (
          <div className="extract-result">
            <h4>Extracted text</h4>
            <textarea
              rows={8}
              value={extractedText}
              onChange={(e) => setExtractedText(e.target.value)}
            />
            <div className="extract-actions">
              <button className="btn" onClick={() => apply('store')} disabled={applying}>
                Leave as text
              </button>
              <button className="btn" onClick={() => apply('append_text')} disabled={applying}>
                Append as text
              </button>
              <button
                className="btn btn-primary"
                onClick={() => apply('append_nodes')}
                disabled={applying}
              >
                Append to brain map
              </button>
            </div>
          </div>
        )}

        {!readOnly && (
          <>
            <h4>
              🤖 Ask AI about this topic <AiModelBadge />
            </h4>
            <div className="ai-ask">
          <div className="ai-mode-toggle">
            <button type="button" className={`ai-mode-btn${!agentMode ? ' ai-mode-btn-active' : ''}`} onClick={() => setAgentMode(false)}>💬 Chat</button>
            <button type="button" className={`ai-mode-btn${agentMode ? ' ai-mode-btn-active' : ''}`} onClick={() => setAgentMode(true)}>🤖 Agent</button>
          </div>
          <div className="ai-context">
            <div className="ai-context-label">
              <span>Study context (editable)</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setContext(buildContext())} title="Re-syncs the context to the latest nodes (includes new nodes, removes deleted ones)">
                ↺ Reset
              </button>
            </div>
            <textarea
              rows={6}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="Aggregated node titles and descriptions appear here."
            />
          </div>
          <div className="voice-field">
            <textarea
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={agentMode ? 'Describe the task to complete — e.g. "Expand this topic into a full map"' : messages.length > 0 ? 'Ask a follow-up question…' : 'Ask a question (context = this topic + related topics)'}
            />
            <MicButton onText={(t) => setQuestion((v) => (v ? v + ' ' + t : t))} />
          </div>
          <button className="btn btn-primary" onClick={ask} disabled={asking || !question.trim()}>
            {asking ? (agentMode ? 'Working…' : 'Thinking…') : (agentMode ? '▶ Run agent' : 'Ask AI')}
          </button>
          {messages.map((m) => (
            <div key={m.id} className="ai-chat-turn">
              <div className="ai-chat-q"><strong>Q:</strong> {m.question}</div>
              <div className="ai-answer">{renderMarkdown(m.answer)}</div>
            </div>
          ))}
          {agentMode && agentSteps.length > 0 && (
            <div className="ai-agent-steps">
              <div className="ai-agent-steps-title">Steps taken</div>
              {agentSteps.map((s, i) => (
                <div key={i} className={`ai-agent-step ai-agent-step-${s.type}`}>
                  {s.type === 'final' ? (
                    <span className="ai-agent-step-final">✓ Finished</span>
                  ) : s.type === 'retry' ? (
                    <span className="ai-agent-step-retry">↻ {s.detail}</span>
                  ) : (
                    <>
                      <span className="ai-agent-step-tool">🔧 {s.tool}</span>
                      {s.result && typeof s.result === 'object' && s.result.error ? (
                        <span className="ai-agent-step-err">⚠ {s.result.error}</span>
                      ) : (
                        <span className="ai-agent-step-result">{truncateStepResult(s.result)}</span>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          {messages.length > 0 && !agentMode && (
            <button
              className={`btn btn-primary${doneAction ? ' btn-done' : ''}`}
              onClick={() => setExportPreviewOpen(true)}
              disabled={applyingAnswer}
            >
              {applyingAnswer ? 'Exporting…' : doneAction ? '✓ Exported to notes' : 'Export it to Your Notes'}
            </button>
          )}
          {!agentMode && pendingApply === 'notes' && (
            <div className="apply-mode-choice">
              <span className="muted">How should it be saved?</span>
              <div className="apply-mode-actions">
                <button className="btn btn-sm" onClick={() => doApply('notes', 'append')} disabled={applyingAnswer}>
                  Append to notes
                </button>
                <button className="btn btn-sm btn-danger" onClick={confirmOverride} disabled={applyingAnswer}>
                  Override notes
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => setPendingApply(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          <button className="btn btn-sm view-chats-btn" onClick={toggleChats}>
            {showChats ? 'Hide previous chats' : '📜 View Previous Chats'}
          </button>
          {showChats && (
            <div className="chat-history">
              {chats.length === 0 && <div className="muted">No previous chats for this topic.</div>}
              {chats.map((c) => (
                <div key={c.id} className="chat-item" onClick={() => openChat(c)}>
                  <div className="chat-q">Q: {c.question}</div>
                  <div className="chat-meta">
                    {new Date(c.created_at).toLocaleString()} · {c.author}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <h4>
          🔄 Rearrange child nodes <AiModelBadge />
        </h4>
        {nodes.some((n) => n.data && n.data.parent_id === nodeId) ? (
          <div className="rearrange-section">
            <div className="rearrange-modes">
              <label className="rearrange-mode">
                <input
                  type="radio"
                  name="rearrange-mode"
                  checked={rearrangeMode === 'keep'}
                  onChange={() => setRearrangeMode('keep')}
                />
                Keep title &amp; description
              </label>
              <label className="rearrange-mode">
                <input
                  type="radio"
                  name="rearrange-mode"
                  checked={rearrangeMode === 'modify'}
                  onChange={() => setRearrangeMode('modify')}
                />
                Modify title &amp; description
              </label>
            </div>
            <div className="voice-field">
              <textarea
                rows={3}
                value={rearrangePrompt}
                onChange={(e) => setRearrangePrompt(e.target.value)}
              />
              <MicButton onText={(t) => setRearrangePrompt((v) => (v ? v + ' ' + t : t))} />
            </div>
            <button
              className="btn btn-primary"
              onClick={rearrangeChildren}
              disabled={rearranging || !rearrangePrompt.trim()}
            >
              {rearranging ? 'Arranging…' : 'Arrange child nodes'}
            </button>
          </div>
        ) : (
          <div className="muted">This topic has no child nodes.</div>
        )}
          </>
        )}
      </div>

      {exportPreviewOpen && (
        <ExportPreviewPicker
          messages={messages}
          onConfirm={handleConfirmExport}
          onClose={() => setExportPreviewOpen(false)}
        />
      )}
      {exportOpen && (
        <NoteExportPicker
          onSelect={(action) => {
            setExportOpen(false);
            applyAnswer(action);
          }}
          onClose={() => setExportOpen(false)}
        />
      )}
    </aside>
  );
}

