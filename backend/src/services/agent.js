'use strict';

const { pool } = require('../db');
const { uuid } = require('../util');
const { indexNode } = require('./indexer');
const { computePositions, recomputeDepths } = require('./layout');
const { parseTree, extractJsonObject, repairTruncatedJson } = require('../jsonParse');
const ai = require('../ai');
const storage = require('../storage');
const es = require('../es');
const { scrapePage } = require('./webScraper');

const MAX_STEPS = 15;

const MAP_SYSTEM =
  'You are an expert UPSC syllabus mind-map generator. Convert the user\'s request into a ' +
  'structured brain-map tree. Respond with ONLY a valid JSON object (no markdown fences, no extra text) ' +
  'in exactly this shape:\n' +
  '{"root":{"label":"string","content":"string","children":[{"label":"string","content":"string","children":[]}]}}\n' +
  'Rules: "label" is a concise topic title (max 10 words); "content" is a 1-3 sentence summary or key ' +
  'points and may be an empty string; use "children" for sub-topics; keep maximum depth 8 and maximum ' +
  '100 total nodes; the root label should reflect the overall theme. The response MUST be one complete, ' +
  'valid JSON object — never truncate mid-object.';

const AGENT_SYSTEM =
  'You are an autonomous agent that maintains a UPSC (Union Public Service Commission) mind-map ' +
  'knowledge graph. You have tools to READ and EDIT the current canvas\'s topic tree. Complete the ' +
  'user\'s task END-TO-END by calling tools as needed, then finish with a concise summary of what you did.\n\n' +
  'You must respond with EXACTLY ONE valid JSON object per message — no markdown fences and no extra text. ' +
  'The object is one of:\n\n' +
  '1) Call a tool:\n{"action":"<tool_name>","arguments":{...}}\n\n' +
  '2) Finish the task:\n{"action":"final","answer":"<concise summary of what you did and the result>"}\n\n' +
  'Available tools:\n' +
  '- list_nodes: arguments {}. Lists every topic (id, parent_id, label, depth) in this canvas.\n' +
  '- get_node: arguments {"node_id":"..."}. Returns one topic\'s label and notes.\n' +
  '- create_node: arguments {"label":"...","content":"...","parent_id":"..."}. Creates a topic. ' +
  'parent_id and content are optional (omit parent_id for a root-level topic).\n' +
  '- update_node: arguments {"node_id":"...","label":"...","content":"..."}. Edits a topic\'s title and/or ' +
  'notes. Only include the fields you are changing.\n' +
  '- delete_node: arguments {"node_id":"..."}. Deletes a topic and all of its sub-topics. Use carefully.\n' +
  '- build_map: arguments {"text":"...","parent_id":"..."}. Generates a complete, well-structured tree of ' +
  'sub-topics from the description and attaches them under parent_id (omit parent_id to add root-level ' +
  'topics). Use this whenever the task asks to cover a whole topic/subject.\n' +
  '- search: arguments {"q":"..."}. Finds topics whose title or notes contain the query text.\n' +
  '- browse_page: arguments {"url":"...","wait_ms":...}. Opens a public web page in a headless browser, ' +
  'waits for it to render, and returns the visible text plus any JSON/API responses the page requested. ' +
  'Use this to read or scrape a website, then summarize it or turn it into topics with build_map. ' +
  'wait_ms is optional (default ~3000).\n\n' +
  'Rules:\n' +
  '- First inspect the current state using list_nodes / get_node / search before editing.\n' +
  '- Prefer build_map for creating large structures in one step.\n' +
  '- One tool call per response. After each tool you will receive its result, then choose the next action.\n' +
  '- Never ask the user for clarification — make sensible decisions.\n' +
  '- When the task is complete, respond with "final" and a short summary (what you created/updated and where).';

async function listNodes(canvasId) {
  const { rows } = await pool.query(
    'SELECT id, parent_id, label, depth FROM nodes WHERE canvas_id=$1 ORDER BY depth ASC, y ASC, x ASC',
    [canvasId]
  );
  return rows.map((r) => ({ id: r.id, parent_id: r.parent_id, label: r.label, depth: r.depth }));
}

