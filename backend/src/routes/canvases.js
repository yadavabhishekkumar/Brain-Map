const express = require('express');
const { pool } = require('../db');
const { uuid } = require('../util');
const { indexNode } = require('../services/indexer');
const es = require('../es');
const storage = require('../storage');
const { requireCanvasOwner, requireCanvasRead, canManageCanvas } = require('../services/access');
const { uniqueCanvasName } = require('../services/names');
const { recomputeDepths, computePositions } = require('../services/layout');

const router = express.Router();

// List canvases: public maps + (when logged in) the user's private maps.
router.get('/', async (req, res, next) => {
  try {
    const userId = req.user ? req.user.sub : null;
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.description, c.owner_id, u.name AS owner_name,
              c.category_id, c.is_pinned, c.encrypted,
              (c.owner_id IS NULL OR c.is_public) AS is_public,
              c.created_at, c.updated_at,
              (SELECT count(*)::int FROM nodes n WHERE n.canvas_id = c.id) AS node_count,
              (SELECT count(*)::int FROM attachments a WHERE a.canvas_id = c.id) AS attachment_count,
              COALESCE((
                SELECT jsonb_agg(obj)
                FROM (
                  SELECT DISTINCT jsonb_build_object('id', c2.id, 'name', c2.name) AS obj
                  FROM nodes n
                  JOIN canvases c2 ON c2.id = n.linked_canvas_id
                  WHERE n.canvas_id = c.id
                ) s
              ), '[]'::jsonb) AS linked_to,
              COALESCE((
                SELECT jsonb_agg(obj)
                FROM (
                  SELECT DISTINCT jsonb_build_object('id', c3.id, 'name', c3.name) AS obj
                  FROM nodes n
                  JOIN canvases c3 ON c3.id = n.canvas_id
                  WHERE n.linked_canvas_id = c.id
                ) s
              ), '[]'::jsonb) AS linked_from
       FROM canvases c
       LEFT JOIN users u ON u.id = c.owner_id
       WHERE c.owner_id IS NULL OR c.owner_id = $1 OR c.is_public
       ORDER BY c.is_pinned DESC, c.updated_at DESC`,
      [userId]
    );
    res.json(rows);
  } catch (e) {
    next(e);
  }
});

// Create a blank canvas (also creates its root node). Requires an account.
router.post('/', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Authentication required to create a canvas' });
    const name = await uniqueCanvasName(req.body.name || 'Untitled canvas', req.user.sub);
    const description = (req.body.description || '').trim();
    let categoryId = null;
    if (req.body.category_id) {
      const cat = await pool.query('SELECT id FROM categories WHERE id=$1 AND owner_id=$2', [
        req.body.category_id,
        req.user.sub,
      ]);
      if (cat.rows[0]) categoryId = cat.rows[0].id;
    }
    const id = uuid();
    await pool.query(
      'INSERT INTO canvases (id, name, description, owner_id, category_id) VALUES ($1,$2,$3,$4,$5)',
      [id, name, description, req.user.sub, categoryId]
    );

    const rootId = uuid();
    await pool.query(
      `INSERT INTO nodes (id, canvas_id, label, content, x, y, depth) VALUES ($1,$2,$3,'',0,0,0)`,
      [rootId, id, name]
    );
    await indexNode(rootId);

    const { rows } = await pool.query('SELECT * FROM canvases WHERE id=$1', [id]);
    res.status(201).json({ ...rows[0], root_node_id: rootId });
  } catch (e) {
    next(e);
  }
});

// Move one or more canvases into a category (category_id null = uncategorized).
router.post('/move', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    const rawIds = req.body.canvas_ids;
    const ids = Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [];
    if (!ids.length) return res.status(400).json({ error: 'canvas_ids is required' });
    const categoryId = req.body.category_id || null;

    if (categoryId) {
      const cat = await pool.query('SELECT id FROM categories WHERE id=$1 AND owner_id=$2', [
        categoryId,
        req.user.sub,
      ]);
      if (!cat.rows[0]) return res.status(404).json({ error: 'Category not found' });
    }

    // Only canvases the user owns may be categorized.
    let moved = 0;
    for (const id of ids) {
      const c = await pool.query('SELECT id FROM canvases WHERE id=$1 AND owner_id=$2', [
        id,
        req.user.sub,
      ]);
      if (!c.rows[0]) continue;
      await pool.query('UPDATE canvases SET category_id=$1, updated_at=now() WHERE id=$2', [
        categoryId,
        c.rows[0].id,
      ]);
      moved += 1;
    }
    res.json({ moved });
  } catch (e) {
    next(e);
  }
});

// Get a canvas with its full tree (nodes + cross-link edges)
router.get('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const canvas = await pool.query('SELECT * FROM canvases WHERE id=$1', [id]);
    if (!canvas.rows[0]) return res.status(404).json({ error: 'Canvas not found' });
    const canvasRow = canvas.rows[0];
    const isPublic = !canvasRow.owner_id || canvasRow.is_public;
    if (!isPublic && (!req.user || req.user.sub !== canvasRow.owner_id)) {
      return res.status(403).json({ error: 'You do not have access to this canvas' });
    }

    // Run the three independent reads in parallel so the total latency is the
    // slowest query, not the sum of all of them.
    const [nodes, edges, parentCanvases] = await Promise.all([
      // A single grouped aggregate replaces a per-node correlated subquery so
      // attachment counts are resolved in one pass instead of N index probes.
      pool.query(
        `SELECT n.id, n.canvas_id, n.parent_id, n.label, n.content, n.x, n.y, n.depth,
                n.linked_canvas_id, c2.name AS linked_canvas_name,
                COALESCE(ac.attachment_count, 0) AS attachment_count
         FROM nodes n
         LEFT JOIN canvases c2 ON c2.id = n.linked_canvas_id
         LEFT JOIN (
           SELECT node_id, count(*)::int AS attachment_count
           FROM attachments
           WHERE canvas_id = $1
           GROUP BY node_id
         ) ac ON ac.node_id = n.id
         WHERE n.canvas_id = $1`,
        [id]
      ),
      pool.query(
        `SELECT id, canvas_id, source_id, target_id, label FROM edges WHERE canvas_id=$1`,
        [id]
      ),
      // Canvases that contain a node linking to this canvas (i.e. "parent"
      // canvases this canvas is embedded in). Used for "back to parent" nav.
      pool.query(
        `SELECT DISTINCT c.id, c.name
         FROM canvases c
         JOIN nodes n ON n.canvas_id = c.id
         WHERE n.linked_canvas_id = $1
         ORDER BY c.name`,
        [id]
      ),
    ]);

    res.json({
      canvas: {
        ...canvasRow,
        is_public: isPublic,
        // The owner (or a super user, for public canvases) may edit.
        can_edit: canManageCanvas(req.user, canvasRow),
      },
      parentCanvases: parentCanvases.rows,
      nodes: nodes.rows,
      edges: edges.rows,
    });
  } catch (e) {
    next(e);
  }
});

// Rename / update canvas
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const err = await requireCanvasOwner(req.user, id);
    if (err) return res.status(err.status).json({ error: err.error });
    const fields = [];
    const values = [];
    let i = 1;
    if (req.body.name !== undefined) {
      const raw = (req.body.name || '').trim();
      const newName = raw ? await uniqueCanvasName(raw, req.user.sub, id) : raw;
      fields.push(`name=$${i++}`);
      values.push(newName);
    }
    if (req.body.description !== undefined) {
      fields.push(`description=$${i++}`);
      values.push(req.body.description);
    }
    if (req.body.is_public !== undefined) {
      fields.push(`is_public=$${i++}`);
      values.push(
        req.body.is_public === true || req.body.is_public === 'true' || req.body.is_public === 1
      );
    }
    if (req.body.is_pinned !== undefined) {
      fields.push(`is_pinned=$${i++}`);
      values.push(
        req.body.is_pinned === true || req.body.is_pinned === 'true' || req.body.is_pinned === 1
      );
    }
    if (req.body.encrypted !== undefined) {
      const encrypted = req.body.encrypted === true || req.body.encrypted === 'true' || req.body.encrypted === 1;
      fields.push(`encrypted=$${i++}`);
      values.push(encrypted);
      if (encrypted) {
        // Encrypted canvases can never be public.
        fields.push(`is_public=$${i++}`);
        values.push(false);
      }
    }
    if (fields.length) {
      fields.push('updated_at=now()');
      values.push(id);
      await pool.query(`UPDATE canvases SET ${fields.join(', ')} WHERE id=$${i}`, values);
    }
    const { rows } = await pool.query('SELECT * FROM canvases WHERE id=$1', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'Canvas not found' });
    res.json(rows[0]);
  } catch (e) {
    next(e);
  }
});

// Delete a canvas (cascade deletes nodes/edges/attachments rows)
router.delete('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const err = await requireCanvasOwner(req.user, id);
    if (err) return res.status(err.status).json({ error: err.error });
    const att = await pool.query(
      `SELECT a.storage_key
       FROM attachments a
       JOIN nodes n ON a.node_id = n.id
       WHERE n.canvas_id = $1`,
      [id]
    );
    const nodes = await pool.query('SELECT id FROM nodes WHERE canvas_id = $1', [id]);
    await pool.query('DELETE FROM canvases WHERE id=$1', [id]);
    for (const a of att.rows) {
      try {
        await storage.remove(a.storage_key);
      } catch (e) {
        // ignore cleanup errors
      }
    }
    for (const n of nodes.rows) {
      await es.removeNode(n.id);
    }
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

// Create a node inside a canvas
router.post('/:id/nodes', async (req, res, next) => {
  try {
    const canvasId = req.params.id;
    const err = await requireCanvasOwner(req.user, canvasId);
    if (err) return res.status(err.status).json({ error: err.error });
    const { label, content, parent_id, x, y } = req.body || {};

    let depth = 0;
    if (parent_id) {
      const p = await pool.query('SELECT depth FROM nodes WHERE id=$1 AND canvas_id=$2', [
        parent_id,
        canvasId,
      ]);
      if (!p.rows[0]) return res.status(404).json({ error: 'Parent node not found' });
      depth = p.rows[0].depth + 1;
    }

    const id = uuid();
    await pool.query(
      `INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        canvasId,
        parent_id || null,
        (label || 'New topic').trim() || 'New topic',
        (content || '').trim(),
        x || 0,
        y || 0,
        depth,
      ]
    );
    await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);
    await indexNode(id);

    const { rows } = await pool.query('SELECT * FROM nodes WHERE id=$1', [id]);
    res.status(201).json(rows[0]);
  } catch (e) {
    next(e);
  }
});

