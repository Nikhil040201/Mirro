import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import jwt from 'jsonwebtoken';
import * as Y from 'yjs';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(rootEnvPath)) {
  for (const line of fs.readFileSync(rootEnvPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-prod';
const REDIS_URL = (process.env.REDIS_URL || '').trim();
const ENABLE_EVAL_HOOKS = process.env.ENABLE_EVAL_HOOKS === 'true';

const app = express();
app.use(cors());
app.use(express.json());

const rooms = new Map();
const aiJobs = new Map();

const getDoc = (id) => {
  if (!rooms.has(id)) rooms.set(id, new Y.Doc());
  return rooms.get(id);
};

let wss = null;
const broadcastRoom = (room, payload) => {
  if (!wss) return;
  const data = JSON.stringify(payload);
  wss.clients.forEach((c) => {
    if (c.readyState === 1 && c.room === room) c.send(data);
  });
};

let aiQueue = null;
if (REDIS_URL) {
  const u = new URL(REDIS_URL);
  const isTls = REDIS_URL.startsWith('rediss://');
  const redis = new IORedis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    enableOfflineQueue: false,
    family: 4,
    keepAlive: 10000,
    connectTimeout: 15000,
    retryStrategy: (times) => Math.min(times * 1000, 10000),
    reconnectOnError: (err) => err?.code === 'ECONNRESET' || err?.message?.includes('READONLY'),
    ...(isTls ? { tls: { servername: u.hostname, minVersion: 'TLSv1.2' } } : {}),
  });
  let lastErr = '';
  redis.on('error', (err) => {
    const m = err?.code || err?.message || String(err);
    if (m !== lastErr) {
      lastErr = m;
      console.error('[server] Redis error:', m);
    }
  });
  redis.on('ready', () => {
    lastErr = '';
    console.log('[server] Redis connected');
  });
  aiQueue = new Queue('ai-facilitator', { connection: redis });
}

const getRole = (req) => {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!tok) return ENABLE_EVAL_HOOKS ? 'owner' : null;
  try {
    return jwt.verify(tok, JWT_SECRET).role || null;
  } catch {
    return null;
  }
};

const applyAi = (doc, action, result) => {
  doc.transact(() => {
    const map = doc.getMap('objects');
    if (action === 'cluster' && Array.isArray(result?.frames)) {
      result.frames.forEach((f, i) => {
        const id = `ai_frame_${Date.now()}_${i}`;
        map.set(id, {
          id,
          type: 'frame',
          x: f.x ?? 100,
          y: f.y ?? 100,
          w: f.w ?? 380,
          h: f.h ?? 220,
          text: f.title || 'Cluster',
        });
      });
    } else if (action === 'diagram' && Array.isArray(result?.nodes)) {
      result.nodes.forEach((n, i) => {
        const id = n.id || `ai_node_${Date.now()}_${i}`;
        map.set(id, {
          id,
          type: 'rect',
          x: n.x ?? 120 + i * 190,
          y: n.y ?? 360,
          w: n.w ?? 160,
          h: n.h ?? 76,
          text: n.text || 'Node',
        });
      });
    } else if (action === 'summary' && result?.summary) {
      const id = `ai_sum_${Date.now()}`;
      map.set(id, {
        id,
        type: 'sticky',
        x: 640,
        y: 120,
        w: 260,
        h: 160,
        text: result.summary,
      });
    }
  }, 'ai-facilitator');
};

app.get('/health', (_req, res) => res.json({ ok: true, redisEnabled: Boolean(REDIS_URL) }));

if (ENABLE_EVAL_HOOKS) {
  app.post('/api/eval/session', (_req, res) => {
    const board_id = `board_${Date.now()}`;
    getDoc(board_id);
    const sign = (role) => jwt.sign({ board_id, role }, JWT_SECRET, { expiresIn: '2h' });
    res.json({
      board_id,
      owner_token: sign('owner'),
      editor_token: sign('editor'),
      commenter_token: sign('commenter'),
      viewer_token: sign('viewer'),
    });
  });
}

app.get('/api/boards/:board_id/objects', (req, res) => {
  const role = getRole(req);
  if (!role) return res.status(401).json({ error: 'Unauthorized' });
  res.json({ objects: Array.from(getDoc(req.params.board_id).getMap('objects').values()) });
});

