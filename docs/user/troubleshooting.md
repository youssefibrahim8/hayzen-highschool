# Troubleshooting

## My university says "needs sign-in" or sync stopped

Your university session expired. Click the **University** pill at the bottom of the sidebar, or open **Settings → University**, and click **Sign in & sync**. Hayzen never fakes a successful sync, so this shows up as soon as the session ends.

If sign-in works but sync still fails, your university's portal may have changed. That's a bug: please report it (see below).

## Hayzen doesn't find Claude Code, Codex, or Antigravity

Hayzen looks for `claude`, `codex`, and `agy` on your computer. Check that the CLI runs in a new terminal and that you are signed in to it, then restart Hayzen. You can always pick another provider in **Settings → AI providers**.

If Codex receives the printed text but not the picture from a lasso selection, update the official Codex CLI and choose a model that accepts images. Older Codex installations, and Claude Code and Antigravity through their current Hayzen integrations, are text-only. Using Codex this way still uses your existing Codex login and allowance. It does not use a separate Hayzen account.

## My iPad can't connect

Your computer and iPad must be on the same Wi-Fi (or Tailscale) network. If your computer's firewall asked about Hayzen, allow it on private networks. Then click **Show QR code** again in **Settings → iPad & Tablets**: each code works once and expires after 5 minutes.

## Windows or macOS warns about the installer

See [Install & Update](./README.md#install--update) in the user guide.

## Where is my data?

Everything stays on your computer, in:

- **Windows:** `%APPDATA%\@hayzen\desktop\hayzen-data\`
- **macOS:** `~/Library/Application Support/@hayzen/desktop/hayzen-data/`
- **Linux:** `~/.config/@hayzen/desktop/hayzen-data/`

## Reporting a problem

Search [existing issues](https://github.com/omaribrahim6/hayzen/issues?q=is%3Aissue) first. If yours is there, add your university, OS, and Hayzen version (from **Settings → Updates**) in a comment. Otherwise use the [bug report form](https://github.com/omaribrahim6/hayzen/issues/new?template=bug_report.yml).

Never paste your student ID, grades, passwords, cookies, or API keys into an issue.

## Let your coding agent investigate

If you use Claude Code, Codex, or Antigravity, it can investigate for you: read Hayzen's source for your version, capture the error, check known issues, and draft a report. It asks before changing anything or posting. Open your agent in any folder and paste:

```text
Hayzen isn't working right on this computer. Follow the triage playbook at
https://raw.githubusercontent.com/omaribrahim6/hayzen/main/.github/triage/PLAYBOOK.md
```

The playbook keeps your academic data private: the agent may read your settings and the sample data, but never your grades, course data, or saved keys.
