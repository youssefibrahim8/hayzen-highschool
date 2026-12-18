# Contributing to Hayzen

Hayzen is an open-source, 100% free, local-first academic workspace for university students. Our goal is to let a student at **any university** sign in once and give themselves (and their AI assistant of choice) complete, deterministic knowledge of their semester.

Review capacity is limited, so focused, well-verified PRs move fastest.

## What we welcome

1. **University manifests & connector drivers.** Adding your university to [`packages/core/src/universities.ts`](packages/core/src/universities.ts) or building a reusable LMS / SIS / degree-audit driver (Canvas, Moodle, Workday, PeopleSoft, DegreeWorks, etc.) is the highest-impact contribution you can make. Start with [docs/internals/02_university-connectors.md](docs/internals/02_university-connectors.md) and [CONTRIBUTING-UNIVERSITIES.md](CONTRIBUTING-UNIVERSITIES.md).
2. **Bug fixes & parser edge cases.** Broken grade rules, timetable/exam date parsing bugs, SSO edge cases, crashes, regressions, and RAM/startup regressions.
3. **Focused improvements.** Open a Discussion or Issue first before spending time on large UI overhauls, new database schemas, or heavy native dependencies so we stay aligned on the architecture.

## The best way to help

Not every contribution is code. These save the maintainer the most time:

- **Confirm a bug.** If an open issue happens to you too, comment with your university, OS, and Hayzen version. If it no longer happens on the latest release, say so and give the version.
- **Flag duplicates.** Comment on the newer issue or PR with a link to the original.
- **Test an open PR.** A comment saying you tried a PR and what you saw is worth more than a second PR for the same problem. Search open PRs before you start.
- **Test your university.** If your school is supported, sync it and report what's missing or wrong.

