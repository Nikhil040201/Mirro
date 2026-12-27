# Mirro — Architecture Overview

Mirro uses a decoupled **frontend + real-time sync/API backend** architecture designed for low-latency collaborative editing, offline resilience, and straightforward cloud deployment.

## High-Level System Diagram

```text
+-----------------------------------+          HTTPS (REST API)          +-----------------------------------+
|         Frontend (Vercel)         | ---------------------------------> |         Backend (Render)          |
|  React + Vite + Yjs               |                                    |  Node.js / Express                |
|                                   | <--------- WSS (y-websocket) ----> |  - /ws/:boardId (CRDT Sync)       |
|  - Canvas & Inspector UI (App.jsx)|                                    |  - /api/boards/:boardId/ai        |
|  - Y.Doc + IndexedDB (boardDoc.js)|                                    |  - /api/boards/:boardId/objects   |
|  - REST Client (api/client.js)    |                                    |  - /api/eval/session              |
+-----------------------------------+                                    |  - /health                        |
                                                                         +-----------------------------------+