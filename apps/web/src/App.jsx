import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StickyNote,
  Square,
  Circle,
  Type,
  Frame,
  GitBranch,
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
import { createEvalSession, fetchAiJob, fetchObjects, triggerAiAction } from './api/client';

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

const AI_TIMEOUT_MS = 25000;

const DIAGRAM_PRESETS = [
  { label: 'URL Shortener', prompt: 'Client -> API Gateway -> Redis Cache -> PostgreSQL' },
  { label: 'Checkout Flow', prompt: 'Auth -> Order Service -> Payment Gateway -> Queue' },
  { label: 'Realtime Chat', prompt: 'Client -> WS Gateway -> Redis Pub/Sub -> Worker -> DB' },
];

function getNodeCenter(obj) {
  return {
    x: (obj?.x ?? 0) + (obj?.w ?? 160) / 2,
    y: (obj?.y ?? 0) + (obj?.h ?? 80) / 2,
  };
}

function rectsOverlap(a, b, pad = 14) {
  const ax1 = (a.x ?? 0) - pad;
  const ay1 = (a.y ?? 0) - pad;
  const ax2 = (a.x ?? 0) + (a.w ?? 160) + pad;
  const ay2 = (a.y ?? 0) + (a.h ?? 80) + pad;

  const bx1 = b.x ?? 0;
  const by1 = b.y ?? 0;
  const bx2 = (b.x ?? 0) + (b.w ?? 160);
  const by2 = (b.y ?? 0) + (b.h ?? 80);

  return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
}

