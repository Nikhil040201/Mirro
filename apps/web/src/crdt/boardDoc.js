import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { WebsocketProvider } from 'y-websocket';

export function createBoardCrdt(boardId, token) {
  const ydoc = new Y.Doc();
  const objects = ydoc.getMap('objects');
  const comments = ydoc.getArray('comments');

  const indexeddb = new IndexeddbPersistence(`mirro-${boardId}`, ydoc);

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const fallbackWsUrl = `${protocol}//${window.location.host}/ws`;
  const rawWsUrl = String(import.meta.env.VITE_WS_URL || fallbackWsUrl).trim();
  const mdMatch = rawWsUrl.match(/\[[^\]]*\]\(([^)]+)\)/);

  let wsUrl = (mdMatch ? mdMatch[1] : rawWsUrl)
    .replace(/^\[|\]$/g, '')
    .replace(/\/$/, '');

  if (!/^wss?:\/\//i.test(wsUrl)) {
    wsUrl = fallbackWsUrl;
  }

  const params = { room: boardId };
  if (token) params.token = token;
console.log('[Mirro] VITE_WS_URL at build:', JSON.stringify(import.meta.env.VITE_WS_URL));
  const provider = new WebsocketProvider(wsUrl, boardId, ydoc, { params });

  const undoManager = new Y.UndoManager(objects, {
    trackedOrigins: new Set(['local', 'ai-facilitator']),
  });

  return { ydoc, objects, comments, indexeddb, provider, undoManager };
}