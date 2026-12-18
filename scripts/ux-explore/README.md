# UX explore: agent-driven student testing

A dev-only harness for having agents use Hayzen the way a student would (click everything, reload,
restart, resize) and report bugs and annoyances. It is not part of the pnpm workspace or the app, and it
commits no dependency manifest: `ux.sh` fetches a pinned `@playwright/cli` through `npx` on demand, so the
"no Playwright" rule and the Dependency review check still hold.

Each **lane** is one tester's isolated copy of the app: a real local server on a throwaway data dir, a web
build that points at it, and a headless browser session. Lane `n` serves the app at
`http://127.0.0.1:518n/`. All state lives under `${UX_RUN_DIR:-$TMPDIR/hayzen-ux}`, never in a real
`hayzen-data` folder. Electron-only features (university sign-in windows, OS notifications) are absent.

## Setup (once)

```bash
scripts/ux-explore/ux.sh 0 install-browser chromium
```

## Run

```bash
scripts/ux-explore/lane.sh 1 start          # builds the lane's web UI on first start
scripts/ux-explore/ux.sh 1 open http://127.0.0.1:5181/
scripts/ux-explore/ux.sh 1 snapshot         # accessibility tree with refs (e14)
scripts/ux-explore/ux.sh 1 click e14
scripts/ux-explore/lane.sh 1 restart        # quit and reopen, data kept
scripts/ux-explore/lane.sh 1 reset          # wipe data, first run again
scripts/ux-explore/lane.sh 1 stop
```

After changing app code, run `lane.sh n build` again before `restart`.

## Delegating to testers

Start one lane per tester (2-4 fit in 8 GB of RAM), then give each agent: its lane number, the
[BRIEF.md](BRIEF.md) path (environment, rules, what to look for, report format) and a scope (for example
"Courses, grades, Inbox" or "dialogs, navigation abuse, small windows"). Reports land in
`$UX_RUN_DIR/reports/laneN.md`. Verify each finding in the code before fixing it; testers do reproduce
twice, but they can misread intent.
