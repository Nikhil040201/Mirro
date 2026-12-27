# Mirro — Real-Time Collaborative Whiteboard

Mirro is a real-time collaborative whiteboard web application built with **React**, **Vite**, and **Yjs (CRDTs)**. It supports multi-user canvas editing, offline-first persistence, role-based access control, comments, snapshots, and AI-powered facilitator tools.

## Features

- **Infinite Canvas & Shapes**: Create, move, resize, and inline-edit sticky notes, rectangles, ellipses, text blocks, and frames with pan/zoom controls (`Space` + drag, scroll wheel, `Reset`).
- **Real-Time CRDT Collaboration**: Conflict-free multi-user synchronization powered by **Yjs** over WebSockets (`y-websocket`) with local browser persistence (`y-indexeddb`).
- **Undo / Redo & History**: Local and AI-originated transaction tracking with `Ctrl+Z` / `Ctrl+Y` shortcuts, plus manual board snapshots and one-click restore.
- **Role-Based Access Control (RBAC)**: Switch between `owner`, `editor`, `commenter`, and `viewer` roles with permission-gated editing and commenting.
- **AI Facilitator Tools**:
  - **Cluster Stickies**: Groups related notes under a titled frame.
  - **Text to Diagram**: Generates architecture diagram nodes from a natural-language prompt.
  - **Board Summary**: Produces a concise summary sticky note of the board state.
  - Includes graceful local fallback generation if the backend AI request fails.
- **Comments & Mentions**: Attach contextual comments and `@mentions` synced via Yjs.
- **Eval Session & Diagnostics**: One-click evaluation session generator (`POST /api/eval/session`) and a built-in **Logs** panel capturing runtime, WebSocket, and API errors.

## Tech Stack

- **Frontend**: React, Vite, Lucide React, CSS
- **Sync & Storage**: Yjs, `y-websocket`, `y-indexeddb`
- **Backend API & WS Server**: Node.js / Express (hosted on Render)
- **Deployment**: Vercel (Frontend) + Render (WebSocket & REST API)

## Project Structure

```text
apps/web/
├── src/
│   ├── api/
│   │   └── client.js        # REST API client (VITE_API_URL resolution)
│   ├── crdt/
│   │   └── boardDoc.js      # Yjs Doc, IndexedDB persistence, WebsocketProvider
│   ├── App.jsx              # Main whiteboard UI, canvas interactions, panels
│   └── styles.css           # Application styling
└── package.json