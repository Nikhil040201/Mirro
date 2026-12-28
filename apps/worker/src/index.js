import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'bullmq';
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

const REDIS_URL = (process.env.REDIS_URL || '').trim();
const SERVER_URL = (process.env.SERVER_URL || `http://127.0.0.1:${process.env.PORT || 10000}`).replace(/\/$/, '');

function buildAiResult(action, payload = {}) {
  const prompt = String(payload?.prompt || '').trim();
  const objects = Array.isArray(payload?.objects) ? payload.objects : [];

  if (action === 'cluster') {
    const titles = objects.length
      ? Array.from(new Set(objects.map((o) => String(o?.text || '').trim()).filter(Boolean))).slice(0, 3)
      : ['Key Themes'];
    return {
      frames: titles.map((title, idx) => ({
        title: title.slice(0, 36),
        x: 90 + idx * 410,
        y: 80,
        w: 380,
        h: 220,
      })),
    };
  }

  if (action === 'diagram') {
    const labels = prompt
      ? prompt.split(/,|->|→|then|\n/i).map((s) => s.trim()).filter(Boolean).slice(0, 5)
      : ['Client', 'API Service', 'Queue / Worker', 'Canvas'];
    return {
      nodes: labels.map((text, idx) => ({
        id: `ai_node_${Date.now()}_${idx}`,
        text,
        x: 100 + idx * 200,
        y: 360,
        w: 165,
        h: 76,
      })),
    };
  }

  const count = objects.length;
  return {
    summary: prompt
      ? `Summary (${prompt.slice(0, 80)}): ${count} board item(s) reviewed.`
      : `Summary: ${count} board item(s) reviewed; align owners and next steps.`,
  };
}

if (!REDIS_URL) {
  console.warn('[worker] REDIS_URL not set; worker idle.');
} else {
  const u = new URL(REDIS_URL);
  const isTls = REDIS_URL.startsWith('rediss://');
  const connection = new IORedis(REDIS_URL, {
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

  connection.on('error', (err) => {
    console.error('[worker] Redis error:', err?.code || err?.message || err);
  });

  const worker = new Worker(
    'ai-facilitator',
    async (job) => {
      const boardId = job.data?.board_id || 'board_demo';
      const action = job.data?.action || 'summary';
      const payload = job.data?.payload || {};

      console.log(`[worker] Started job ${job.id} (${action})`);
      const result = buildAiResult(action, payload);

      const res = await fetch(`${SERVER_URL}/api/internal/boards/${encodeURIComponent(boardId)}/ai-apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: String(job.id),
          action,
          result,
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`ai-apply failed (${res.status}): ${body}`);
      }

      console.log(`[worker] Completed job ${job.id}`);
      return result;
    },
    { connection, concurrency: 2 }
  );

  worker.on('failed', (job, err) => {
    console.error(`[worker] Failed job ${job?.id}:`, err?.message || err);
  });

  console.log('[worker] Listening on queue: ai-facilitator');
}