Feature ideas go in [Discussions](https://github.com/omaribrahim6/hayzen/discussions), bugs in issues.

## How PRs get merged

Anyone can open issues and PRs. Only the lead maintainer ([@omaribrahim6](https://github.com/omaribrahim6)) reviews and merges them. A PR that follows every rule below can still be closed: we do not owe a review or a merge.

To merge, a PR needs:

- the maintainer's approving review (see [.github/CODEOWNERS](.github/CODEOWNERS)),
- a passing **Typecheck, Test & Build** check (it also checks formatting and lint),
- a passing **PR rules** check (see below),
- a passing **Dependency review** check: no new dependency with a known high or critical vulnerability, and no Playwright, Puppeteer, or other second browser binary,
- no new high or critical **CodeQL** security alerts,
- every review conversation resolved.

PRs are also labeled `size:XS` to `size:XXL` by changed lines. Smaller PRs get reviewed sooner.

PRs are squash-merged, so the PR title becomes the commit on `main`.

### 5 open PRs per person

You can have 5 open PRs at a time, drafts included. A 6th is closed automatically when you open it. Once one of your PRs is merged or closed, reopen it.

### Follow the PR template

The **PR rules** check fails until:

- the title is a [conventional commit title](#conventional-commits), e.g. `fix(server): handle Banner SESSID timeout`,
- the **Problem**, **Change**, **Scope**, and **Verification** sections of the [PR template](.github/pull_request_template.md) are filled in,
- both checklist items are ticked,
- no screenshots or recordings are committed outside the app's asset folders.

Edit the title or description, or push a fix, and the check reruns on its own.

## Rules for every PR

### One problem per PR

Solve one underlying problem or add one university/driver per PR. Include everything that change needs across contracts, core, server, desktop, web, tests, and docs. Unrelated cleanups and refactors belong in separate PRs.

### Respect the core architecture

Before writing code, read [AGENTS.md](AGENTS.md) and [docs/internals/01_architecture.md](docs/internals/01_architecture.md):

- **Code computes, AI interprets.** Grade math, CGPA projections, free-slot finding, and title cleaning must be deterministic in `@hayzen/core` with unit tests.
- **No direct AI mutation.** Any AI-proposed edit must become a pending Inbox `Change` with transactional undo.
- **No secrets in renderer, logs, or LLM context.** API keys and OAuth tokens live strictly in `SecretStore`.
- **Low RAM & fast startup.** Never introduce Playwright, Puppeteer, secondary Chromium binaries, or heavy synchronous work on startup.

### Never commit student PII or credentials

When contributing a university parser or bug fix:

- **Never** commit real student IDs, names, email addresses, grades, balances, cookies, session tokens, or raw personal HTML dumps.
- Strip all personal values from HTML fixtures before adding them to unit tests.

### Show that it works

In your PR description, explain what changed, how you verified it, and what you observed. `"Tests pass"` alone is not enough.

- Run `pnpm check` (format, lint, typecheck, and tests, the same as CI) and `pnpm build`. `pnpm fmt` fixes formatting.
- For UI changes, attach before/after screenshots (or a short recording for motion/interaction changes) directly to the GitHub PR. Never commit PR-only screenshots into git.
- A narrow fix doesn't always need a permanent test. Repro output or before/after captures are fine evidence; say "Tests kept: none" and why. State anything you could not check.
- Touching Windows-specific code? Run the [Windows test lane](.github/workflows/windows-tests.yml) on your branch: `gh workflow run windows-tests.yml --ref <branch>`.

### Say which model did the work

If a coding agent wrote any of the PR, end the description with the model and harness, e.g. "Claude Opus 5.5 via Claude Code". Agent PRs are welcome; they get the same review as anyone's. Agents can follow [`.agents/skills/test-hayzen-app`](.agents/skills/test-hayzen-app/SKILL.md) to verify UI changes.

<a id="conflict-window"></a>

### Keep your PR mergeable

A PR that conflicts with `main` gets a `needs-rebase` label and a comment. If it still conflicts after 7 days with no activity, it is closed. Rebase or merge `main` to clear the label.

### Conventional commits

Use clear, atomic, conventional commit titles in plain language:

- `feat(core): add McGill Minerva Banner manifest`
- `fix(server): handle Banner SESSID timeout without triggering SSO logout`
- `fix(web): preserve composer draft when switching threads`

## When your PR is closed

A PR that breaks a rule above gets a comment naming the rule and how to fix it, plus a `triage:closing` label. It closes 72 hours later. A reply or a push in that time removes the label and sends it back for another look.

After it is closed, fix the problem and comment on the PR, or open a focused replacement PR that links the old one.

## Bans

Accounts that spam the repository with automation, open a second account to get around a limit, or make reviewing harder (repeated pings, fights over a closure) are blocked. The [Code of Conduct](CODE_OF_CONDUCT.md) applies everywhere.

## Forks and branding

The MIT license covers the code, not the Hayzen name, logo, or folder mascot. Students give Hayzen their university sign-in, so a fork must use its own name and branding and say clearly that it is unofficial. See [TRADEMARK.md](TRADEMARK.md).

## Reporting bugs & requesting universities

- **Bugs:** Use the [Bug report](.github/ISSUE_TEMPLATE/bug_report.yml) form. Search open issues first to avoid duplicates. If you use a coding agent (Claude Code, Codex, Antigravity), it can investigate for you and draft the issue: see [Troubleshooting](docs/user/troubleshooting.md#let-your-coding-agent-investigate).
- **Waiting on you:** An issue labeled `needs more info` closes 7 days after the label is added if nobody replies. Any reply keeps it open.
- **New universities:** Use the [University integration request](.github/ISSUE_TEMPLATE/university_request.yml) form, or open a PR directly using [CONTRIBUTING-UNIVERSITIES.md](CONTRIBUTING-UNIVERSITIES.md).
- **Security vulnerabilities:** Do **not** open a public issue. Follow [.github/SECURITY.md](.github/SECURITY.md).

## Development setup

See the [development runbook](docs/operations/00_development.md) for prerequisites, local dev commands, Windows notes, and memory profiling.
