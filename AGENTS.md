# Hayzen Engineering Guide

Hayzen is an open-source, 100% free, local-first AI desktop workspace for university students. One university SSO sign-in unlocks a student's complete academic graph (LMS courses/assignments/grades, SIS timetable/exams/transcript/holds, and degree audit) stored locally in SQLite and exposed to any AI model through deterministic tools.

## Core Architecture Rules

1. **Fight for the smallest model.** Do not add abstractions, daemons, cloud backends, or native dependencies unless a concrete student job requires them.
2. **One capability = one service method.** Every action (`semester.get`, `change.approve`, `university.syncAll`, `chat.send`) lives once on the server. The desktop UI, AI assistant tools, and local MCP server call the same service methods through thin transports.
3. **Code computes, AI interprets.** Grades, CGPA projections, what-if math, free study slots, deadlines, title cleaning, and HTML parsing are 100% deterministic in `@hayzen/core`. The AI never invents arithmetic and never mutates academic data directly—any suggested edit becomes a pending `Change` in the Inbox for explicit student approval.
4. **Honest evidence & states.** Every AI citation `[S:id]` is server-verified against tool results from that turn. Demo data lives in its own `demo.db`, strictly isolated from `hayzen.db`. Real connections never fake success; expired university SSO sets `state = "needs_reauth"`.
5. **Secrets stay out of the renderer and LLM context.** API keys and OAuth tokens are encrypted via OS `safeStorage` on desktop (`SecretStore`). Every client read returns `{ hasKey: boolean }` only.
6. **Low RAM & fast startup by design.**
   - No Playwright, Puppeteer, or secondary Chromium binaries. Multi-platform university sync runs inside a single short-lived hidden Electron `BrowserWindow` destroyed immediately on `endSync()` (`0 MB` idle RAM).
   - The interactive sign-in window is created lazily on demand and destroyed on close.
   - `node:sqlite` runs in a dedicated `worker_threads` worker (`4 MiB` cache cap, `mmap_size=0`, `INCREMENTAL` auto-vacuum) so disk I/O never stalls Electron's main thread.
   - AI provider SDKs live in a lazy-loaded `ai-service.cjs` chunk parsed only on first AI invocation.
   - Zero Zod in the browser bundle (`apps/web` imports runtime error classes from `@hayzen/contracts/protocol` and `import type` from `@hayzen/contracts`).

## Hit every surface

Before calling a cross-cutting change done, walk this list:

- **Contracts:** Wire/schema changes live in `packages/contracts` so server, desktop, and web follow.
- **Core math & parsers:** Pure deterministic logic lives in `packages/core` with unit tests.
- **Server & SQLite:** Worker-safe persistence in `apps/server/src/db/` + service/RPC wiring in `apps/server/src/rpc/ws-server.ts`.
- **AI & MCP tools:** If a new academic entity is added, expose it in `apps/server/src/tools/registry.ts` AND `buildSemesterContext()` in `apps/server/src/ai/local-cli.ts` so both tool-calling models and local CLI subscriptions benefit equally.
- **Web UI & Offline preview:** Update both live views and `apps/web/src/rpc/offline.ts` (and `LONG_METHODS` in `apps/web/src/rpc/client.ts` for long-running RPCs).
- **Security boundaries:** If a trust boundary changes, update [SECURITY.md](SECURITY.md) in the same PR.

## Never hurt live student data

- Never point tests, scripts, or dev servers at a real user's `AppData\Roaming\@hayzen\desktop\hayzen-data` (Windows) / `~/Library/Application Support/@hayzen/desktop/hayzen-data` (macOS) directory. Always use `mkdtempSync` temp dirs in tests.
- Never commit student IDs, real grades, names, cookies, API keys, or OAuth tokens into code, fixtures, or screenshots.

## Verifying changes

- Run `pnpm check` (format check, oxlint with warnings as errors, typecheck, tests) before pushing. `pnpm fmt` fixes formatting.
- To see a change work in the running app on throwaway data, follow [test-hayzen-app](.agents/skills/test-hayzen-app/SKILL.md).
- When editing `apps/server`, `apps/desktop`, or `packages/*`, run `pnpm --filter @hayzen/desktop build` so `apps/desktop/dist-electron/{main,preload,sqlite-worker,ai-service,updater}.cjs` stays in sync.
- When touching packaging or startup, `pnpm dist` builds an installer for your OS into `apps/desktop/release/`; smoke-test it with `HAYZEN_USER_DATA_DIR=<temp dir> HAYZEN_BENCHMARK_EXIT=1` so it never opens real student data.
- Check startup/memory budgets with `node scripts/profile-memory.mjs` when touching startup paths or SQLite pragmas.

## Documentation philosophy

- `docs/internals/` records architectural decisions, cross-component constraints, and non-obvious implementation traps (e.g., Banner `SESSID` rotation and `p_idm_logout` traps). Do not duplicate field lists or narrate code that readers can inspect directly.
- `docs/operations/` holds maintainer setup, debugging, and release runbooks.
- `docs/user/` helps students install, connect their university, and configure AI providers.
- See [docs/README.md](docs/README.md) for the full map.

## Workspace layout

- `packages/contracts` — `@hayzen/contracts`: Zod v4 schemas, branded IDs, single RPC method catalog, zero-Zod `@hayzen/contracts/protocol`.
- `packages/core` — `@hayzen/core`: Pure deterministic engines (grades, CGPA simulator, free-slot finder, pluggable university manifests, Banner/Carleton/uAchieve HTML parsers, Brightspace title cleaning, Today ranking, DST-safe `DueAt` math, citation anchoring).
- `apps/server` — `@hayzen/server`: Local-first SQLite worker store, migrations, `Change`/`Receipt` transactional undo, Brightspace + Banner + uAchieve single-SSO orchestrator, AI providers (ChatGPT OAuth, local CLIs, Ollama, API keys) & verified citation loop, shared 13-tool registry, local MCP server, loopback WebSocket RPC.
- `apps/desktop` — `@hayzen/desktop`: Electron shell (`app://hayzen` protocol + CSP, hardened persistent single-SSO `BrowserSession`, `ElectronSafeStorage`, low-RAM host). Installers come from `scripts/package.mjs` (electron-builder over a staged, node_modules-free app); `src/updates/` runs t3code-style auto-updates from GitHub Releases, with `electron-updater` in its own lazy `updater.cjs` chunk. Releases are cut by `.github/workflows/release.yml` (see `docs/operations/01_release.md`).
- `apps/web` — `@hayzen/web`: React 19 + Tailwind CSS v4 + `@base-ui/react` + TanStack Router AI-first desktop workspace UI.
- `apps/site` — `@hayzen/site`: the hayzen.ca landing page (static Vite + React + Tailwind v4, shadcn layout under `src/components/ui`). Download buttons read the latest GitHub release at runtime and fall back to build-from-source until installers are published; feedback opens a pre-filled GitHub issue. No backend. Production is a static nginx container behind the VPS's shared nginx-proxy; deploy with `apps/site/deploy/deploy.sh`.
