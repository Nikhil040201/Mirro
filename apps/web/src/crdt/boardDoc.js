import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { WebsocketProvider } from 'y-websocket';

export function createBoardCrdt(boardId, token) {
  const ydoc = new Y.Doc();
  const objects = ydoc.getMap('objects');
  const comments = ydoc.getArray('comments');

  const indexeddb = new IndexeddbPersistence(`mirro-${boardId}`, ydoc);

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Use VITE_WS_URL in production (Render), fall back to current host locally
  const wsUrl = (
    import.meta.env.VITE_WS_URL || `${protocol}//${window.location.host}/ws`
  ).replace(/\/$/, '');

  const params = { room: boardId };
  if (token) params.token = token;

  const provider = new WebsocketProvider(wsUrl, boardId, ydoc, { params });

  const undoManager = new Y.UndoManager(objects, {
    trackedOrigins: new Set(['local', 'ai-facilitator']),
  });

  return { ydoc, objects, comments, indexeddb, provider, undoManager };
}