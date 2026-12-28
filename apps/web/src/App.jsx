import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import {
  createEvalSession,
  fetchAiJob,
  fetchObjects,
  triggerAiAction,
} from './api/client';

const API_BASE_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const WS_BASE_URL = (
  import.meta.env.VITE_WS_URL ||
  API_BASE_URL.replace(/^http/, 'ws') ||
  'ws://localhost:4000'
).replace(/\/$/, '');

function buildWsUrl(boardId) {
  const base = WS_BASE_URL.endsWith('/ws') ? WS_BASE_URL : `${WS_BASE_URL}/ws`;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}room=${encodeURIComponent(boardId)}`;
}

function getCenter(obj) {
  const w = obj?.w ?? 160;
  const h = obj?.h ?? 76;
  return {
    x: (obj?.x ?? 0) + w / 2,
    y: (obj?.y ?? 0) + h / 2,
  };
}

function applyServerObjects(crdtRef, setObjects, nextObjects) {
  if (!Array.isArray(nextObjects) || !crdtRef.current) return;
  crdtRef.current.ydoc.transact(() => {
    nextObjects.forEach((obj) => {
      if (obj?.id) crdtRef.current.yObjects.set(obj.id, obj);
    });
  }, 'ai-facilitator');
  setObjects(Array.from(crdtRef.current.yObjects.values()));
}

export default function App() {
  const [boardId, setBoardId] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('board') || 'board_demo';
  });
  const [activeToken, setActiveToken] = useState('');
  const [syncStatus, setSyncStatus] = useState('disconnected');
  const [objects, setObjects] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [tool, setTool] = useState('select'); // 'select' | 'connect'
  const [connectFromId, setConnectFromId] = useState(null);
  const [arrowMode, setArrowMode] = useState('arrow'); // 'arrow' | 'line'
  const [diagramPrompt, setDiagramPrompt] = useState('Client -> API -> Queue -> Worker');
  const [aiStatus, setAiStatus] = useState('idle');
  const [aiBusy, setAiBusy] = useState(false);
  const [logs, setLogs] = useState([]);

  const crdtRef = useRef(null);
  const providerRef = useRef(null);
  const canvasRef = useRef(null);

  const dragStateRef = useRef(null); // { type: 'move' | 'marquee', startX, startY, currentX, currentY, origins }

  const pushLog = (msg) => {
    setLogs((prev) => [`${new Date().toLocaleTimeString()} ${msg}`, ...prev.slice(0, 49)]);
  };

  const nodes = useMemo(
    () => objects.filter((o) => o && o.type !== 'connector'),
    [objects]
  );
  const connectors = useMemo(
    () => objects.filter((o) => o && o.type === 'connector'),
    [objects]
  );
  const nodeMap = useMemo(() => {
    const m = new Map();
    nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [nodes]);

  // Setup Yjs + y-websocket + ai_done listener
  useEffect(() => {
    const ydoc = new Y.Doc();
    const yObjects = ydoc.getMap('objects');
    crdtRef.current = { ydoc, yObjects };

    const syncFromYjs = () => {
      setObjects(Array.from(yObjects.values()));
    };
    yObjects.observe(syncFromYjs);

    const wsUrl = buildWsUrl(boardId);
    const provider = new WebsocketProvider(wsUrl, boardId, ydoc, { connect: true });
    providerRef.current = provider;

    const onStatus = ({ status }) => {
      setSyncStatus(status);
      pushLog(`[ws] status=${status} room=${boardId}`);
    };
    provider.on('status', onStatus);

    const rawWs = provider.ws;
    const handleWsMessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data);
        if (msg?.type === 'ai_done' && Array.isArray(msg.objects)) {
          applyServerObjects(crdtRef, setObjects, msg.objects);
          setAiStatus(`completed (${msg.action || 'ai'})`);
          pushLog(`[ai_done] applied ${msg.objects.length} objects`);
        }
      } catch {
        // Ignore binary Yjs frames
      }
    };
    rawWs?.addEventListener('message', handleWsMessage);

    // Initial REST hydration
    fetchObjects(boardId, activeToken, API_BASE_URL)
      .then((data) => {
        if (Array.isArray(data?.objects) && data.objects.length) {
          applyServerObjects(crdtRef, setObjects, data.objects);
        }
      })
      .catch(() => {});

    return () => {
      rawWs?.removeEventListener('message', handleWsMessage);
      provider.off('status', onStatus);
      provider.destroy();
      yObjects.unobserve(syncFromYjs);
      ydoc.destroy();
    };
  }, [boardId, activeToken]);

  const mutateObjects = (fn, origin = 'ui') => {
    const crdt = crdtRef.current;
    if (!crdt) return;
    crdt.ydoc.transact(() => fn(crdt.yObjects), origin);
    setObjects(Array.from(crdt.yObjects.values()));
  };

  const addSticky = (type = 'sticky') => {
    const id = `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const idx = nodes.length;
    const obj = {
      id,
      type,
      x: 90 + (idx % 4) * 210,
      y: 90 + Math.floor(idx / 4) * 140,
      w: type === 'frame' ? 360 : 170,
      h: type === 'frame' ? 220 : 84,
      text: type === 'sticky' ? `Note ${idx + 1}` : type === 'frame' ? 'Cluster' : `Node ${idx + 1}`,
    };
    mutateObjects((map) => map.set(id, obj));
    setSelectedIds([id]);
  };

  const createConnector = (fromId, toId) => {
    if (!fromId || !toId || fromId === toId) return;
    const id = `conn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    mutateObjects((map) =>
      map.set(id, {
        id,
        type: 'connector',
        fromId,
        toId,
        directed: arrowMode === 'arrow',
      })
    );
    pushLog(`[connect] ${fromId} -> ${toId} (${arrowMode})`);
  };

  const deleteSelected = () => {
    if (!selectedIds.length) return;
    const idSet = new Set(selectedIds);
    mutateObjects((map) => {
      for (const [k, v] of map.entries()) {
        if (idSet.has(k) || idSet.has(v?.fromId) || idSet.has(v?.toId)) {
          map.delete(k);
        }
      }
    });
    setSelectedIds([]);
  };

  const handleNodePointerDown = (e, node) => {
    e.stopPropagation();

    if (tool === 'connect') {
      if (!connectFromId) {
        setConnectFromId(node.id);
        setSelectedIds([node.id]);
      } else {
        createConnector(connectFromId, node.id);
        setConnectFromId(null);
      }
      return;
    }

    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    let nextSelected = selectedIds;
    if (multi) {
      nextSelected = selectedIds.includes(node.id)
        ? selectedIds.filter((id) => id !== node.id)
        : [...selectedIds, node.id];
      setSelectedIds(nextSelected);
    } else if (!selectedIds.includes(node.id)) {
      nextSelected = [node.id];
      setSelectedIds(nextSelected);
    }

    const rect = canvasRef.current?.getBoundingClientRect();
    const startX = e.clientX - (rect?.left || 0);
    const startY = e.clientY - (rect?.top || 0);

    const origins = new Map();
    nextSelected.forEach((id) => {
      const target = nodeMap.get(id);
      if (target) origins.set(id, { x: target.x ?? 0, y: target.y ?? 0 });
    });

    dragStateRef.current = {
      type: 'move',
      startX,
      startY,
      origins,
    };
  };

  const handleCanvasPointerDown = (e) => {
    if (tool === 'connect') {
      setConnectFromId(null);
      return;
    }
    const rect = canvasRef.current?.getBoundingClientRect();
    const x = e.clientX - (rect?.left || 0);
    const y = e.clientY - (rect?.top || 0);
    if (!(e.shiftKey || e.metaKey || e.ctrlKey)) {
      setSelectedIds([]);
    }
    dragStateRef.current = {
      type: 'marquee',
      startX: x,
      startY: y,
      currentX: x,
      currentY: y,
      additive: e.shiftKey || e.metaKey || e.ctrlKey,
    };
  };

  const handleCanvasPointerMove = (e) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    const x = e.clientX - (rect?.left || 0);
    const y = e.clientY - (rect?.top || 0);

    if (drag.type === 'move') {
      const dx = x - drag.startX;
      const dy = y - drag.startY;
      mutateObjects((map) => {
        drag.origins.forEach((orig, id) => {
          const existing = map.get(id);
          if (existing) {
            map.set(id, { ...existing, x: Math.round(orig.x + dx), y: Math.round(orig.y + dy) });
          }
        });
      }, 'drag');
    } else if (drag.type === 'marquee') {
      drag.currentX = x;
      drag.currentY = y;
      const minX = Math.min(drag.startX, x);
      const maxX = Math.max(drag.startX, x);
      const minY = Math.min(drag.startY, y);
      const maxY = Math.max(drag.startY, y);

      const hits = nodes
        .filter((n) => {
          const nx1 = n.x ?? 0;
          const ny1 = n.y ?? 0;
          const nx2 = nx1 + (n.w ?? 160);
          const ny2 = ny1 + (n.h ?? 76);
          return nx1 <= maxX && nx2 >= minX && ny1 <= maxY && ny2 >= minY;
        })
        .map((n) => n.id);

      setSelectedIds((prev) => (drag.additive ? Array.from(new Set([...prev, ...hits])) : hits));
    }
  };

  const handleCanvasPointerUp = () => {
    dragStateRef.current = null;
  };

  const startEvalSession = async () => {
    try {
      const s = await createEvalSession(API_BASE_URL);
      setBoardId(s.board_id);
      setActiveToken(s.owner_token || '');
      pushLog(`[eval] session=${s.board_id}`);
    } catch (err) {
      pushLog(`[eval error] ${err.message}`);
    }
  };

  const runAi = async (action) => {
    if (aiBusy) return;
    setAiBusy(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      setAiStatus(`running (${action})`);
      const selectedObjects = objects.filter((o) => selectedIds.includes(o.id));
      const res = await triggerAiAction(boardId, activeToken, action, {
        objects: selectedObjects.length ? selectedObjects : objects,
        prompt: diagramPrompt,
        apiBaseUrl: API_BASE_URL,
        signal: controller.signal,
      });

      if (Array.isArray(res?.objects) && res.objects.length) {
        applyServerObjects(crdtRef, setObjects, res.objects);
        setAiStatus(`${res.status || 'completed'} (${action})`);
        return;
      }

      if (res?.jobId) {
        setAiStatus(`queued (${action})`);
        const deadline = Date.now() + 22000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1200));
          let job;
          try {
            job = await fetchAiJob(boardId, res.jobId, activeToken, API_BASE_URL, controller.signal);
          } catch (err) {
            if (err?.message?.includes('(404)')) continue;
            throw err;
          }
          if (job?.status === 'completed') {
            applyServerObjects(crdtRef, setObjects, job.objects);
            setAiStatus(`completed (${action})`);
            return;
          }
          if (job?.status === 'failed') {
            throw new Error(job?.error || 'AI job failed');
          }
        }
      }

      const latest = await fetchObjects(boardId, activeToken, API_BASE_URL, controller.signal);
      applyServerObjects(crdtRef, setObjects, latest?.objects);
      setAiStatus(`synced (${action})`);
    } catch (err) {
      setAiStatus(`error (${action})`);
      pushLog(`[ai error] ${err.message}`);
    } finally {
      clearTimeout(timer);
      setAiBusy(false);
    }
  };

  const marquee = dragStateRef.current?.type === 'marquee' ? dragStateRef.current : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', fontFamily: 'sans-serif' }}>
      <header style={{ display: 'flex', gap: 8, padding: 10, borderBottom: '1px solid #ddd', flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>Mirro</strong>
        <span>board: <code>{boardId}</code></span>
        <span>sync: <strong>{syncStatus}</strong></span>
        <span>AI: <strong>{aiStatus}</strong></span>
        <button onClick={() => addSticky('sticky')}>+ Sticky</button>
        <button onClick={() => addSticky('rect')}>+ Node</button>
        <button onClick={() => setTool('select')} style={{ fontWeight: tool === 'select' ? 700 : 400 }}>Select</button>
        <button onClick={() => { setTool('connect'); setConnectFromId(null); }} style={{ fontWeight: tool === 'connect' ? 700 : 400 }}>
          Connect {connectFromId ? '(pick target)' : ''}
        </button>
        <select value={arrowMode} onChange={(e) => setArrowMode(e.target.value)}>
          <option value="arrow">Arrow</option>
          <option value="line">Line</option>
        </select>
        <button onClick={() => setSelectedIds(nodes.map((n) => n.id))}>Select All ({selectedIds.length})</button>
        <button onClick={deleteSelected} disabled={!selectedIds.length}>Delete Selected</button>
        <button onClick={startEvalSession}>New Eval Session</button>
      </header>

      <div style={{ display: 'flex', gap: 8, padding: 8, borderBottom: '1px solid #eee', alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          value={diagramPrompt}
          onChange={(e) => setDiagramPrompt(e.target.value)}
          placeholder="Diagram prompt..."
          style={{ flex: 1, minWidth: 220, padding: '4px 8px' }}
        />
        <button disabled={aiBusy} onClick={() => runAi('cluster')}>Cluster Stickies</button>
        <button disabled={aiBusy} onClick={() => runAi('diagram')}>Text to Diagram</button>
        <button disabled={aiBusy} onClick={() => runAi('summary')}>Summarize</button>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <div
          ref={canvasRef}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          style={{ position: 'relative', flex: 1, background: '#fafafa', overflow: 'hidden', userSelect: 'none' }}
        >
          <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
            <defs>
              <marker id="mirro-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto">
                <polygon points="0 0, 9 3, 0 6" fill="#2563eb" />
              </marker>
            </defs>
            {connectors.map((c) => {
              const a = nodeMap.get(c.fromId);
              const b = nodeMap.get(c.toId);
              if (!a || !b) return null;
              const p1 = getCenter(a);
              const p2 = getCenter(b);
              const selected = selectedIds.includes(c.id);
              return (
                <line
                  key={c.id}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={selected ? '#dc2626' : '#2563eb'}
                  strokeWidth={selected ? 3 : 2}
                  markerEnd={c.directed !== false ? 'url(#mirro-arrow)' : undefined}
                />
              );
            })}
          </svg>

          {nodes.map((n) => {
            const selected = selectedIds.includes(n.id);
            const isSource = connectFromId === n.id;
            return (
              <div
                key={n.id}
                onPointerDown={(e) => handleNodePointerDown(e, n)}
                style={{
                  position: 'absolute',
                  left: n.x ?? 100,
                  top: n.y ?? 100,
                  width: n.w ?? 160,
                  minHeight: n.h ?? 76,
                  padding: 10,
                  borderRadius: n.type === 'frame' ? 10 : 8,
                  background: n.type === 'frame' ? 'rgba(226,232,240,0.45)' : n.type === 'sticky' ? '#fef08a' : '#ffffff',
                  border: isSource ? '2px solid #16a34a' : selected ? '2px solid #2563eb' : '1px solid #94a3b8',
                  cursor: tool === 'connect' ? 'crosshair' : 'grab',
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ fontSize: 11, color: '#64748b' }}>{n.type}</div>
                <div>{n.text}</div>
              </div>
            );
          })}

          {marquee && (
            <div
              style={{
                position: 'absolute',
                left: Math.min(marquee.startX, marquee.currentX),
                top: Math.min(marquee.startY, marquee.currentY),
                width: Math.abs(marquee.currentX - marquee.startX),
                height: Math.abs(marquee.currentY - marquee.startY),
                border: '1px dashed #2563eb',
                background: 'rgba(37,99,235,0.12)',
                pointerEvents: 'none',
              }}
            />
          )}
        </div>

        <aside style={{ width: 260, borderLeft: '1px solid #ddd', padding: 10, overflowY: 'auto', fontSize: 12 }}>
          <div><strong>Selected:</strong> {selectedIds.length}</div>
          <div><strong>Connectors:</strong> {connectors.length}</div>
          <hr />
          {logs.map((l, i) => (
            <div key={i} style={{ marginBottom: 4, color: '#334155' }}>{l}</div>
          ))}
        </aside>
      </div>
    </div>
  );
}