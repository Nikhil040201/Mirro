const API_BASE = '/api';

export async function createEvalSession() {
  const res = await fetch(`${API_BASE}/eval/session`, { method: 'POST' });
  if (!res.ok) throw new Error('Failed to create eval session');
  return res.json();
}

export async function fetchObjects(boardId, token) {
  const res = await fetch(`${API_BASE}/boards/${boardId}/objects`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error('Failed to fetch objects');
  return res.json();
}

export async function createObjectApi(boardId, token, payload) {
  const res = await fetch(`${API_BASE}/boards/${boardId}/objects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to create object');
  return res.json();
}

export async function patchObjectApi(boardId, objectId, token, payload) {
  const res = await fetch(`${API_BASE}/boards/${boardId}/objects/${objectId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to update object');
  return res.json();
}

export async function triggerAiAction(boardId, token, action, payload) {
  const res = await fetch(`${API_BASE}/boards/${boardId}/ai`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ action, payload }),
  });
  if (!res.ok) throw new Error('Failed to trigger AI action');
  return res.json();
}