function getViewportBounds(canvasEl, pan, zoom, margin = 28) {
  const vw = Math.max(480, canvasEl?.clientWidth || 1000);
  const vh = Math.max(360, canvasEl?.clientHeight || 680);
  const safeZoom = zoom || 1;
  const left = (-pan.x) / safeZoom + margin;
  const top = (-pan.y) / safeZoom + margin;
  const width = Math.max(320, vw / safeZoom - margin * 2);
  const height = Math.max(240, vh / safeZoom - margin * 2);
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function findNonOverlappingInBounds(item, bounds, occupied, preferredPos = null) {
  const w = Math.min(item.w ?? 180, Math.max(120, bounds.width - 16));
  const h = Math.min(item.h ?? 90, Math.max(64, bounds.height - 16));
  const stepX = 36;
  const stepY = 36;

  const candidates = [];
  if (preferredPos) {
    candidates.push({
      x: Math.min(Math.max(preferredPos.x, bounds.left), Math.max(bounds.left, bounds.right - w)),
      y: Math.min(Math.max(preferredPos.y, bounds.top), Math.max(bounds.top, bounds.bottom - h)),
    });
  }

  for (let y = bounds.top; y <= Math.max(bounds.top, bounds.bottom - h); y += stepY) {
    for (let x = bounds.left; x <= Math.max(bounds.left, bounds.right - w); x += stepX) {
      candidates.push({ x, y });
    }
  }

  for (const cand of candidates) {
    const test = { x: cand.x, y: cand.y, w, h };
    const hit = occupied.some((box) => box.type !== 'frame' && rectsOverlap(test, box, 12));
    if (!hit) {
      return { x: Math.round(test.x), y: Math.round(test.y), w: Math.round(w), h: Math.round(h) };
    }
  }

  // Fallback: slight shift inside viewport even if dense
  const base = preferredPos || { x: bounds.left + 16, y: bounds.top + 16 };
  return {
    x: Math.round(Math.min(Math.max(base.x + 24, bounds.left), Math.max(bounds.left, bounds.right - w))),
    y: Math.round(Math.min(Math.max(base.y + 24, bounds.top), Math.max(bounds.top, bounds.bottom - h))),
    w: Math.round(w),
    h: Math.round(h),
  };
}

function placeAiBatchInViewport(incomingNodes, occupied, bounds) {
  const placedNodes = [];
  const idRemap = new Map();
  const nonFrames = incomingNodes.filter((o) => o.type !== 'frame');
  const frames = incomingNodes.filter((o) => o.type === 'frame');

  // 1. Place diagram/flow nodes as a contiguous row inside the visible viewport
  if (nonFrames.length > 1) {
    const gap = 24;
    const rawW = nonFrames[0]?.w ?? 165;
    const rawH = nonFrames[0]?.h ?? 78;
    const nodeW = Math.min(rawW, Math.max(110, Math.floor((bounds.width - gap * (nonFrames.length - 1)) / nonFrames.length)));
    const nodeH = Math.min(rawH, 92);
    const rowW = nonFrames.length * nodeW + (nonFrames.length - 1) * gap;

    const rowYOffsets = [
      bounds.bottom - nodeH - 12,
      bounds.top + 12,
      bounds.top + Math.max(12, (bounds.height - nodeH) * 0.5),
    ];

    let chosenRow = null;
    for (const ry of rowYOffsets) {
      const startX = bounds.left + Math.max(0, (bounds.width - rowW) * 0.25);
      const rowRects = nonFrames.map((_, i) => ({
        x: startX + i * (nodeW + gap),
        y: ry,
        w: nodeW,
        h: nodeH,
      }));
      const overlaps = rowRects.some((r) => occupied.some((box) => box.type !== 'frame' && rectsOverlap(r, box, 10)));
      if (!overlaps) {
        chosenRow = rowRects;
        break;
      }
    }

    if (chosenRow) {
      nonFrames.forEach((node, i) => {
        const placed = {
          ...node,
          x: Math.round(chosenRow[i].x),
          y: Math.round(chosenRow[i].y),
          w: nodeW,
          h: nodeH,
        };
        placedNodes.push(placed);
        occupied.push(placed);
        idRemap.set(node.id, placed.id);
      });
    } else {
      nonFrames.forEach((node, i) => {
        const slot = findNonOverlappingInBounds(
          { ...node, w: nodeW, h: nodeH },
          bounds,
          occupied,
          { x: bounds.left + i * (nodeW + gap), y: bounds.bottom - nodeH - 16 }
        );
        const placed = { ...node, ...slot };
        placedNodes.push(placed);
        occupied.push(placed);
        idRemap.set(node.id, placed.id);
      });
    }
  } else {
    // 2. Single cluster / summary item: slight shift inside viewport without overlapping
    nonFrames.forEach((node, i) => {
      const pref = {
        x: bounds.right - (node.w ?? 250) - 16,
        y: bounds.top + 16 + i * 28,
      };
      const slot = findNonOverlappingInBounds(node, bounds, occupied, pref);
      const placed = { ...node, ...slot };
      placedNodes.push(placed);
      occupied.push(placed);
      idRemap.set(node.id, placed.id);
    });
  }

  // 3. Frames: fit inside viewport with slight shift, never covering existing non-frames if avoidable
  frames.forEach((frame, i) => {
    const fw = Math.min(frame.w ?? 420, Math.max(220, bounds.width - 24));
    const fh = Math.min(frame.h ?? 210, Math.max(140, bounds.height - 24));
    const slot = findNonOverlappingInBounds(
      { ...frame, w: fw, h: fh },
      bounds,
      occupied,
      { x: bounds.left + 16 + i * 28, y: bounds.top + 16 + i * 28 }
    );
    const placed = { ...frame, ...slot };
    placedNodes.push(placed);
    idRemap.set(frame.id, placed.id);
  });

  return { placedNodes, idRemap };
}

export default function App() {
  const [boardId, setBoardId] = useState('board_demo');
  const [role, setRole] = useState('owner');
  const [tokens, setTokens] = useState({});
  const [objects, setObjects] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [connectMode, setConnectMode] = useState(false);
  const [connectFromId, setConnectFromId] = useState(null);
  const [arrowMode, setArrowMode] = useState('arrow');
  const [editingId, setEditingId] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [spacePanning, setSpacePanning] = useState(false);
  const [interaction, setInteraction] = useState(null);
  const [marqueeBox, setMarqueeBox] = useState(null);
  const [comments, setComments] = useState([
    { id: 'c1', objectId: 'n1', author: 'Aarav', text: '@Nikhil check index on orders(user_id)' },
  ]);
  const [commentText, setCommentText] = useState('');
  const [snapshots, setSnapshots] = useState([]);
  const [panel, setPanel] = useState('ai');
  const [aiStatus, setAiStatus] = useState('Idle');
  const [aiBusy, setAiBusy] = useState(false);
  const [diagramPrompt, setDiagramPrompt] = useState('Draw the architecture of a URL shortener');
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [errors, setErrors] = useState([]);

  const crdtRef = useRef(null);
  const canvasRef = useRef(null);
  const viewRef = useRef({ pan: { x: 0, y: 0 }, zoom: 1 });
  viewRef.current = { pan, zoom };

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

  const applyServerObjects = useCallback((nextObjects) => {
    if (!Array.isArray(nextObjects) || !crdtRef.current) return;
    const { ydoc, yObjects } = crdtRef.current;
    const bounds = getViewportBounds(canvasRef.current, viewRef.current.pan, viewRef.current.zoom);

    ydoc.transact(() => {
      const existingAll = Array.from(yObjects.values());
      const occupied = existingAll.filter((o) => o && o.type !== 'connector');

      const incomingNodes = nextObjects.filter((o) => o && o.type !== 'connector');
      const incomingConnectors = nextObjects.filter((o) => o && o.type === 'connector');

      const newNodes = [];
      const idRemap = new Map();

      incomingNodes.forEach((obj) => {
        if (!obj?.id) return;
        const existing = yObjects.get(obj.id);
        if (existing) {
          yObjects.set(obj.id, {
            ...existing,
            text: obj.text ?? existing.text,
            w: existing.w ?? obj.w,
            h: existing.h ?? obj.h,
          });
          idRemap.set(obj.id, obj.id);
        } else {
          newNodes.push(obj);
        }
      });

      if (newNodes.length > 0) {
        const { placedNodes, idRemap: batchMap } = placeAiBatchInViewport(newNodes, occupied, bounds);
        placedNodes.forEach((placed) => yObjects.set(placed.id, placed));
        batchMap.forEach((v, k) => idRemap.set(k, v));
      }

      incomingConnectors.forEach((conn) => {
        const fromId = idRemap.get(conn.fromId) || conn.fromId;
        const toId = idRemap.get(conn.toId) || conn.toId;
        if (fromId && toId && yObjects.has(fromId) && yObjects.has(toId)) {
          yObjects.set(conn.id, { ...conn, fromId, toId });
        }
      });
    }, 'ai-facilitator');

    setObjects(Array.from(yObjects.values()));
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

  const deleteSelectedIds = useCallback(
    (idsToDelete) => {
      if (!canEdit || !idsToDelete?.length) return;
      const idSet = new Set(idsToDelete);
      mutateObjects((map) => {
        for (const [k, v] of map.entries()) {
          if (idSet.has(k)) {
            map.delete(k);
          } else if (v?.type === 'connector' && (idSet.has(v.fromId) || idSet.has(v.toId))) {
            map.delete(k);
          }
        }
      });
      setSelectedIds((prev) => prev.filter((id) => !idSet.has(id)));
      if (connectFromId && idSet.has(connectFromId)) setConnectFromId(null);
    },
    [canEdit, mutateObjects, connectFromId]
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
      } else if (e.key === 'Escape') {
        setConnectMode(false);
        setConnectFromId(null);
        setSelectedIds([]);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length && canEdit) {
        e.preventDefault();
        deleteSelectedIds(selectedIds);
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
  }, [editingId, selectedIds, canEdit, deleteSelectedIds, handleUndo, handleRedo]);

  const addShape = (type) => {
    if (!canEdit) return;
    const id = `obj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const occupied = objects.filter((o) => o && o.type !== 'connector');
    const bounds = getViewportBounds(canvasRef.current, pan, zoom);
    const dims = {
      w: type === 'frame' ? 380 : 195,
      h: type === 'frame' ? 230 : 115,
    };
    const slot = findNonOverlappingInBounds({ type, ...dims }, bounds, occupied, {
      x: bounds.left + 20,
      y: bounds.top + 20,
    });
    const next = {
      id,
      type,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      text: type === 'sticky' ? 'New sticky note' : type.toUpperCase(),
    };
    mutateObjects((map) => map.set(id, next));
    setSelectedIds([id]);
  };

  const addConnector = (fromId, toId) => {
    if (!canEdit || !fromId || !toId || fromId === toId) return;
    const id = `conn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    mutateObjects(
      (map) =>
        map.set(id, {
          id,
          type: 'connector',
          fromId,
          toId,
          directed: arrowMode === 'arrow',
        }),
      'connector'
    );
    setSelectedIds([id]);
  };

  const clearBoard = () => {
    if (!canEdit || !crdtRef.current) return;
    crdtRef.current.ydoc.transact(() => {
      crdtRef.current.yObjects.clear();
    }, 'local');
    setObjects([]);
    setSelectedIds([]);
    setConnectFromId(null);
    setEditingId(null);
    setAiStatus('Board cleared');
  };

  const startEditing = (obj) => {
    if (!canEdit || obj.type === 'connector') return;
    setInteraction(null);
    setSelectedIds([obj.id]);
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

  const toCanvasCoords = (clientX, clientY) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const lx = clientX - (rect?.left || 0);
    const ly = clientY - (rect?.top || 0);
    return {
      x: (lx - pan.x) / zoom,
      y: (ly - pan.y) / zoom,
    };
  };

  const handleCanvasPointerDown = (e) => {
    if (connectMode) {
      setConnectFromId(null);
      setConnectMode(false);
      return;
    }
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
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!additive) setSelectedIds([]);
    setEditingId(null);

    const pt = toCanvasCoords(e.clientX, e.clientY);
    setMarqueeBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
    setInteraction({
      mode: 'marquee',
      startX: pt.x,
      startY: pt.y,
      additive,
      baseIds: additive ? selectedIds : [],
    });
  };

  const handleObjectPointerDown = (e, obj) => {
    e.stopPropagation();
    if (editingId === obj.id) return;

    if (connectMode && canEdit) {
      if (!connectFromId) {
        setConnectFromId(obj.id);
        setSelectedIds([obj.id]);
      } else {
        addConnector(connectFromId, obj.id);
        setConnectFromId(null);
        setConnectMode(false);
      }
      return;
    }

    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    let nextSelected = selectedIds;
    if (additive) {
      nextSelected = selectedIds.includes(obj.id)
        ? selectedIds.filter((id) => id !== obj.id)
        : [...selectedIds, obj.id];
      setSelectedIds(nextSelected);
    } else if (!selectedIds.includes(obj.id)) {
      nextSelected = [obj.id];
      setSelectedIds(nextSelected);
    }

    if (!canEdit) return;
    const origins = new Map();
    nextSelected.forEach((id) => {
      const target = objects.find((o) => o.id === id && o.type !== 'connector');
      if (target) origins.set(id, { x: target.x ?? 0, y: target.y ?? 0 });
    });

    setInteraction({
      mode: 'move',
      startX: e.clientX,
      startY: e.clientY,
      origins,
    });
  };

  const handleResizePointerDown = (e, obj, handle) => {
    e.stopPropagation();
    if (!canEdit) return;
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

    if (interaction.mode === 'marquee') {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      const x1 = Math.min(interaction.startX, pt.x);
      const y1 = Math.min(interaction.startY, pt.y);
      const x2 = Math.max(interaction.startX, pt.x);
      const y2 = Math.max(interaction.startY, pt.y);
      setMarqueeBox({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });

      const hits = objects
        .filter((o) => o && o.type !== 'connector')
        .filter((o) => rectsOverlap({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, o, 0))
        .map((o) => o.id);

      setSelectedIds(
        interaction.additive ? Array.from(new Set([...interaction.baseIds, ...hits])) : hits
      );
      return;
    }

    const dx = (e.clientX - interaction.startX) / zoom;
    const dy = (e.clientY - interaction.startY) / zoom;

    if (interaction.mode === 'move') {
      mutateObjects((map) => {
        interaction.origins.forEach((orig, id) => {
          const curr = map.get(id);
          if (!curr) return;
          map.set(id, {
            ...curr,
            x: Math.round(orig.x + dx),
            y: Math.round(orig.y + dy),
          });
        });
      }, 'drag');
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

  const handlePointerUp = () => {
    setInteraction(null);
    setMarqueeBox(null);
  };

  const applyLocalAiFallback = useCallback(
    (action, promptText) => {
      const base = Date.now();
      const generated = [];

      if (action === 'cluster') {
        generated.push({
          id: `frame_${base}`,
          type: 'frame',
          x: 0,
          y: 0,
          w: 440,
          h: 210,
          text: 'AI Cluster: Performance & Caching',
        });
      } else if (action === 'diagram') {
        const parsedNodes = String(promptText || '')
          .split(/->|→|,/)
          .map((part) => part.trim())
          .filter(Boolean)
          .slice(0, 5);
        const labels = parsedNodes.length >= 2 ? parsedNodes : ['Client', 'API Gateway', 'Cache/DB'];

        const ids = labels.map((label, idx) => {
          const id = `node_${base}_${idx}`;
          generated.push({
            id,
            type: 'rect',
            x: 0,
            y: 0,
            w: 165,
            h: 78,
            text: label,
          });
          return id;
        });

        for (let i = 0; i < ids.length - 1; i += 1) {
          generated.push({
            id: `conn_${base}_${i}`,
            type: 'connector',
            fromId: ids[i],
            toId: ids[i + 1],
            directed: true,
          });
        }
      } else {
        generated.push({
          id: `sum_${base}`,
          type: 'sticky',
          x: 0,
          y: 0,
          w: 240,
          h: 145,
          text: 'Summary: Profile checkout SQL & add Redis TTL.',
        });
      }

      applyServerObjects(generated);
    },
    [applyServerObjects]
  );

  const runAi = async (action) => {
    if (!canEdit || aiBusy) return;
    setAiBusy(true);
    setAiStatus(`Queued ${action}...`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

    try {
      const selectedObjects = objects.filter((o) => selectedIds.includes(o.id));
      const res = await triggerAiAction(boardId, activeToken, action, {
        objects: selectedObjects.length ? selectedObjects : objects,
        prompt: diagramPrompt,
        apiBaseUrl: API_BASE_URL,
        signal: controller.signal,
      });

      if (Array.isArray(res?.objects) && res.objects.length) {
        applyServerObjects(res.objects);
        setAiStatus(`${res.status || 'completed'} (${action})`);
        return;
      }

      if (res?.jobId) {
        setAiStatus(`queued (${action})`);
        const deadline = Date.now() + AI_TIMEOUT_MS - 1500;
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
            applyServerObjects(job.objects);
            setAiStatus(`completed (${action})`);
            return;
          }
          if (job?.status === 'failed') {
            throw new Error(job?.error || 'AI job failed');
          }
        }
      }

      const latest = await fetchObjects(boardId, activeToken, API_BASE_URL, controller.signal);
      if (Array.isArray(latest?.objects) && latest.objects.length) {
        applyServerObjects(latest.objects);
      }
      setAiStatus(`${res?.status || 'synced'} (${action})`);
    } catch (err) {
      const reason =
        err?.name === 'AbortError'
          ? `AI request timed out after ${AI_TIMEOUT_MS / 1000}s`
          : err;
      recordError('ai.trigger', reason);
      applyLocalAiFallback(action, diagramPrompt);
      setAiStatus(`Applied ${action} locally`);
    } finally {
      clearTimeout(timeoutId);
      setAiBusy(false);
    }
  };

  const handleEvalSession = async () => {
    try {
      const session = await createEvalSession(API_BASE_URL);
      setBoardId(session.board_id);
      setTokens(session);
      setSelectedIds([]);
      setConnectFromId(null);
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
      objectId: selectedIds[0] || 'n1',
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

  const nodeObjects = useMemo(
    () => objects.filter((o) => o && o.type !== 'connector'),
    [objects]
  );
  const connectorObjects = useMemo(
    () => objects.filter((o) => o && o.type === 'connector'),
    [objects]
  );
  const nodeMap = useMemo(() => {
    const m = new Map();
    nodeObjects.forEach((n) => m.set(n.id, n));
    return m;
  }, [nodeObjects]);

  const selectedObj = useMemo(
    () => (selectedIds.length === 1 ? objects.find((o) => o.id === selectedIds[0]) || null : null),
    [objects, selectedIds]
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
        {selectedIds.length > 1 && <span className="pill">{selectedIds.length} selected</span>}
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
          <button
            className={`tool-btn ${connectMode ? 'active' : ''}`}
            title={connectFromId ? 'Click target node to connect' : 'Connect nodes (click source)'}
            onClick={() => {
              setConnectMode((prev) => !prev);
              setConnectFromId(null);
            }}
            disabled={!canEdit}
          >
            <GitBranch size={18} />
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
            disabled={!canEdit || !selectedIds.length}
            onClick={() => deleteSelectedIds(selectedIds)}
          >
            <Trash2 size={18} />
          </button>
        </aside>

        <main
          ref={canvasRef}
          className="canvas-wrap"
          style={{
            cursor: interaction?.mode === 'pan'
              ? 'grabbing'
              : connectMode
                ? 'crosshair'
                : spacePanning
                  ? 'grab'
                  : 'default',
          }}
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
            <svg
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                overflow: 'visible',
                pointerEvents: 'none',
                zIndex: 1,
              }}
            >
              <defs>
                <marker
                  id="mirro-arrow-head"
                  markerWidth="10"
                  markerHeight="10"
                  refX="8"
                  refY="3"
                  orient="auto"
                >
                  <polygon points="0 0, 9 3, 0 6" fill="currentColor" />
                </marker>
              </defs>
              {connectorObjects.map((conn) => {
                const from = nodeMap.get(conn.fromId);
                const to = nodeMap.get(conn.toId);
                if (!from || !to) return null;
                const p1 = getNodeCenter(from);
                const p2 = getNodeCenter(to);
                const isSelected = selectedIds.includes(conn.id);
                return (
                  <line
                    key={conn.id}
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="currentColor"
                    strokeWidth={isSelected ? 3 : 2}
                    markerEnd={conn.directed !== false ? 'url(#mirro-arrow-head)' : undefined}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedIds((prev) =>
                        e.shiftKey || e.metaKey || e.ctrlKey
                          ? prev.includes(conn.id)
                            ? prev.filter((id) => id !== conn.id)
                            : [...prev, conn.id]
                          : [conn.id]
                      );
                    }}
                    style={{
                      color: isSelected ? '#dc2626' : '#2563eb',
                      pointerEvents: 'stroke',
                      cursor: 'pointer',
                    }}
                  />
                );
              })}
            </svg>

            {nodeObjects.map((obj) => {
              const isSelected = selectedIds.includes(obj.id);
              const isSource = connectFromId === obj.id;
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
                    zIndex: obj.type === 'frame' ? 0 : 2,
                    outline: isSource ? '2px solid #16a34a' : undefined,
                    cursor: isEditing ? 'text' : connectMode ? 'crosshair' : canEdit ? 'grab' : 'default',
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

                  {isSelected && selectedIds.length === 1 && canEdit && !isEditing && !connectMode &&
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

            {marqueeBox && (
              <div
                style={{
                  position: 'absolute',
                  left: marqueeBox.x,
                  top: marqueeBox.y,
                  width: marqueeBox.w,
                  height: marqueeBox.h,
                  border: '1px dashed var(--accent, #2563eb)',
                  background: 'rgba(37, 99, 235, 0.12)',
                  pointerEvents: 'none',
                  zIndex: 5,
                }}
              />
            )}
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
                {selectedObj.type !== 'connector' && (
                  <span>{selectedObj.w}×{selectedObj.h}</span>
                )}
              </div>
              {selectedObj.type !== 'connector' && (
                <button className="btn" onClick={() => startEditing(selectedObj)} disabled={!canEdit}>
                  Edit Text (Double-Click)
                </button>
              )}
            </div>
          )}

          {panel === 'ai' && (
            <div className="card ai-panel-card">
              <div className="ai-status-row">
                <span className="ai-label">AI Facilitator</span>
                <span className="ai-status-text">{aiStatus}</span>
              </div>

              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <span>Connector:</span>
                <select className="select" value={arrowMode} onChange={(e) => setArrowMode(e.target.value)}>
                  <option value="arrow">Arrow</option>
                  <option value="line">Line</option>
                </select>
                {connectMode && (
                  <span>{connectFromId ? 'Pick target' : 'Pick source'}</span>
                )}
              </div>

              <button className="btn btn-primary" onClick={() => runAi('cluster')} disabled={!canEdit || aiBusy}>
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

              <button className="btn btn-accent" onClick={() => runAi('diagram')} disabled={!canEdit || aiBusy}>
                Text to Diagram
              </button>
              <button className="btn" onClick={() => runAi('summary')} disabled={!canEdit || aiBusy}>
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