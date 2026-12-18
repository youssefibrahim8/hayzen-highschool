# Development Runbook

## Prerequisites

- **Node.js 24**, the version in [`.nvmrc`](../../.nvmrc). It matches the Node that Electron bundles, so tests run on the runtime Hayzen ships. `nvm use` or `fnm use` picks it up.
- **pnpm 10+** (`corepack enable` or `npm i -g pnpm`)
- Git

## First Checkout

```bash
git clone https://github.com/omaribrahim6/hayzen.git
cd hayzen
pnpm install
pnpm check
pnpm build
```

## Running Locally

### Desktop app (production-like bundle — fastest startup, lowest RAM)

```bash
pnpm build
pnpm --filter @hayzen/desktop start
```

### Desktop app in dev mode (Vite HMR + Electron)

```bash
pnpm --filter @hayzen/desktop dev
```

### Web UI only (offline preview with Demo semester)

```bash
pnpm --filter @hayzen/web dev
```

## Common Platform Gotchas

### Windows: `ELECTRON_RUN_AS_NODE=1`

Some terminal hosts and Electron-based editors export `ELECTRON_RUN_AS_NODE=1` in child shells, causing `electron.exe` to boot as plain Node where `require("electron")` fails.

- Both `apps/desktop/scripts/start.mjs` and `apps/desktop/scripts/dev.mjs` automatically delete `ELECTRON_RUN_AS_NODE` before spawning Electron.
- Always launch via `pnpm --filter @hayzen/desktop start` or `dev` rather than invoking `electron` directly.

### Local Data Directory Locations

Hayzen stores all user data locally under Electron's `userData/hayzen-data/`:

- **Windows:** `%APPDATA%\@hayzen\desktop\hayzen-data\`
- **macOS:** `~/Library/Application Support/@hayzen/desktop/hayzen-data/`
- **Linux:** `~/.config/@hayzen/desktop/hayzen-data/`

Contents:

- `config.db` — preferences, active origin (`demo` | `real`), non-secret AI provider metadata
- `demo.db` — isolated demo semester
- `hayzen.db` — real synced student data
- `secrets.enc.json` — OS-encrypted API keys & OAuth tokens (`ElectronSafeStorage`)
- `window-bounds.json` — remembered desktop window size/position

> Never point unit tests or development scripts at your personal `hayzen-data` folder.

## Useful Verification Commands

```bash
pnpm check                                     # Everything CI checks except the build: format, lint, typecheck, tests
pnpm fmt                                       # Format the repo with oxfmt (fixes what fmt:check reports)
pnpm lint                                      # oxlint; CI fails on any warning
pnpm typecheck                                 # Typecheck all 5 workspace packages
pnpm test                                      # Run core + server Vitest suites
pnpm build                                     # Build contracts, core, server, web, desktop
pnpm --filter @hayzen/desktop build            # Rebuild only Electron bundles (esbuild)
node scripts/profile-memory.mjs                # Profile SQLite worker + server boot/heap
```