async function getNode(canvasId, { node_id }) {
  if (!node_id) return { error: 'node_id is required' };
  const r = await pool.query(
    'SELECT id, parent_id, label, content, depth, linked_canvas_id FROM nodes WHERE id=$1 AND canvas_id=$2',
    [node_id, canvasId]
  );
  if (!r.rows[0]) return { error: 'node_id not found in this canvas' };
  return r.rows[0];
}

async function createNode(canvasId, { label, content, parent_id }) {
  const title = String(label || '').trim();
  if (!title) return { error: 'label is required' };

  let parentId = null;
  let depth = 0;
  let x = 0;
  let y = 0;
  if (parent_id) {
    const p = await pool.query('SELECT id, x, y, depth FROM nodes WHERE id=$1 AND canvas_id=$2', [
      parent_id,
      canvasId,
    ]);
    if (!p.rows[0]) return { error: 'parent_id not found in this canvas' };
    parentId = p.rows[0].id;
    depth = Number(p.rows[0].depth) + 1;
    const c = await pool.query('SELECT count(*)::int AS c FROM nodes WHERE parent_id=$1', [parent_id]);
    x = Number(p.rows[0].x) + 260;
    y = Number(p.rows[0].y) + c.rows[0].c * 90;
  } else {
    const m = await pool.query('SELECT COALESCE(MAX(y),0)::float AS maxy FROM nodes WHERE canvas_id=$1', [
      canvasId,
    ]);
    x = 0;
    y = Number(m.rows[0].maxy) + 160;
  }

  const id = uuid();
  await pool.query(
    'INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, canvasId, parentId, title, String(content || '').trim(), x, y, depth]
  );
  await indexNode(id);
  await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);
  return { id, label: title, parent_id: parentId, depth };
}

async function updateNode(canvasId, { node_id, label, content }) {
  if (!node_id) return { error: 'node_id is required' };
  const n = await pool.query('SELECT id FROM nodes WHERE id=$1 AND canvas_id=$2', [node_id, canvasId]);
  if (!n.rows[0]) return { error: 'node_id not found in this canvas' };

  const fields = [];
  const values = [];
  let i = 1;
  if (label !== undefined) {
    const t = String(label || '').trim();
    if (!t) return { error: 'label cannot be empty' };
    fields.push(`label=$${i++}`);
    values.push(t);
  }
  if (content !== undefined) {
    fields.push(`content=$${i++}`);
    values.push(String(content));
  }
  if (fields.length) {
    fields.push('updated_at=now()');
    values.push(node_id);
    await pool.query(`UPDATE nodes SET ${fields.join(', ')} WHERE id=$${i}`, values);
  }
  await indexNode(node_id);
  await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);

  const r = await pool.query('SELECT id, label, content, depth FROM nodes WHERE id=$1', [node_id]);
  return r.rows[0];
}

async function deleteNode(canvasId, { node_id }) {
  if (!node_id) return { error: 'node_id is required' };
  const n = await pool.query('SELECT id FROM nodes WHERE id=$1 AND canvas_id=$2', [node_id, canvasId]);
  if (!n.rows[0]) return { error: 'node_id not found in this canvas' };

  const att = await pool.query(
    `SELECT a.storage_key FROM attachments a
     WHERE a.node_id IN (
       WITH RECURSIVE sub AS (
         SELECT id FROM nodes WHERE id=$1
         UNION ALL
         SELECT n.id FROM nodes n JOIN sub s ON n.parent_id=s.id
       ) SELECT id FROM sub
     )`,
    [node_id]
  );
  const ids = await pool.query(
    `WITH RECURSIVE sub AS (
       SELECT id FROM nodes WHERE id=$1
       UNION ALL
       SELECT n.id FROM nodes n JOIN sub s ON n.parent_id=s.id
     ) SELECT id FROM sub`,
    [node_id]
  );

  await pool.query('DELETE FROM nodes WHERE id=$1', [node_id]);
  for (const a of att.rows) {
    try {
      await storage.remove(a.storage_key);
    } catch (e) {
      /* ignore cleanup errors */
    }
  }
  for (const r of ids.rows) {
    try {
      await es.removeNode(r.id);
    } catch (e) {
      /* ignore */
    }
  }
  await recomputeDepths(canvasId);
  await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);
  return { deleted: true, removed_subtree: ids.rows.length };
}

