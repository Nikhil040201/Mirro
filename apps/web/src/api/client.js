function resolveBaseUrl(overrideBase) {
  const raw = String(overrideBase || import.meta.env.VITE_API_URL || '').trim();
  const match = raw.match(/https?:\/\/[^\s)\]]+/i);
  return (match ? match[0] : '').replace(/\/$/, '');
}

function buildUrl(path, overrideBase) {
  const base = resolveBaseUrl(overrideBase);
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
}

export async function triggerAiAction(boardId, token, action, payload = {}) {
  const { apiBaseUrl, signal, ...bodyPayload } = payload;
  const res = await fetch(buildUrl(`/api/boards/${boardId}/ai`, apiBaseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ action, payload: bodyPayload }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Failed to trigger AI action (${res.status})`);
  }
  return res.json();
}

export async function fetchAiJob(boardId, jobId, token, apiBaseUrl, signal) {
  const res = await fetch(buildUrl(`/api/boards/${boardId}/ai/jobs/${jobId}`, apiBaseUrl), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch AI job (${res.status})`);
  }
  return res.json();
}

export async function createEvalSession(apiBaseUrl, signal) {
  const res = await fetch(buildUrl('/api/eval/session', apiBaseUrl), {
    method: 'POST',
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to create eval session (${res.status})`);
  }
  return res.json();
}

export async function fetchObjects(boardId, token, apiBaseUrl, signal) {
  const res = await fetch(buildUrl(`/api/boards/${boardId}/objects`, apiBaseUrl), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch objects (${res.status})`);
  }
  return res.json();
}