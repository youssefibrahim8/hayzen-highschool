# Testing & Performance

## Testing Strategy

Hayzen tests run fastest and catch the most regressions when pinned at the lowest deterministic layer:

| Package          | Command                                     | What belongs here                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@hayzen/core`   | `pnpm --filter @hayzen/core test`           | Pure grade rules, drop-lowest, minimum exam hurdles, CGPA math, free study-slot math, DST-safe `DueAt` math, Brightspace title cleaning, Banner/Carleton/uAchieve HTML parser tests using **anonymized** fixtures.                                          |
| `@hayzen/server` | `pnpm --filter @hayzen/server test`         | Isolated temp-dir SQLite persistence (`demo.db` vs `hayzen.db`), transactional `Change`/`Receipt` approve & undo, WS RPC token & `Origin` rejection, MCP disabled-by-default & auth checks, AI citation verification, secret redaction, and tool execution. |
| Full workspace   | `pnpm typecheck && pnpm test && pnpm build` | Run before pushing or opening a PR.                                                                                                                                                                                                                         |

### Ask evaluations

`apps/server/src/ai/evals/ask-quality.test.ts` drives real multi-turn Ask (tool loop, registry, SQLite, citation and study parsing) on a synthetic semester with a scripted model, and asserts known outcomes rather than prose. To score a locally installed, tool-capable Ollama model on the same grade and outline conversations, set `HAYZEN_EVAL_OLLAMA_MODEL=<tag>` and run `pnpm --filter @hayzen/server test src/ai/evals`. It only talks to Ollama on loopback.

### Student UX sweeps

Unit tests miss flows that break across screens, reloads and restarts. `scripts/ux-explore/` runs agent testers against isolated local lanes (real server, throwaway data, headless browser) and collects findings; see its README. It is dev-only and outside the pnpm workspace.

### Rules for test fixtures

- Always create an isolated temp directory with `mkdtempSync(join(tmpdir(), "hayzen-test-"))` and remove it in `afterEach`.
- Never open or mutate a real user's `hayzen-data` folder in tests.
- Never commit real student IDs, names, grades, emails, or tokens in parser HTML fixtures.

## Performance & Memory Budgets

Low RAM and fast startup are first-class product features. Verify both whenever changing startup paths, SQLite configuration, Electron window lifecycles, or bundle splitting:

1. **Server & SQLite worker benchmark:**
   ```bash
   node scripts/profile-memory.mjs
   ```
   Target: `< 200 ms` boot, `< 10 MB` main JS heap.
2. **Real Electron GUI cold-start benchmark:**
   ```bash
   HAYZEN_BENCHMARK_EXIT=1 pnpm --filter @hayzen/desktop start
   ```
   Prints `readyToShowMs`, `mainRssMb`, `mainHeapMb`, `totalProcessCount`, and `totalWorkingSetMb`, then exits cleanly.
   Target: `< 1000 ms` `ready-to-show`, `<= 4` Electron processes, `< 15 MB` main JS heap, `0 MB` idle university browser overhead.
3. **Bundle discipline:**
   - `apps/web` must never bundle Zod (`@hayzen/contracts/protocol` is zero-Zod).
   - `apps/desktop/dist-electron/main.cjs` must keep `./ai-service.cjs` external so cold start never parses AI provider SDKs.