// Create a logical (cross-link) connection between two nodes
router.post('/:id/edges', async (req, res, next) => {
  try {
    const canvasId = req.params.id;
    const err = await requireCanvasOwner(req.user, canvasId);
    if (err) return res.status(err.status).json({ error: err.error });
    const { source_id, target_id, label } = req.body || {};
    if (!source_id || !target_id) {
      return res.status(400).json({ error: 'source_id and target_id are required' });
    }
    const id = uuid();
    await pool.query(
      `INSERT INTO edges (id, canvas_id, source_id, target_id, label) VALUES ($1,$2,$3,$4,$5)`,
      [id, canvasId, source_id, target_id, (label || '').trim()]
    );
    const { rows } = await pool.query('SELECT * FROM edges WHERE id=$1', [id]);
    res.status(201).json(rows[0]);
  } catch (e) {
    next(e);
  }
});

// Link an existing canvas into this canvas as a topic node
router.post('/:id/link', async (req, res, next) => {
  try {
    const canvasId = req.params.id;
    const err = await requireCanvasOwner(req.user, canvasId);
    if (err) return res.status(err.status).json({ error: err.error });
    const { target_canvas_id, parent_id, x, y } = req.body || {};
    if (!target_canvas_id) return res.status(400).json({ error: 'target_canvas_id is required' });
    if (target_canvas_id === canvasId) {
      return res.status(400).json({ error: 'Cannot link a canvas to itself' });
    }

    const target = await pool.query('SELECT id, name FROM canvases WHERE id=$1', [target_canvas_id]);
    if (!target.rows[0]) return res.status(404).json({ error: 'Target canvas not found' });

    let depth = 0;
    if (parent_id) {
      const p = await pool.query('SELECT depth FROM nodes WHERE id=$1 AND canvas_id=$2', [
        parent_id,
        canvasId,
      ]);
      if (!p.rows[0]) return res.status(404).json({ error: 'Parent node not found' });
      depth = p.rows[0].depth + 1;
    }

    const id = uuid();
    await pool.query(
      `INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth, linked_canvas_id)
       VALUES ($1,$2,$3,$4,'',$5,$6,$7,$8)`,
      [id, canvasId, parent_id || null, target.rows[0].name, x || 0, y || 0, depth, target_canvas_id]
    );
    await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);
    await indexNode(id);

    const { rows } = await pool.query(
      `SELECT n.*, c.name AS linked_canvas_name
       FROM nodes n LEFT JOIN canvases c ON c.id = n.linked_canvas_id
       WHERE n.id = $1`,
      [id]
    );
    res.status(201).json(rows[0]);
  } catch (e) {
    next(e);
  }
});