async function search(canvasId, { q }) {
  const term = String(q || '').trim();
  if (!term) return { error: 'q is required' };
  const { rows } = await pool.query(
    `SELECT id, parent_id, label, depth FROM nodes
     WHERE canvas_id=$1 AND (label ILIKE $2 OR content ILIKE $2)
     ORDER BY depth ASC LIMIT 20`,
    [canvasId, `%${term}%`]
  );
  return rows.map((r) => ({ id: r.id, parent_id: r.parent_id, label: r.label, depth: r.depth }));
}

async function browsePage(args) {
  return scrapePage(args.url, { wait_ms: args.wait_ms });
}

function flattenTree(root, list = [], parentRef = -1, depth = 0) {
  if (list.length >= 120 || depth > 8) return list;
  const idx = list.length;
  list.push({
    label: String(root.label || 'Topic').slice(0, 300),
    content: String(root.content || '').slice(0, 4000),
    parentRef,
    depth,
  });
  const children = Array.isArray(root.children) ? root.children : [];
  for (const child of children) {
    if (child && typeof child === 'object') flattenTree(child, list, idx, depth + 1);
  }
  return list;
}

async function buildMap(canvasId, parentId, text, provider, userId) {
  const prompt = String(text || '').trim();
  if (!prompt) return { error: 'text is required' };

  const { content } = await ai.chatCompletion(
    [
      { role: 'system', content: MAP_SYSTEM },
      { role: 'user', content: `User request:\n${prompt}` },
    ],
    { provider, maxTokens: 32000, temperature: 0.2, json: true, userId }
  );

  const tree = parseTree(content);
  const flat = flattenTree(tree);
  if (!flat.length) return { error: 'Could not generate a map from this request.' };

  let attachParentId = parentId || null;
  let attachX = 0;
  let attachY = 0;
  let attachDepth = 0;
  if (parentId) {
    const p = await pool.query('SELECT id, x, y, depth FROM nodes WHERE id=$1 AND canvas_id=$2', [
      parentId,
      canvasId,
    ]);
    if (!p.rows[0]) return { error: 'parent_id not found in this canvas' };
    attachParentId = p.rows[0].id;
    attachX = Number(p.rows[0].x);
    attachY = Number(p.rows[0].y);
    attachDepth = Number(p.rows[0].depth);
  }

  const positions = computePositions(flat);
  const idByIndex = [];
  let created = 0;
  for (let i = 0; i < flat.length; i++) {
    const item = flat[i];
    const pid = item.parentRef >= 0 ? idByIndex[item.parentRef] : attachParentId;
    const depth = attachParentId ? attachDepth + 1 + item.depth : item.depth;
    const id = uuid();
    await pool.query(
      'INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        id,
        canvasId,
        pid,
        item.label,
        item.content,
        attachX + 260 + positions[i].x,
        attachY + positions[i].y,
        depth,
      ]
    );
    idByIndex[i] = id;
    created += 1;
    await indexNode(id);
  }
  await recomputeDepths(canvasId);
  await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);
  return { created };
}

const TOOLS = {
  list_nodes: (ctx, args) => listNodes(ctx.canvasId),
  get_node: (ctx, args) => getNode(ctx.canvasId, args),
  create_node: (ctx, args) => createNode(ctx.canvasId, args),
  update_node: (ctx, args) => updateNode(ctx.canvasId, args),
  delete_node: (ctx, args) => deleteNode(ctx.canvasId, args),
  build_map: (ctx, args) => buildMap(ctx.canvasId, args.parent_id || null, args.text, ctx.provider, ctx.userId),
  search: (ctx, args) => search(ctx.canvasId, args),
  browse_page: (ctx, args) => browsePage(args),
};

