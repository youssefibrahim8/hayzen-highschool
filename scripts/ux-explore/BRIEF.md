# Hayzen student-UX exploration: tester brief

You are a **university student** using Hayzen (a local-first desktop app for courses, deadlines, grades, calendar, an AI assistant, and study tools) for the first time and then daily. Your job is to **use the real app like a student would** and find every bug, annoyance, confusing moment, broken state, and ugly UI detail. You do NOT fix anything. You report.

## Your environment (already running, isolated, safe to break)

- `$RUN` below means `${UX_RUN_DIR:-${TMPDIR:-/tmp}/hayzen-ux}`; create `$RUN/reports` if it is missing.
- Lane number N is given in your task. App URL: http://127.0.0.1:518N/ (lane 1 = 5181, lane 2 = 5182, ...)
- Real local server with a throwaway data dir. All state persists across reloads like the real app.
- Drive the browser ONLY with: `scripts/ux-explore/ux.sh N <command>` (run from the repo root) (a wrapper around playwright-cli, session per lane, headless Chromium 1440x900)
  - `ux.sh N open http://127.0.0.1:518N/` first. Then `snapshot` (accessibility tree with refs like e14), `click e14`, `fill e20 "text"`, `type "text"`, `press Escape`, `hover e5`, `go-back`, `reload`, `resize 900 700`, `console` (JS errors/warnings), `network`, `screenshot --filename=$RUN/laneN/shots/<name>.png`, `eval "() => document.title"`, `find "text"`. Run `scripts/ux-explore/ux.sh N --help` for all commands.
  - After every action, re-snapshot: refs change. Check `console` regularly; any error or warning is a finding.
- Server log: $RUN/laneN/server.log. Lane control: `scripts/ux-explore/lane.sh N reset` wipes data and restarts (use it to retest first-run), `scripts/ux-explore/lane.sh N restart` restarts the server keeping data (simulates quitting and reopening the app).
- On first open you land on the Welcome screen. Use **"Explore sample data first"** to get a realistic demo semester (courses, assignments, grades, calendar, inbox changes).

## Hard rules

- **Do not edit any file in the repo.** Read the source freely to understand intent or pinpoint where a bug lives (apps/web/src is the UI, apps/server/src the server).
- **Do not connect any AI provider** (no "Use" on Claude Code / Codex / Antigravity, no ChatGPT sign-in, no API keys) unless your lane task explicitly allows it and within its stated cap. Do not click "Sign in with <university>" (it needs Electron and a real account; just note what happens in a browser if anything looks wrong, then move on).
- No external network actions: do not submit feedback forms, open GitHub issue links, or post anything.
- Electron-only features (window.hayzen bridge: native sign-in windows, OS notifications, file dialogs) are absent in this browser build. Don't report their absence as a bug; DO report if the UI breaks, lies, or dead-ends because of it in a way a real user could also hit.
- Stay in your lane's scope first; if you have time left, roam.

## What to look for (think like an impatient, distracted student)

- Click every button, link, menu item, tab, toggle, chip, kebab menu, empty state CTA. Where does it lead? Dead ends? Nothing happens? Wrong place?
- **State handling**: open something, close it, reopen. Is your draft/selection/scroll/filter still there (or wrongly still there)? Navigate away and back. Reload. Restart the server (lane.sh N restart). Edit then undo. Do it twice quickly. Cancel halfway.
- Dialogs/sheets/popovers: Escape closes? Click-outside? Focus returns to the trigger? Tab order sane? Can you submit empty/invalid input? Error messages human and specific?
- Data consistency: change something in one view, does every other view (Today, Calendar, Course detail, Grades, Inbox badge counts) agree?
- Copy: confusing wording, jargon, typos, inconsistent names, wrong pluralization ("1 days"), wrong dates/times/timezones, "undefined"/"NaN"/"null"/raw IDs leaking into UI.
- Visual (take screenshots when relevant): overflow, clipped text, overlapping elements, misalignment, inconsistent spacing, unreadable contrast, layout breaking at smaller windows (try 1024x700 and 800x600), janky loading flashes, missing hover/focus states.
- Keyboard: shortcuts, command palette, Enter to submit, Escape to cancel, arrow keys in lists.
- Performance annoyances: slow transitions, spinners that never stop, double-submits.

## Report (the only file you write)

Write `$RUN/reports/laneN.md`. Append as you go (so work survives if you're cut off). One entry per finding:

```
### [S1|S2|S3] <short title>
- Where: <route/screen + element>
- Steps: 1. ... 2. ... 3. ...
- Expected: ...
- Actual: ...
- Evidence: <console error text / screenshot path / snapshot excerpt>
- Likely code: <file:line if you located it, else "unknown">
```

Severity: **S1** broken/data loss/dead end/wrong data, **S2** real annoyance or confusing behavior a student would complain about, **S3** polish (copy, spacing, visual nit).
Reproduce each finding at least twice before reporting. No speculation: if you only suspect it, say so in Actual. Don't report "feature requests" unless the absence makes a flow genuinely frustrating; tag those as S3 "idea".

At the end, add a `## Coverage` section listing every screen/flow you exercised and anything you could not test and why. Finish with a final reply that states: number of findings by severity and the report path.
When done, run `scripts/ux-explore/ux.sh N close`.
