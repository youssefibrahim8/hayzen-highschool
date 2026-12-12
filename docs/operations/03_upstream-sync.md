# Upstream Sync

Hayzen Highschool is a downstream of [Hayzen](https://github.com/omaribrahim6/hayzen). New upstream work comes in by **merging** `upstream/main`, never rebasing, so history stays shared and each sync only touches what changed.

## Automatic

[`.github/workflows/upstream-sync.yml`](../../.github/workflows/upstream-sync.yml) runs daily (and on demand from the Actions tab):

1. If `main` already contains upstream `main`, it closes any open sync PR and stops.
2. Otherwise it test-merges upstream into `main` and, if that merges cleanly, runs `pnpm typecheck` and `pnpm test` on the result.
3. It force-pushes upstream `main` to the `upstream-sync` branch and opens or updates one PR into `main`, saying whether it merges cleanly and whether the checks passed. If it conflicts, it lists the files.

Merge that PR with **Create a merge commit**. Squash or rebase drops upstream's history, and every later sync would then conflict.

The repo setting *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests* must stay on, or the workflow can't open the PR.

### Optional `UPSTREAM_SYNC_TOKEN`

The built-in Actions token can't push commits that edit `.github/workflows/`, and PRs it opens don't start other workflows (CI). If upstream changes a workflow file, the run opens an issue asking for a manual sync. To have it handle that too, add a fine-grained personal access token for this repo only (Contents, Pull requests, Workflows: read and write) as the `UPSTREAM_SYNC_TOKEN` Actions secret.

Upstream workflow changes deserve a look anyway: a new upstream workflow starts running here once merged. Release stays disabled in this repo's Actions settings, so upstream edits to `release.yml` don't publish anything.

## By hand (conflicts)

```sh
git fetch upstream
git switch -c sync/upstream origin/main
git merge upstream/main          # fix conflicts, keeping the high-school behaviour
pnpm install && pnpm typecheck && pnpm test
pnpm --filter @hayzen/desktop build
git commit                       # the merge commit
git push origin sync/upstream:main
```

Places that usually conflict: `packages/core/src/universities.ts` and `sso.ts` (school level, Classroom), `apps/server/src/ai/service.ts` (school-level prompt), `apps/server/src/rpc/ws-server.ts` (Classroom in `university.syncAll`), the sidebar and connect sheet (school wording, hidden degree screens), and README / SECURITY.
