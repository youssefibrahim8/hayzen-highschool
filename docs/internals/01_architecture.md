# Architecture

Hayzen is a single-process-host, local-first desktop app built to stay fast and low-RAM while giving students an AI-first academic workspace.

```mermaid
flowchart LR
  Web["apps/web (React 19 · app://hayzen)"] <-- "Loopback WS RPC (per-launch token + Origin check)" --> Server["apps/server (RPC · Sync · AI · MCP)"]
  Desktop["apps/desktop (Electron Main)"] --> Server
  Desktop --> SafeStorage["ElectronSafeStorage (OS Keychain / DPAPI)"]
  Desktop --> BrowserSession["Isolated University Partition (0 MB idle RAM)"]
  Server --> Worker["node:sqlite worker_threads (hayzen.db / demo.db / config.db)"]
  Server --> Core["@hayzen/core (Deterministic Math & Parsers)"]
  Server --> LazyAI["ai-service.cjs (Lazy-loaded on first AI call)"]
  MCP["External MCP Clients (Opt-in)"] -. "HTTP /mcp + Bearer token (Read-only)" .-> Server
```

## Key Architectural Decisions

### 1. Single RPC Catalog & Zero Zod in the Browser

- Every RPC method is declared once in [`packages/contracts/src/rpc.ts`](../../packages/contracts/src/rpc.ts).
- `apps/web` imports runtime error classes and `PROTOCOL_VERSION` from `@hayzen/contracts/protocol` and uses `import type` for domain types, keeping Zod completely out of the browser bundle.

### 2. Worker-Thread `node:sqlite` + Database Isolation

- Electron 42 bundles Node 24 with built-in `node:sqlite`, avoiding native C++ rebuilds (`better-sqlite3`) and WASM overhead.
- All SQLite I/O runs off the Electron main thread inside [`apps/server/src/db/sqlite-worker.ts`](../../apps/server/src/db/sqlite-worker.ts) with `WAL`, `cache_size = -4000` (4 MiB cap), `mmap_size = 0`, and `auto_vacuum = INCREMENTAL`.
- Three separate files live in `hayzen-data/`:
  - `config.db` — settings, active origin (`demo` | `real`), non-secret AI provider metadata.
  - `demo.db` — sample Carleton semester for instant onboarding; deleted cleanly on `demo.clear`.
  - `hayzen.db` — the student's real synced academic graph; never polluted by demo fixtures.

### 3. Lazy-Loaded AI Chunk

- `apps/desktop/scripts/build.mjs` compiles `./ai/index.js` into a separate `dist-electron/ai-service.cjs` chunk loaded only on the first `ai.*` or `chat.*` call via the lazy proxy in [`apps/server/src/server.ts`](../../apps/server/src/server.ts).
- Cold desktop startup parses zero Vercel AI SDK or provider SDK code.

### 4. Code Computes, AI Interprets

- Course grade standing, drop-lowest categories, minimum-exam hurdles, CGPA projections, and free study-slot gaps are computed deterministically in [`packages/core/src/grades.ts`](../../packages/core/src/grades.ts) and [`packages/core/src/cgpa.ts`](../../packages/core/src/cgpa.ts).
- AI tools never mutate courses or assessments directly; `propose_change` inserts a pending `Change` in the Inbox, and `approveChange` / `undoChange` apply or reverse exact entity snapshots inside a single `BEGIN IMMEDIATE` transaction.

### 5. Honest Citations & Honest Connection States

- During `chat.send`, `apps/server/src/ai/service.ts` collects every `sourceId` returned by tool executions in that turn and verifies every inline `[S:<id>]` citation via `verifyCitations()`. Hallucinated IDs are stripped and flagged (`unverifiedClaims = true`).
- Real portal syncs never fabricate success; expired SSO transitions connection state honestly to `needs_reauth`.
