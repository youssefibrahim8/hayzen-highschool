---
name: test-hayzen-app
description: Verify a Hayzen change in the running app against throwaway data, and collect before/after evidence for the PR. Use for UI changes, browser verification, and checking that a fix works end to end.
---

# Test the Hayzen app

Every run uses a **throwaway** data folder. A real student's `hayzen-data` folder is out of bounds for any test.

## 1. Static checks

Run `pnpm check` from the repo root. It is what CI runs before the build: format, lint, typecheck, unit tests. `pnpm fmt` fixes formatting. Done when it exits 0.

## 2. Drive the web app

Most UI runs the same in a browser as in Electron. The [ux-explore harness](../../../scripts/ux-explore/README.md) gives you a real local server on a throwaway folder and a headless browser. Lane 1 serves `http://127.0.0.1:5181/`:

```bash
scripts/ux-explore/ux.sh 0 install-browser chromium   # once per machine
scripts/ux-explore/lane.sh 1 start                     # builds the lane's web UI on first start
scripts/ux-explore/ux.sh 1 open http://127.0.0.1:5181/
scripts/ux-explore/ux.sh 1 snapshot                    # accessibility tree with refs like e14
```

On the Welcome screen, choose **Explore sample data first** for a realistic semester. Then reach the changed screen with `click`, `fill`, `press`, re-running `snapshot` after each action because refs change. Check `ux.sh 1 console` after the flow: an error or warning there is a finding. For persistence, run `lane.sh 1 restart` (data kept) and look again. After changing app code, `lane.sh 1 build` then `restart`.

Done when you have seen the changed behavior work in the app, and the console is clean on that flow.

## 3. Electron-only features

University sign-in windows, OS notifications, file dialogs, and auto-update exist only in the desktop build. Run it on a throwaway profile:

```bash
pnpm build
HAYZEN_USER_DATA_DIR="$(mktemp -d)" pnpm --filter @hayzen/desktop start
```

A real university sign-in needs a student's account, so a connector change rests on its parser tests with anonymized fixtures, plus the student's own report.

## 4. Evidence and cleanup

For UI changes, take before and after shots (`ux.sh 1 screenshot --filename=<scratch dir>/after.png`, with `git stash` for the before) and upload them to the PR description. The PR rules check fails on screenshots committed outside the app's asset folders. Stop the lane with `lane.sh 1 stop`.