// Import an existing canvas's whole tree into this canvas (deep copy).
// When parent_id is provided the source's root topics become children of that
// node; otherwise they are added as new root topics. The source is untouched.
router.post('/:id/import', async (req, res, next) => {
  try {
    const canvasId = req.params.id;
    const err = await requireCanvasOwner(req.user, canvasId);
    if (err) return res.status(err.status).json({ error: err.error });

    const { source_canvas_id, parent_id } = req.body || {};
    if (!source_canvas_id) return res.status(400).json({ error: 'source_canvas_id is required' });
    if (source_canvas_id === canvasId) {
      return res.status(400).json({ error: 'Cannot import a canvas into itself' });
    }

    const readErr = await requireCanvasRead(req.user, source_canvas_id);
    if (readErr) return res.status(readErr.status).json({ error: readErr.error });

    let parent = null;
    if (parent_id) {
      const p = await pool.query('SELECT id, x, y, depth FROM nodes WHERE id=$1 AND canvas_id=$2', [
        parent_id,
        canvasId,
      ]);
      if (!p.rows[0]) return res.status(404).json({ error: 'Parent node not found' });
      parent = p.rows[0];
    }

    // Source nodes ordered so parents exist before their children.
    const srcNodes = await pool.query(
      'SELECT * FROM nodes WHERE canvas_id=$1 ORDER BY depth ASC, y ASC, x ASC',
      [source_canvas_id]
    );
    if (!srcNodes.rows.length) {
      return res.status(400).json({ error: 'The source canvas has no topics to import' });
    }

    // Rebuild the source tree structure and compute a clean left-to-right layout.
    const byId = new Map(srcNodes.rows.map((n) => [n.id, n]));
    const children = new Map();
    const roots = [];
    for (const n of srcNodes.rows) {
      if (n.parent_id && byId.has(n.parent_id)) {
        if (!children.has(n.parent_id)) children.set(n.parent_id, []);
        children.get(n.parent_id).push(n);
      } else {
        roots.push(n);
      }
    }
    children.forEach((v) => v.sort((a, b) => a.y - b.y || a.x - b.x));
    roots.sort((a, b) => a.y - b.y || a.x - b.x);

    const flat = [];
    const walk = (node, parentIdx) => {
      const idx = flat.length;
      flat.push({ node, parentRef: parentIdx });
      for (const k of children.get(node.id) || []) walk(k, idx);
    };
    for (const r of roots) walk(r, -1);

    const pos = computePositions(flat);
    let minX = Infinity;
    let minY = Infinity;
    for (const p of pos) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
    }

    // Placement offset: to the right of the parent, or below the existing tree.
    let offsetX;
    let offsetY;
    if (parent) {
      offsetX = Number(parent.x) + 280 - minX;
      offsetY = Number(parent.y) - pos[0].y;
    } else {
      const bounds = await pool.query(
        'SELECT COALESCE(MAX(y),0)::float AS max_y FROM nodes WHERE canvas_id=$1',
        [canvasId]
      );
      offsetX = 0 - minX;
      offsetY = Number(bounds.rows[0].max_y) + 160 - minY;
    }

    const idMap = new Map();
    let imported = 0;
    for (let i = 0; i < flat.length; i++) {
      const n = flat[i].node;
      const newId = uuid();
      idMap.set(n.id, newId);
      const isSourceRoot = !n.parent_id || !byId.has(n.parent_id);
      const newParentId = isSourceRoot ? parent_id || null : idMap.get(n.parent_id) || null;
      // A link pointing back at this canvas would become a self-reference; drop it.
      const linkedId = n.linked_canvas_id === canvasId ? null : n.linked_canvas_id || null;
      await pool.query(
        `INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth, metadata, linked_canvas_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          newId,
          canvasId,
          newParentId,
          n.label,
          n.content || '',
          pos[i].x + offsetX,
          pos[i].y + offsetY,
          n.depth,
          n.metadata || {},
          linkedId,
        ]
      );
      imported += 1;
    }

    // Copy cross-link edges between imported nodes.
    const srcEdges = await pool.query('SELECT * FROM edges WHERE canvas_id=$1', [source_canvas_id]);
    for (const e of srcEdges.rows) {
      const s = idMap.get(e.source_id);
      const t = idMap.get(e.target_id);
      if (s && t) {
        await pool.query(
          'INSERT INTO edges (id, canvas_id, source_id, target_id, label) VALUES ($1,$2,$3,$4,$5)',
          [uuid(), canvasId, s, t, e.label || '']
        );
      }
    }

    // Copy attachments (note screenshots) to the imported nodes.
    const srcIds = srcNodes.rows.map((r) => r.id);
    if (srcIds.length) {
      const atts = await pool.query('SELECT * FROM attachments WHERE node_id = ANY($1::uuid[])', [
        srcIds,
      ]);
      for (const a of atts.rows) {
        const newNodeId = idMap.get(a.node_id);
        if (!newNodeId) continue;
        const newAttId = uuid();
        const ext = (a.storage_key.split('.').pop() || 'png').slice(0, 8);
        const newKey = `${canvasId}/${newNodeId}/${newAttId}.${ext}`;
        try {
          const buf = await storage.getBuffer(a.storage_key);
          await storage.put(newKey, buf, a.mime_type);
          await pool.query(
            `INSERT INTO attachments (id, node_id, canvas_id, storage_key, original_filename, mime_type, size_bytes, extracted_text, status, applied_action)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
              newAttId,
              newNodeId,
              canvasId,
              newKey,
              a.original_filename,
              a.mime_type,
              a.size_bytes,
              a.extracted_text,
              a.status,
              a.applied_action,
            ]
          );
        } catch (err) {
          console.warn('[import] failed to copy attachment', a.id, err.message);
        }
      }
    }

    await recomputeDepths(canvasId);
    await pool.query('UPDATE canvases SET updated_at=now() WHERE id=$1', [canvasId]);

    // Re-index the imported nodes so search picks them up.
    for (const newId of idMap.values()) {
      await indexNode(newId);
    }

    res.status(201).json({ imported_count: imported, parent_id: parent_id || null });
  } catch (e) {
    next(e);
  }
});


