import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'bullmq';
import { GoogleGenAI } from '@google/genai';
import IORedis from 'ioredis';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(rootEnvPath)) {
  const lines = fs.readFileSync(rootEnvPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const REDIS_URL = (process.env.REDIS_URL || '').trim();
console.log('[redis-host]', REDIS_URL ? new URL(REDIS_URL).hostname : 'none');
const SERVER_URL = process.env.SERVER_URL || `http://127.0.0.1:${process.env.PORT || 4000}`;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();

if (!REDIS_URL) {
  console.log('[worker] No REDIS_URL set — idle in no-Docker local mode.');
  setInterval(() => {}, 1 << 30);
} else {
  const redisUrlObj = new URL(REDIS_URL);
  const isTls = REDIS_URL.startsWith('rediss://');

  const connection = new IORedis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    enableOfflineQueue: true,
    family: 4,
    keepAlive: 10000,
    connectTimeout: 15000,
    retryStrategy(times) {
      return Math.min(times * 1000, 10000);
    },
    reconnectOnError(err) {
      return err?.code === 'ECONNRESET' || err?.message?.includes('READONLY');
    },
    ...(isTls
      ? {
          tls: {
            servername: redisUrlObj.hostname,
            minVersion: 'TLSv1.2',
          },
        }
      : {}),
  });

  const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

  const worker = new Worker(
    'ai-facilitator',
    async (job) => {
      const { board_id, action, payload } = job.data || {};
      let result = {};

      if (ai) {
        const prompt =
          action === 'cluster'
            ? `Group these notes into frames JSON {"frames":[{"title":"","x":100,"y":100,"w":380,"h":220}]}: ${JSON.stringify(payload?.objects || [])}`
            : action === 'diagram'
              ? `Return diagram JSON {"nodes":[{"id":"","text":"","x":120,"y":360,"w":160,"h":76}]} for: ${payload?.prompt || 'URL shortener'}`
              : `Return summary JSON {"summary":"..."} for: ${JSON.stringify(payload?.objects || [])}`;

        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: prompt,
          config: { responseMimeType: 'application/json' },
        });
        result = JSON.parse(response.text || '{}');
      } else {
        result =
          action === 'diagram'
            ? {
                nodes: [
                  { id: 'u1', text: 'Client', x: 100, y: 360, w: 150, h: 72 },
                  { id: 'u2', text: 'API Service', x: 300, y: 360, w: 150, h: 72 },
                  { id: 'u3', text: 'KV Store', x: 500, y: 360, w: 150, h: 72 },
                ],
              }
            : { summary: 'Action items: profile DB, add Redis cache, verify latency.' };
      }

      const res = await fetch(`${SERVER_URL}/api/internal/boards/${board_id}/ai-apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id, action, result }),
      });
      if (!res.ok) {
        throw new Error(`ai-apply failed with HTTP ${res.status}`);
      }
    },
    {
      connection,
      drainDelay: 5,
      stalledInterval: 30000,
      lockDuration: 30000,
    }
  );

  let lastErr = '';
  const logConnErr = (prefix, err) => {
    const code = err?.code || err?.message || String(err);
    if (code === 'ECONNRESET') return;
    if (code !== lastErr) {
      lastErr = code;
      console.error(`${prefix} error:`, code);
    }
  };

  connection.on('error', (err) => logConnErr('[worker] Redis', err));
  worker.on('error', (err) => logConnErr('[worker] Worker', err));
  worker.on('active', (job) => console.log(`[worker] Started job ${job.id} (${job.data?.action})`));
  worker.on('completed', (job) => console.log(`[worker] Completed job ${job.id}`));
  worker.on('failed', (job, err) => console.error(`[worker] Failed job ${job?.id}:`, err?.message || err));
  connection.on('ready', () => {
    lastErr = '';
    console.log('[worker] Redis ready');
  });

  console.log('[worker] Listening on queue: ai-facilitator');
}