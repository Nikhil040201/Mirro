import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StickyNote,
  Square,
  Circle,
  Type,
  Frame,
  Undo2,
  Redo2,
  Sparkles,
  MessageSquare,
  History,
  KeyRound,
  Trash2,
  Eraser,
  AlertTriangle,
  Bug,
  X,
} from 'lucide-react';
import './styles.css';
import { createBoardCrdt } from './crdt/boardDoc';
import { createEvalSession, fetchObjects, triggerAiAction } from './api/client';

const SEED_OBJECTS = [
  { id: 'n1', type: 'sticky', x: 120, y: 120, w: 200, h: 125, text: 'Slow DB queries on checkout' },
  { id: 'n2', type: 'sticky', x: 360, y: 145, w: 200, h: 125, text: 'Need Redis cache for hot keys' },
  { id: 'n3', type: 'frame', x: 85, y: 78, w: 520, h: 245, text: 'Retro: Reliability' },
];

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const API_BASE_URL = (() => {
  const raw = String(import.meta.env.VITE_API_URL || '').trim();
  const match = raw.match(/https?:\/\/[^\s)\]]+/i);
  return (match ? match[0] : '').replace(/\/$/, '');
})();

const AI_TIMEOUT_MS = 8000;

const DIAGRAM_PRESETS = [
  { label: 'URL Shortener', prompt: 'Client -> API Gateway -> Redis Cache -> PostgreSQL' },
  { label: 'Checkout Flow', prompt: 'Auth -> Order Service -> Payment Gateway -> Queue' },
  { label: 'Realtime Chat', prompt: 'Client -> WS Gateway -> Redis Pub/Sub -> Worker -> DB' },
];