function parseAction(content) {
  const text = String(content || '').trim();
  let obj = null;
  try {
    obj = JSON.parse(extractJsonObject(text));
  } catch (e) {
    try {
      obj = JSON.parse(repairTruncatedJson(text));
    } catch (e2) {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const action = obj.action || obj.tool;
  if (!action) return null;
  return {
    action: String(action),
    arguments: obj.arguments && typeof obj.arguments === 'object' ? obj.arguments : obj.args || {},
    answer: obj.answer ? String(obj.answer) : '',
  };
}

async function buildInitialMessage({ canvasId, nodeId, task, context }) {
  let nodeSummary = '(none)';
  try {
    const { rows } = await pool.query(
      'SELECT id, parent_id, label, depth FROM nodes WHERE canvas_id=$1 ORDER BY depth ASC, y ASC, x ASC LIMIT 300',
      [canvasId]
    );
    if (rows.length) {
      nodeSummary = rows
        .map((r) => `${'  '.repeat(Math.min(r.depth || 0, 8))}• ${r.label} [${r.id}]`)
        .join('\n');
    }
  } catch (e) {
    /* ignore */
  }

  const parts = [`Current canvas id: ${canvasId}`];
  if (context && String(context).trim()) {
    parts.push(`Canvas study context:\n${String(context).trim().slice(0, 4000)}`);
  }
  if (nodeId) {
    try {
      const n = await pool.query('SELECT label FROM nodes WHERE id=$1', [nodeId]);
      if (n.rows[0]) parts.push(`Currently selected/focused topic: "${n.rows[0].label}" [${nodeId}]`);
    } catch (e) {
      /* ignore */
    }
  }
  parts.push(`Existing topics:\n${nodeSummary}`);
  parts.push(`Task: ${String(task).trim()}`);
  return parts.join('\n\n');
}

async function runAgent({ canvasId, nodeId, task, model, userId, context }) {
  const provider = model || 'deepseek';
  const messages = [
    { role: 'system', content: AGENT_SYSTEM },
    { role: 'user', content: await buildInitialMessage({ canvasId, nodeId, task, context }) },
  ];

  const steps = [];
  let finalAnswer = '';

  for (let i = 0; i < MAX_STEPS; i++) {
    const { content } = await ai.chatCompletion(messages, {
      provider,
      maxTokens: 8000,
      temperature: 0.1,
      json: true,
      userId,
    });

    const action = parseAction(content);
    if (!action) {
      messages.push({ role: 'assistant', content });
      messages.push({
        role: 'user',
        content:
          'That response was not valid JSON. Reply with ONLY the JSON object (either a tool call or {"action":"final","answer":"..."}).',
      });
      steps.push({ type: 'retry', detail: 'Non-JSON response — retrying' });
      continue;
    }

    if (action.action === 'final') {
      finalAnswer = action.answer || '';
      steps.push({ type: 'final', answer: finalAnswer });
      break;
    }

    const toolFn = TOOLS[action.action];
    if (!toolFn) {
      messages.push({ role: 'assistant', content });
      messages.push({
        role: 'user',
        content: `Unknown tool "${action.action}". Available tools: ${Object.keys(TOOLS).join(', ')}.`,
      });
      steps.push({ type: 'retry', detail: `Unknown tool: ${action.action}` });
      continue;
    }

    let result;
    try {
      result = await toolFn({ canvasId, provider, userId }, action.arguments || {});
    } catch (e) {
      result = { error: e.message || String(e) };
    }

    steps.push({ type: 'tool', tool: action.action, args: action.arguments || {}, result });
    messages.push({ role: 'assistant', content });
    messages.push({
      role: 'user',
      content: `Tool "${action.action}" result:\n${JSON.stringify(result)}`,
    });
  }

  if (!finalAnswer) {
    finalAnswer = steps.length
      ? 'I finished the task (see the steps taken).'
      : 'I could not complete the task.';
  }

  return { answer: finalAnswer, steps, iterations: steps.length };
}

module.exports = { runAgent };



