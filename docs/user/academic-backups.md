# Encrypted academic snapshots

The local Hayzen source checkout includes a CLI for encrypting an academic snapshot and checking what is inside. It does **not** restore a database, merge workspaces, or replace a live installation.

## Make a copy

1. In Hayzen, open **Settings → Data → Export JSON**. Save the export in a private local folder. This original file is **unencrypted**. Creating the archive does not remove or encrypt that source file.
2. In a terminal, from a Hayzen checkout with dependencies installed, provide the source and a **new** local destination:

   ```bash
   pnpm --filter @hayzen/server backup create --input /path/export.json --output /path/academic.hayzen-backup
   ```

3. Enter and confirm a strong passphrase in the terminal. It is not echoed. Use a password manager or a long, randomly generated passphrase; Hayzen cannot recover it. Never add the passphrase to a command or a shell history entry. Noninteractive use reads one UTF-8 line from private standard input and does not prompt; only use that mode if stdin itself is protected.

The new file can be created only on a local filesystem with hard-link support; Hayzen refuses to overwrite an existing path. The archive operation does not follow input-file symbolic links or read other directories. There is no cloud upload. Keep the passphrase separate from the archive. Review how you want to handle your original unencrypted JSON.

## Verify and preview

```bash
pnpm --filter @hayzen/server backup preview --input /path/academic.hayzen-backup
pnpm --filter @hayzen/server backup preview --input /path/academic.hayzen-backup --compare /path/new-export.json
```

Preview reports the campus and term label and counts for the verified record types. It shows whether a matching demo/real campus and term label has different counts in a selected comparison export. Matching counts do not mean individual records are identical. There is no destination argument or workspace write. Keep preview output private, as it includes your campus and term labels. A wrong passphrase or damaged encrypted data cannot produce a report.

## What's included

- Course names and codes, assessment titles/timing/numeric grade fields, class meeting and exam times, transcript rows, tasks, and selected degree audit facts.
- The current export only. If you already have a standalone JSON snapshot produced by Hayzen's `terms.read` operation, use an explicit `--archive /path/term.json` for each archived term you choose. **Export JSON does not automatically include old terms.** The directory or database is never scanned for them. Demo and real snapshots cannot be combined.
- No settings, provider/account data, keychain, browser state, source URLs, feedback, free-form notes, attachment files, notebooks, ink, flashcards, or chat history. Ordinary record names are kept; the backup is not a redaction system for anything someone types into a record name.

Each supplied export may be at most 12 MiB; the projected encrypted payload is capped at 8 MiB and there may be at most 20 explicitly selected archived terms. This version is bounded rather than a streaming full vault. It does not execute a restore, even to an empty workspace. Full notebook/attachment migration and atomic replacement or merge remain separate work.

The version 1 format uses AES-256-GCM with a fresh random 96-bit nonce, a 128-bit authentication tag and authenticated format header. A fresh random 128-bit salt is used by Node’s asynchronous scrypt (`N=131072, r=8, p=1`). Only after authentication does the preview parse the academic inventory and verify each snapshot’s SHA-256 digest. See [Node’s crypto API](https://nodejs.org/docs/latest-v24.x/api/crypto.html), [RFC 5116](https://www.rfc-editor.org/rfc/rfc5116), and [RFC 7914](https://www.rfc-editor.org/rfc/rfc7914).
