<!--
Read CONTRIBUTING.md before opening a PR. Solve one underlying problem (or add one university/driver) per PR.
Use a conventional commit title in plain language, e.g. "feat(core): add McGill Minerva Banner manifest"
or "fix(server): handle Banner SESSID rotation on exam schedule fetch".
-->

## Problem

<!-- Explain the problem or student job in a sentence or two. Include reproduction steps or university portal details where relevant. -->

## Change

<!-- Explain how this PR solves it. If changes span contracts, core, server, desktop, and web, note why each piece is needed. -->

## Scope

<!-- Link the related issue or university request, or state why this is a focused standalone fix/university manifest. -->

## Verification

<!-- Describe the focused commands, unit tests, and manual checks you ran and what you observed.
"Tests pass" alone is not sufficient. Repro output or before/after captures are fine evidence for a
narrow fix that doesn't warrant a permanent test ("Tests kept: none" and why). State anything you could not check.
For UI changes, upload before/after screenshots to GitHub (never commit PR-only screenshots).
Confirm that no student PII, student IDs, real grades, cookies, or API tokens appear in code, fixtures, or logs. -->

- [ ] No student PII, credentials, cookies, or tokens committed in code or test fixtures.
- [ ] Verified with `pnpm check` and `pnpm build`.

<!-- If a coding agent wrote any of this, end with the model and harness, e.g. "Claude Opus 5.5 via Claude Code". -->