app.post('/api/boards/:board_id/objects', (req, res) => {
  const role = getRole(req);
  if (!role) return res.status(401).json({ error: 'Unauthorized' });
  if (!['owner', 'editor'].includes(role)) return res.status(403).json({ error: 'Forbidden' });
  const doc = getDoc(req.params.board_id);
  const id = `obj_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  doc.transact(() => doc.getMap('objects').set(id, { id, ...req.body }), 'api-eval');
  res.status(201).json({ id });
});

app.patch('/api/boards/:board_id/objects/:id', (req, res) => {
  const role = getRole(req);
  if (!role) return res.status(401).json({ error: 'Unauthorized' });
  if (!['owner', 'editor'].includes(role)) return res.status(403).json({ error: 'Forbidden' });
  const doc = getDoc(req.params.board_id);
  const map = doc.getMap('objects');
  const existing = map.get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  doc.transact(() => map.set(req.params.id, { ...existing, ...req.body }), 'api-patch');
  res.json({ ok: true });
});

app.post('/api/boards/:board_id/ai', async (req, res) => {
  const role = getRole(req);
  if (!role) return res.status(401).json({ error: 'Unauthorized' });
  if (!['owner', 'editor'].includes(role)) return res.status(403).json({ error: 'Forbidden' });
  const { action, payload } = req.body || {};
  const boardId = req.params.board_id;

  if (aiQueue) {
    try {
      const job = await aiQueue.add('facilitate', { board_id: boardId, action, payload });
      const jobId = String(job.id);
      aiJobs.set(jobId, { jobId, boardId, action, status: 'queued', objects: [] });
      return res.status(202).json({ jobId, status: 'queued' });
    } catch (err) {
      console.error('[server] Queue add failed:', err?.code || err?.message);
    }
  }

  const fallback =
    action === 'diagram'
      ? {
          nodes: [
            { id: 'u1', text: 'Client', x: 100, y: 360, w: 150, h: 72 },
            { id: 'u2', text: 'API Service', x: 300, y: 360, w: 150, h: 72 },
          ],
        }
      : action === 'cluster'
        ? { frames: [{ title: 'Clustered Notes', x: 90, y: 80, w: 480, h: 240 }] }
        : { summary: 'Summary: review bottlenecks, cache hot reads.' };

  const doc = getDoc(boardId);
  applyAi(doc, action, fallback);
  const objects = Array.from(doc.getMap('objects').values());
  const jobId = `local_${Date.now()}`;
  aiJobs.set(jobId, { jobId, boardId, action, status: 'completed', objects });
  broadcastRoom(boardId, { type: 'ai_done', jobId, action, objects });
  res.status(202).json({ jobId, status: 'applied-local', objects });
});

app.get('/api/boards/:board_id/ai/jobs/:job_id', (req, res) => {
  const role = getRole(req);
  if (!role) return res.status(401).json({ error: 'Unauthorized' });
  const job = aiJobs.get(String(req.params.job_id));
  if (!job) return res.status(404).json({ status: 'pending', objects: [] });
  res.json(job);
});

app.post('/api/internal/boards/:board_id/ai-apply', (req, res) => {
  const boardId = req.params.board_id;
  const { jobId, action, result } = req.body || {};
  const doc = getDoc(boardId);
  applyAi(doc, action, result);

  const objects = Array.from(doc.getMap('objects').values());
  if (jobId !== undefined && jobId !== null) {
    const key = String(jobId);
    aiJobs.set(key, { jobId: key, boardId, action, status: 'completed', objects });
  }
  broadcastRoom(boardId, { type: 'ai_done', jobId, action, objects });
  res.json({ ok: true, count: objects.length });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] Listening on port ${PORT} (redis=${REDIS_URL ? 'on' : 'off'})`);
  if (!process.env.SERVER_URL) {
    process.env.SERVER_URL = `http://127.0.0.1:${PORT}`;
  }
  if (process.env.RUN_WORKER !== 'false') {
    import('../../worker/src/index.js').catch((err) => {
      console.error('[server] Failed to start embedded worker:', err);
    });
  }
});

server.on('clientError', (err, socket) => {
  if (err?.code !== 'ECONNRESET' && socket?.writable) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  }
});

wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (!url.pathname.startsWith('/ws')) {
    socket.destroy();
    return;
  }
  const room = url.searchParams.get('room') || url.pathname.split('/').filter(Boolean)[1] || 'board_demo';
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.room = room;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.on('error', (err) => {
    if (err?.code !== 'ECONNRESET') {
      console.error('[ws] client error:', err?.code || err?.message || err);
    }
  });
  ws.on('message', (msg) => {
    wss.clients.forEach((c) => {
      if (c !== ws && c.readyState === 1 && c.room === ws.room) c.send(msg);
    });
  });
});