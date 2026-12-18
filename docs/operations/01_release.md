# Release & Maintenance Runbook

## Shipping a Release

Hayzen ships installers and auto-updates the way t3code does: GitHub Releases are the update feed, `electron-builder` makes the installers and `electron-updater` manifests, and installed apps update from them.

| Track       | How it ships                                                                                                                         | Version                                                                        | GitHub release                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Stable**  | Push a tag: `git tag v2.0.0 && git push origin v2.0.0` (or run **Release** from the Actions tab with channel `stable` and a version) | the tag, e.g. `2.0.0` or `2.0.0-alpha.2`                                       | Published and marked **Latest**. hayzen.ca's download buttons and every Stable install follow it.                                   |
| **Nightly** | Automatic every night at 08:17 UTC when `main` moved since the last nightly (or run **Release** by hand with channel `nightly`)      | `X.Y.(Z+1)-nightly.YYYYMMDD.RUN`, where `X.Y.Z` is `apps/desktop/package.json` | Prerelease, never Latest. Only the 10 newest are kept. Set the repository variable `PAUSE_NIGHTLY` to `true` to pause the schedule. |

[`.github/workflows/release.yml`](../../.github/workflows/release.yml) resolves the version, runs typecheck + tests, builds on Windows (NSIS x64), macOS (DMG + zip, arm64 and x64 in one job) and Linux (AppImage + .deb x64), boots each packaged app once against a throwaway data folder, then creates the release as a **draft**, uploads everything, and only then publishes it. Updaters never see a release whose manifest points at a file that isn't there yet.

After a Stable release, bump `version` in `apps/desktop/package.json` (and the other workspace `package.json` files) to the released version so nightlies keep sorting above it. The version in `package.json` does not need to match a tag before you push it: CI stamps the tag's version into the build.

### What installed apps do

- 15 seconds after launch, every hour, and 15 seconds after the computer wakes, the app checks its track (`apps/desktop/src/updates/`).
- An update never downloads or installs by itself. The sidebar shows **Update available** → **Downloading…** → **Restart to update**, and **Settings → Updates** has the same actions plus the Stable/Nightly switch.
- Stable checks the release marked Latest and reads `latest*.yml`. Nightly reads the newest `-nightly.` prerelease and `nightly*.yml`. Downgrades are never offered, so switching Nightly → Stable takes effect at the next Stable release newer than the installed nightly.
- Before installing, the app closes the SQLite worker and RPC server, then runs the installer silently and relaunches. Student data in `<appData>/@hayzen/desktop/hayzen-data` is untouched. Installed and dev builds deliberately share that folder (and so can't run at the same time).
- Updates are off in dev (`pnpm dev`/`start`), in builds packaged with `--no-feed`, with `HAYZEN_DISABLE_AUTO_UPDATE=1`, and for Linux users running a loose binary instead of the AppImage or .deb.

### Signing (optional, but needed for a smooth first install)

Without certificates the workflow still ships working unsigned installers:

- **Windows** shows a SmartScreen warning on first install. Auto-updates work.
- **macOS** needs right-click → **Open** the first time, and an unsigned app **cannot update itself in place** (Squirrel.Mac refuses). Unsigned builds still check for updates, and **Get the update** opens the release page instead.

To sign, add these repository secrets (Settings → Secrets and variables → Actions). The workflow picks them up automatically:

| Secret                                                     | Used for                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`                     | Developer ID Application certificate (base64 `.p12`) and its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Notarization                                                          |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`                     | Windows code-signing certificate (base64 `.pfx`) and its password     |

### Building an installer locally

```bash
pnpm dist            # pnpm build + an installer for this OS into apps/desktop/release/
node apps/desktop/scripts/package.mjs --platform mac --arch arm64 --version 2.0.0 --no-feed
```

Smoke-test a packaged build without touching real student data:

```bash
HAYZEN_USER_DATA_DIR="$(mktemp -d)" HAYZEN_BENCHMARK_EXIT=1 apps/desktop/release/win-unpacked/Hayzen.exe
```

## Commit & History Discipline

- Keep commits **atomic and scoped** (`feat(core): ...`, `fix(server): ...`, `fix(web): ...`, `docs: ...`). Never squash unrelated features across packages into one commit.
- Update docs when durable architectural boundaries or contributor workflows change; do not append changelogs into internal design docs.

## Pre-Release Verification Checklist

Before cutting a release or tagging `main`:

1. **Full workspace check & desktop bundle sync:**
   ```bash
   pnpm typecheck
   pnpm test
   pnpm --filter @hayzen/desktop build
   pnpm build
   ```
   Confirm `apps/desktop/dist-electron/{main,preload,sqlite-worker,ai-service}.cjs` builds cleanly whenever `apps/server`, `apps/desktop`, or `packages/*` changed.
2. **Startup & memory budget profile:**
   ```bash
   node scripts/profile-memory.mjs
   ```
   Verify compiled bundle sizes, SQLite worker cold-start latency, and host RSS/heap usage against a temporary directory (never a live student `hayzen-data/` directory).
3. **Real Electron smoke & memory check:**
   ```bash
   HAYZEN_BENCHMARK_EXIT=1 pnpm --filter @hayzen/desktop start
   ```
   Confirm exit code `0`, `0` renderer console errors, `totalProcessCount <= 4`, and `readyToShowMs < 1000`.
4. **Security boundary sanity check:**
   - Confirm `/rpc` rejects missing tokens and untrusted `Origin` headers (covered by `apps/server/src/server.test.ts`).
   - Confirm `/mcp` is disabled by default (`403`).
   - Confirm the desktop server binds loopback (`127.0.0.1`) by default unless `HAYZEN_ALLOW_LAN=1` or `lan-pairing.enabled` is present, and paired tablet tokens stay restricted to the study-surface RPC allowlist.
   - Confirm no secrets or student PII exist anywhere in git history (`git log --stat`).
5. **Third-party notices:**
   - Verify [`THIRD-PARTY-NOTICES.md`](../../THIRD-PARTY-NOTICES.md) accurately credits MIT upstream inspirations and runtime dependencies without using third-party trademarks or branding.

## Triaging Community University PRs

When reviewing a new university manifest or connector PR:

1. Check that **zero student PII** (student IDs, names, real grades, cookies, tokens) appears in code, fixtures, or PR screenshots.
2. Verify all parsing logic is pure, deterministic, and covered by unit tests in `packages/core/src/`.
3. Verify any new Banner/portal sync runs sequentially and never follows global SSO logout redirects (`p_idm_logout` / `wsignout1.0`).
4. Confirm `listUniversitySummaries()` accurately reflects the school's capabilities (`lms`, `timetable`, `exams`, `officialGrades`, `degreeAudit`, `singleSso`).

## Handling Security Advisories

Follow [SECURITY.md](../../SECURITY.md) and [.github/SECURITY.md](../../.github/SECURITY.md):

- Reproduce against a temporary directory, never a live student install.
- Prepare the fix privately (with a regression test) before disclosing advisory details publicly.
- Update [SECURITY.md](../../SECURITY.md) in the same commit if a trust boundary changed.