// List chat history for a canvas (the top-level "Ask AI" panel).
router.get('/:id/chats', async (req, res, next) => {
  try {
    const err = await requireCanvasOwner(req.user, req.params.id);
    if (err) return res.status(err.status).json({ error: err.error });
    const { rows } = await pool.query(
      `SELECT id, canvas_id, question, answer, author, created_at
       FROM canvas_chats WHERE canvas_id = $1 ORDER BY created_at DESC`,
      [req.params.id]
    );
    res.json(rows);
  } catch (e) {
    next(e);
  }
});

// Fork a public canvas into the current user's account (deep copy).
router.post('/:id/fork', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Authentication required to fork a canvas' });
    const { id } = req.params;
    const src = await pool.query('SELECT * FROM canvases WHERE id=$1', [id]);
    if (!src.rows[0]) return res.status(404).json({ error: 'Canvas not found' });
    const srcCanvas = src.rows[0];
    if (srcCanvas.owner_id && srcCanvas.owner_id !== req.user.sub && !srcCanvas.is_public) {
      return res.status(403).json({ error: 'You can only fork public canvases' });
    }

    const newId = uuid();
    const forkName = await uniqueCanvasName(`${srcCanvas.name} (fork)`, req.user.sub);
    await pool.query('INSERT INTO canvases (id, name, description, owner_id) VALUES ($1,$2,$3,$4)', [
      newId,
      forkName,
      srcCanvas.description || '',
      req.user.sub,
    ]);

    // Copy nodes (ordered so parents exist before their children).
    const nodes = await pool.query('SELECT * FROM nodes WHERE canvas_id=$1 ORDER BY depth ASC, y ASC', [id]);
    const idMap = new Map();
    for (const n of nodes.rows) {
      const newNodeId = uuid();
      idMap.set(n.id, newNodeId);
      const newParentId = n.parent_id && idMap.has(n.parent_id) ? idMap.get(n.parent_id) : null;
      await pool.query(
        `INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth, metadata, linked_canvas_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [newNodeId, newId, newParentId, n.label, n.content || '', n.x, n.y, n.depth, n.metadata || {}, n.linked_canvas_id || null]
      );
      await indexNode(newNodeId);
    }

    // Copy cross-link edges.
    const edges = await pool.query('SELECT * FROM edges WHERE canvas_id=$1', [id]);
    for (const e of edges.rows) {
      const s = idMap.get(e.source_id);
      const t = idMap.get(e.target_id);
      if (s && t) {
        await pool.query(
          'INSERT INTO edges (id, canvas_id, source_id, target_id, label) VALUES ($1,$2,$3,$4,$5)',
          [uuid(), newId, s, t, e.label || '']
        );
      }
    }

    res.status(201).json({ canvas_id: newId, name: forkName });
  } catch (e) {
    next(e);
  }
});

// Sync a canvas to the provided full node/edge state (used for offline edits).
// New records keep their client-generated UUIDs so parent/edge references stay intact.
router.post('/:id/sync', async (req, res, next) => {
  try {
    const err = await requireCanvasOwner(req.user, req.params.id);
    if (err) return res.status(err.status).json({ error: err.error });
    const canvasId = req.params.id;
    const nodes = Array.isArray(req.body.nodes) ? req.body.nodes : [];
    const edges = Array.isArray(req.body.edges) ? req.body.edges : [];
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const nodeIds = [];
    const sorted = nodes.slice().sort((a, b) => ((a.depth || 0) - (b.depth || 0)));
    for (const n of sorted) {
      const id = n.id && UUID_RE.test(String(n.id)) ? n.id : uuid();
      nodeIds.push(id);
      await pool.query(
        `INSERT INTO nodes (id, canvas_id, parent_id, label, content, x, y, depth, linked_canvas_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET
           canvas_id = EXCLUDED.canvas_id,
           parent_id = EXCLUDED.parent_id,
           label = EXCLUDED.label,
           content = EXCLUDED.content,
           x = EXCLUDED.x,
           y = EXCLUDED.y,
           depth = EXCLUDED.depth,
           linked_canvas_id = EXCLUDED.linked_canvas_id,
           updated_at = now()`,
        [id, canvasId, n.parent_id || null, (n.label || '').toString().slice(0, 300), (n.content || '').toString(), Number(n.x) || 0, Number(n.y) || 0, Number(n.depth) || 0, n.linked_canvas_id || null]
      );
      try { await indexNode(id); } catch (e) { /* Elasticsearch is optional */ }
    }

    if (nodeIds.length) {
      await pool.query('DELETE FROM nodes WHERE canvas_id = $1 AND NOT (id = ANY($2::uuid[]))', [canvasId, nodeIds]);
    } else {
      await pool.query('DELETE FROM nodes WHERE canvas_id = $1', [canvasId]);
    }

    const edgeIds = [];
    for (const e of edges) {
      const id = e.id && UUID_RE.test(String(e.id)) ? e.id : uuid();
      edgeIds.push(id);
      await pool.query(
        `INSERT INTO edges (id, canvas_id, source_id, target_id, label)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET
           canvas_id = EXCLUDED.canvas_id,
           source_id = EXCLUDED.source_id,
           target_id = EXCLUDED.target_id,
           label = EXCLUDED.label`,
        [id, canvasId, e.source_id, e.target_id, e.label || '']
      );
    }

    if (edgeIds.length) {
      await pool.query('DELETE FROM edges WHERE canvas_id = $1 AND NOT (id = ANY($2::uuid[]))', [canvasId, edgeIds]);
    } else {
      await pool.query('DELETE FROM edges WHERE canvas_id = $1', [canvasId]);
    }

    await pool.query('UPDATE canvases SET updated_at = now() WHERE id = $1', [canvasId]);

    res.json({ synced: true, nodes: nodeIds.length, edges: edgeIds.length });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