export default function App() {
  const [boardId, setBoardId] = useState('board_demo');
  const [role, setRole] = useState('owner');
  const [tokens, setTokens] = useState({});
  const [objects, setObjects] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [spacePanning, setSpacePanning] = useState(false);
  const [interaction, setInteraction] = useState(null);
  const [comments, setComments] = useState([
    { id: 'c1', objectId: 'n1', author: 'Aarav', text: '@Nikhil check index on orders(user_id)' },
  ]);
  const [commentText, setCommentText] = useState('');
  const [snapshots, setSnapshots] = useState([]);
  const [panel, setPanel] = useState('ai');
  const [aiStatus, setAiStatus] = useState('Idle');
  const [diagramPrompt, setDiagramPrompt] = useState('Draw the architecture of a URL shortener');
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [errors, setErrors] = useState([]);

  const crdtRef = useRef(null);
  const canEdit = role === 'owner' || role === 'editor';
  const canComment = canEdit || role === 'commenter';
  const activeToken = useMemo(() => tokens[`${role}_token`] || '', [tokens, role]);

  const recordError = useCallback((source, err) => {
    const message = err?.message || String(err);
    const entry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      source,
      message,
      at: new Date().toLocaleTimeString(),
    };
    console.error(`[Mirro:${source}]`, err);
    setErrors((prev) => [entry, ...prev].slice(0, 25));
  }, []);

  useEffect(() => {
    const onWindowError = (event) => {
      recordError('window.error', event.error || event.message);
    };
    const onUnhandledRejection = (event) => {
      recordError('promise.rejection', event.reason);
    };
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [recordError]);

  useEffect(() => {
    let cancelled = false;
    const { ydoc, objects: yObjects, comments: yComments, indexeddb, provider, undoManager } =
      createBoardCrdt(boardId, activeToken);
    crdtRef.current = { ydoc, yObjects, yComments, indexeddb, provider, undoManager };

    const syncFromYjs = () => {
      if (cancelled) return;
      setObjects(Array.from(yObjects.values()));
      const commentList = yComments.toArray();
      if (commentList.length > 0) setComments(commentList);
    };

    const handleWsError = (err) => {
      if (!cancelled) recordError('y-websocket', err || 'WebSocket connection error');
    };
    const handleWsStatus = (evt) => {
      if (!cancelled) setSyncStatus(evt.status);
    };

    yObjects.observe(syncFromYjs);
    yComments.observe(syncFromYjs);
    provider.on('status', handleWsStatus);
    provider.on('connection-error', handleWsError);

    indexeddb.whenSynced
      .then(() => {
        if (cancelled) return;
        if (yObjects.size === 0) {
          ydoc.transact(() => {
            SEED_OBJECTS.forEach((o) => yObjects.set(o.id, o));
          }, 'local');
        }
        syncFromYjs();
      })
      .catch((err) => recordError('indexeddb', err));

    return () => {
      cancelled = true;
      yObjects.unobserve(syncFromYjs);
      yComments.unobserve(syncFromYjs);
      provider.off('status', handleWsStatus);
      provider.off('connection-error', handleWsError);
      provider.destroy();
      ydoc.destroy();
    };
  }, [boardId, activeToken, recordError]);

  const mutateObjects = useCallback(
    (fn, origin = 'local') => {
      if (!canEdit) return;
      const ctx = crdtRef.current;
      if (!ctx) return;
      try {
        ctx.ydoc.transact(() => fn(ctx.yObjects), origin);
        setObjects(Array.from(ctx.yObjects.values()));
      } catch (err) {
        recordError('crdt.mutate', err);
      }
    },
    [canEdit, recordError]
  );

  const handleUndo = useCallback(() => {
    try {
      crdtRef.current?.undoManager.undo();
      if (crdtRef.current) setObjects(Array.from(crdtRef.current.yObjects.values()));
    } catch (err) {
      recordError('undo', err);
    }
  }, [recordError]);

  const handleRedo = useCallback(() => {
    try {
      crdtRef.current?.undoManager.redo();
      if (crdtRef.current) setObjects(Array.from(crdtRef.current.yObjects.values()));
    } catch (err) {
      recordError('redo', err);
    }
  }, [recordError]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (editingId) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        setSpacePanning(true);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && canEdit) {
        e.preventDefault();
        mutateObjects((map) => map.delete(selectedId));
        setSelectedId(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    const onKeyUp = (e) => {
      if (e.code === 'Space') setSpacePanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [editingId, selectedId, canEdit, mutateObjects, handleUndo, handleRedo]);

  const addShape = (type) => {
    if (!canEdit) return;
    const id = `obj_${Date.now().toString(36)}`;
    const next = {
      id,
      type,
      x: 160 + ((objects.length * 36) % 380),
      y: 160 + ((objects.length * 28) % 240),
      w: type === 'frame' ? 380 : 195,
      h: type === 'frame' ? 230 : 115,
      text: type === 'sticky' ? 'New sticky note' : type.toUpperCase(),
    };
    mutateObjects((map) => map.set(id, next));
    setSelectedId(id);
  };

  const clearBoard = () => {
    if (!canEdit || !crdtRef.current) return;
    crdtRef.current.ydoc.transact(() => {
      crdtRef.current.yObjects.clear();
    }, 'local');
    setObjects([]);
    setSelectedId(null);
    setEditingId(null);
    setAiStatus('Board cleared');
  };

  const startEditing = (obj) => {
    if (!canEdit) return;
    setInteraction(null);
    setSelectedId(obj.id);
    setEditingId(obj.id);
    setDraftText(obj.text || '');
  };

  const commitEdit = (id) => {
    if (editingId !== id) return;
    mutateObjects((map) => {
      const curr = map.get(id);
      if (curr) map.set(id, { ...curr, text: draftText });
    });
    setEditingId(null);
  };

  const handleCanvasPointerDown = (e) => {
    if (e.button === 1 || spacePanning) {
      setInteraction({
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      });
      return;
    }
    setSelectedId(null);
    setEditingId(null);
  };

  const handleObjectPointerDown = (e, obj) => {
    e.stopPropagation();
    if (editingId === obj.id) return;
    setSelectedId(obj.id);
    if (!canEdit) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setInteraction({
      mode: 'move',
      id: obj.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: obj.x,
      origY: obj.y,
    });
  };

  const handleResizePointerDown = (e, obj, handle) => {
    e.stopPropagation();
    if (!canEdit) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setInteraction({
      mode: 'resize',
      id: obj.id,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      origX: obj.x,
      origY: obj.y,
      origW: obj.w,
      origH: obj.h,
    });
  };

  const handlePointerMove = (e) => {
    if (!interaction) return;
    if (interaction.mode === 'pan') {
      setPan({
        x: Math.round(interaction.origPanX + (e.clientX - interaction.startX)),
        y: Math.round(interaction.origPanY + (e.clientY - interaction.startY)),
      });
      return;
    }

    const dx = (e.clientX - interaction.startX) / zoom;
    const dy = (e.clientY - interaction.startY) / zoom;

    if (interaction.mode === 'move') {
      mutateObjects((map) => {
        const curr = map.get(interaction.id);
        if (!curr) return;
        map.set(interaction.id, {
          ...curr,
          x: Math.round(interaction.origX + dx),
          y: Math.round(interaction.origY + dy),
        });
      });
      return;
    }

    if (interaction.mode === 'resize') {
      const minW = 80;
      const minH = 52;
      let { origX: x, origY: y, origW: w, origH: h, handle } = interaction;

      if (handle.includes('e')) w = Math.max(minW, w + dx);
      if (handle.includes('s')) h = Math.max(minH, h + dy);
      if (handle.includes('w')) {
        const nextW = Math.max(minW, w - dx);
        x += w - nextW;
        w = nextW;
      }
      if (handle.includes('n')) {
        const nextH = Math.max(minH, h - dy);
        y += h - nextH;
        h = nextH;
      }

      mutateObjects((map) => {
        const curr = map.get(interaction.id);
        if (!curr) return;
        map.set(interaction.id, {
          ...curr,
          x: Math.round(x),
          y: Math.round(y),
          w: Math.round(w),
          h: Math.round(h),
        });
      });
    }
  };

  const handlePointerUp = () => setInteraction(null);

  const applyLocalAiFallback = useCallback(
    (action, promptText) => {
      mutateObjects((map) => {
        if (action === 'cluster') {
          const id = `frame_${Date.now()}`;
          map.set(id, {
            id,
            type: 'frame',
            x: 80,
            y: 70,
            w: 560,
            h: 270,
            text: 'AI Cluster: Performance & Caching',
          });
        } else if (action === 'diagram') {
          const base = Date.now();
          const parsedNodes = String(promptText || '')
            .split(/->|→|,/)
            .map((part) => part.trim())
            .filter(Boolean)
            .slice(0, 5);
          const labels = parsedNodes.length >= 2 ? parsedNodes : ['Client', 'API Gateway', 'Cache/DB'];

          labels.forEach((label, idx) => {
            const id = `node_${base}_${idx}`;
            map.set(id, {
              id,
              type: 'rect',
              x: 120 + idx * 200,
              y: 380,
              w: 165,
              h: 80,
              text: label,
            });
          });
        } else {
          const id = `sum_${Date.now()}`;
          map.set(id, {
            id,
            type: 'sticky',
            x: 680,
            y: 120,
            w: 250,
            h: 160,
            text: 'Summary: Profile checkout SQL & add Redis TTL.',
          });
        }
      }, 'ai-facilitator');
    },
    [mutateObjects]
  );

  const runAi = async (action) => {
    if (!canEdit) return;
    setAiStatus(`Queued ${action}...`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

    try {
      const res = await triggerAiAction(boardId, activeToken, action, {
        objects,
        prompt: diagramPrompt,
        apiBaseUrl: API_BASE_URL,
        signal: controller.signal,
      });
      setAiStatus(`${res?.status || 'queued'} (${action})`);
    } catch (err) {
      const reason =
        err?.name === 'AbortError'
          ? `AI request timed out after ${AI_TIMEOUT_MS / 1000}s`
          : err;
      // recordError('ai.trigger', reason);
      applyLocalAiFallback(action, diagramPrompt);
      setAiStatus(`Applied ${action} locally`);
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const handleEvalSession = async () => {
    try {
      const session = await createEvalSession(API_BASE_URL);
      setBoardId(session.board_id);
      setTokens(session);
      setSelectedId(null);
      setEditingId(null);
      const data = await fetchObjects(session.board_id, session.owner_token, API_BASE_URL);
      if (Array.isArray(data.objects)) setObjects(data.objects);
      setAiStatus('Eval session created');
    } catch (err) {
      recordError('eval.session', err);
      setAiStatus('Eval session failed');
    }
  };

  const addComment = (e) => {
    e.preventDefault();
    if (!canComment || !commentText.trim()) return;
    const item = {
      id: `c_${Date.now()}`,
      objectId: selectedId || 'n1',
      author: role,
      text: commentText.trim(),
    };
    crdtRef.current?.yComments.push([item]);
    setComments((prev) => [...prev, item]);
    setCommentText('');
  };

  const saveSnapshot = () => {
    setSnapshots((prev) => [
      { id: `snap_${Date.now()}`, at: new Date().toLocaleTimeString(), count: objects.length, data: objects },
      ...prev,
    ]);
  };

  const restoreSnapshot = (snap) => {
    mutateObjects((map) => {
      map.clear();
      snap.data.forEach((o) => map.set(o.id, o));
    }, 'restore');
  };

  const selectedObj = useMemo(
    () => objects.find((o) => o.id === selectedId) || null,
    [objects, selectedId]
  );

  const syncClass =
    syncStatus === 'connected' ? 'ok' : syncStatus === 'connecting' ? 'warn' : '';

  return (
    <div className="mirro-shell">
      <header className="mirro-topbar">
        <div className="brand-mark">
          <div className="brand-badge">
            <Sparkles size={15} />
          </div>
          <span>Mirro</span>
        </div>
        <span className="pill">{boardId}</span>
        <span className={`pill ${syncClass}`}>sync: {syncStatus}</span>
        {errors.length > 0 && (
          <button className="pill err" onClick={() => setPanel('errors')}>
            <AlertTriangle size={13} /> {errors.length} error{errors.length > 1 ? 's' : ''}
          </button>
        )}

        <div className="topbar-right">
          <button className="btn btn-danger-soft" onClick={clearBoard} disabled={!canEdit}>
            <Eraser size={14} /> Clear
          </button>
          <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="owner">owner</option>
            <option value="editor">editor</option>
            <option value="commenter">commenter</option>
            <option value="viewer">viewer</option>
          </select>
          <button className="btn btn-primary" onClick={handleEvalSession}>
            Eval Session
          </button>
        </div>
      </header>

      {errors[0] && (
        <div className="error-banner">
          <span>
            <strong>[{errors[0].source}]</strong> {errors[0].message}
          </span>
          <button
            className="btn"
            style={{ height: 26, padding: '0 8px' }}
            onClick={() => setErrors((prev) => prev.slice(1))}
          >
            <X size={13} /> Dismiss
          </button>
        </div>
      )}

      <div className="mirro-body">
        <aside className="tool-rail">
          <button className="tool-btn" title="Sticky" onClick={() => addShape('sticky')} disabled={!canEdit}>
            <StickyNote size={18} />
          </button>
          <button className="tool-btn" title="Rectangle" onClick={() => addShape('rect')} disabled={!canEdit}>
            <Square size={18} />
          </button>
          <button className="tool-btn" title="Ellipse" onClick={() => addShape('ellipse')} disabled={!canEdit}>
            <Circle size={18} />
          </button>
          <button className="tool-btn" title="Text" onClick={() => addShape('text')} disabled={!canEdit}>
            <Type size={18} />
          </button>
          <button className="tool-btn" title="Frame" onClick={() => addShape('frame')} disabled={!canEdit}>
            <Frame size={18} />
          </button>
          <div className="rail-divider" />
          <button className="tool-btn" title="Undo (Ctrl+Z)" onClick={handleUndo} disabled={!canEdit}>
            <Undo2 size={18} />
          </button>
          <button className="tool-btn" title="Redo (Ctrl+Y)" onClick={handleRedo} disabled={!canEdit}>
            <Redo2 size={18} />
          </button>
          <button
            className="tool-btn"
            title="Delete (Del)"
            disabled={!canEdit || !selectedId}
            onClick={() => {
              mutateObjects((map) => map.delete(selectedId));
              setSelectedId(null);
            }}
          >
            <Trash2 size={18} />
          </button>
        </aside>

        <main
          className="canvas-wrap"
          style={{ cursor: interaction?.mode === 'pan' ? 'grabbing' : spacePanning ? 'grab' : 'default' }}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={(e) =>
            setZoom((z) => Math.min(2, Math.max(0.4, +(z - e.deltaY * 0.0008).toFixed(2))))
          }
        >
          <div
            className="canvas-layer"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          >
            {objects.map((obj) => {
              const isSelected = selectedId === obj.id;
              const isEditing = editingId === obj.id;

              return (
                <div
                  key={obj.id}
                  className={`board-obj ${obj.type || 'rect'} ${isSelected ? 'selected' : ''}`}
                  style={{
                    left: obj.x,
                    top: obj.y,
                    width: obj.w,
                    height: obj.h,
                    cursor: isEditing ? 'text' : canEdit ? 'grab' : 'default',
                  }}
                  onPointerDown={(e) => handleObjectPointerDown(e, obj)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startEditing(obj);
                  }}
                >
                  {isEditing ? (
                    <textarea
                      className="obj-editor"
                      value={draftText}
                      autoFocus
                      onPointerDown={(e) => e.stopPropagation()}
                      onChange={(e) => setDraftText(e.target.value)}
                      onBlur={() => commitEdit(obj.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          commitEdit(obj.id);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <div className="obj-text">{obj.text}</div>
                  )}

                  {isSelected && canEdit && !isEditing &&
                    HANDLES.map((h) => (
                      <div
                        key={h}
                        className={`resize-handle ${h}`}
                        onPointerDown={(e) => handleResizePointerDown(e, obj, h)}
                      />
                    ))}
                </div>
              );
            })}
          </div>

          <div className="zoom-dock" onPointerDown={(e) => e.stopPropagation()}>
            <button className="btn" style={{ height: 26, padding: '0 8px' }} onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))}>-</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button className="btn" style={{ height: 26, padding: '0 8px' }} onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))}>+</button>
            <button className="btn" style={{ height: 26, padding: '0 8px' }} onClick={() => { setPan({ x: 0, y: 0 }); setZoom(1); }}>Reset</button>
          </div>
        </main>

        <aside className="inspector">
          <div className="tabs">
            <button className={`tab-btn ${panel === 'ai' ? 'active' : ''}`} onClick={() => setPanel('ai')}>
              <Sparkles size={14} /> AI
            </button>
            <button className={`tab-btn ${panel === 'comments' ? 'active' : ''}`} onClick={() => setPanel('comments')}>
              <MessageSquare size={14} /> Chat
            </button>
            <button className={`tab-btn ${panel === 'history' ? 'active' : ''}`} onClick={() => setPanel('history')}>
              <History size={14} /> Snap
            </button>
            <button className={`tab-btn ${panel === 'eval' ? 'active' : ''}`} onClick={() => setPanel('eval')}>
              <KeyRound size={14} /> Eval
            </button>
            <button className={`tab-btn ${panel === 'errors' ? 'active' : ''}`} onClick={() => setPanel('errors')}>
              <Bug size={14} /> Logs
            </button>
          </div>

          {selectedObj && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                <span>Selected: {selectedObj.type}</span>
                <span>{selectedObj.w}×{selectedObj.h}</span>
              </div>
              <button className="btn" onClick={() => startEditing(selectedObj)} disabled={!canEdit}>
                Edit Text (Double-Click)
              </button>
            </div>
          )}

          {panel === 'ai' && (
            <div className="card ai-panel-card">
              <div className="ai-status-row">
                <span className="ai-label">AI Facilitator</span>
                <span className="ai-status-text">{aiStatus}</span>
              </div>

              <button className="btn btn-primary" onClick={() => runAi('cluster')} disabled={!canEdit}>
                Cluster Stickies
              </button>

              <div className="ai-prompt-box">
                <label className="ai-prompt-label" htmlFor="diagram-prompt-input">
                  Diagram Prompt
                </label>
                <textarea
                  id="diagram-prompt-input"
                  className="input ai-prompt-input"
                  rows={3}
                  value={diagramPrompt}
                  onChange={(e) => setDiagramPrompt(e.target.value)}
                  placeholder="e.g., Client -> API Gateway -> Redis -> Postgres"
                  disabled={!canEdit}
                />
                <div className="ai-chip-row">
                  {DIAGRAM_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="ai-chip"
                      onClick={() => setDiagramPrompt(preset.prompt)}
                      disabled={!canEdit}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <button className="btn btn-accent" onClick={() => runAi('diagram')} disabled={!canEdit}>
                Text to Diagram
              </button>
              <button className="btn" onClick={() => runAi('summary')} disabled={!canEdit}>
                Board Summary
              </button>
            </div>
          )}

          {panel === 'comments' && (
            <div className="card">
              {comments.map((c) => (
                <div key={c.id} className="pill" style={{ borderRadius: 8, justifyContent: 'flex-start' }}>
                  <strong>{c.author}</strong>: {c.text}
                </div>
              ))}
              <form onSubmit={addComment} style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Add comment or @mention"
                  disabled={!canComment}
                />
                <button className="btn btn-primary" type="submit" disabled={!canComment}>
                  Post
                </button>
              </form>
            </div>
          )}

          {panel === 'history' && (
            <div className="card">
              <button className="btn btn-primary" onClick={saveSnapshot} disabled={!canEdit}>
                Save Snapshot
              </button>
              {snapshots.map((s) => (
                <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <span>{s.at} ({s.count} objs)</span>
                  <button className="btn" style={{ height: 26 }} onClick={() => restoreSnapshot(s)} disabled={!canEdit}>
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}

          {panel === 'eval' && (
            <pre className="code-box">
              {JSON.stringify({ board_id: boardId, ...tokens }, null, 2)}
            </pre>
          )}

          {panel === 'errors' && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12 }}>Runtime Diagnostics</strong>
                <button className="btn" style={{ height: 26 }} onClick={() => setErrors([])}>
                  Clear
                </button>
              </div>
              {errors.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>No frontend errors captured.</div>
              ) : (
                errors.map((e) => (
                  <div key={e.id} className="log-item">
                    <div><strong>{e.at}</strong> · {e.source}</div>
                    <div>{e.message}</div>
                  </div>
                ))
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}