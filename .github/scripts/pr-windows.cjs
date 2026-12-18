// The two time windows in CONTRIBUTING.md, run by .github/workflows/pr-windows.yml once a day:
//   - conflict window: an outside PR that conflicts with its base gets `needs-rebase` and a comment;
//     if it still conflicts after 7 days with no activity, it is closed.
//   - closing notice: the maintainer adds `triage:closing` with a comment naming the broken rule;
//     the PR closes 72 hours later unless there is activity, which removes the label.
// `triage:keep-open` exempts a PR from both. Reads only PR metadata; never checks out PR code.
// Adapted from t3code .github/scripts/pr-limits.cjs (MIT).

const HOUR_MS = 60 * 60 * 1000;
const CONFLICT_IDLE_MS = 7 * 24 * HOUR_MS;
const NOTICE_MS = 72 * HOUR_MS;
// GitHub stamps a label event and the PR's updatedAt a second or two apart.
const SAME_MOMENT_MS = 15_000;
// Keeps a first run over a backlog from flooding watchers or GitHub's comment rate limit.
const MAX_WRITES_PER_RUN = 50;
const WRITE_PAUSE_MS = 1_000;
// GitHub computes mergeability lazily; asking starts it. Wait once, then leave the rest for tomorrow.
const MERGEABLE_WAIT_MS = 120_000;

const REBASE_LABEL = "needs-rebase";
const CLOSING_LABEL = "triage:closing";
const KEEP_OPEN_LABEL = "triage:keep-open";
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const LIST_QUERY = `
  query ($owner: String!, $repo: String!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequests(states: OPEN, first: 50, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number
          mergeable
          baseRefName
          updatedAt
          authorAssociation
          author { __typename login }
          labels(first: 50) { nodes { name } }
          timelineItems(itemTypes: [LABELED_EVENT], last: 20) {
            nodes { ... on LabeledEvent { createdAt label { name } } }
          }
        }
      }
    }
  }`;

const RECHECK_QUERY = `
  query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        state
        mergeable
        updatedAt
        labels(first: 50) { nodes { name } }
      }
    }
  }`;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function labeledAt(pr, name) {
  const last = pr.timelineItems.nodes.filter((event) => event.label?.name === name).at(-1);
  return last ? Date.parse(last.createdAt) : undefined;
}

// The whole policy. Activity is anything that moves the PR's updatedAt: a push, a comment, a
// review, a label. Nobody can set that time directly, so nothing here trusts the author.
function decide(pr, now) {
  const labels = new Set(pr.labels.nodes.map((label) => label.name));
  if (labels.has(KEEP_OPEN_LABEL)) return "skip";
  const updatedAt = Date.parse(pr.updatedAt);

  if (labels.has(CLOSING_LABEL)) {
    const since = labeledAt(pr, CLOSING_LABEL);
    if (since === undefined) return "unknown-notice";
    if (updatedAt - since > SAME_MOMENT_MS) return "clear-notice";
    return now - since >= NOTICE_MS ? "close-notice" : "skip";
  }

  const outside =
    !TRUSTED_ASSOCIATIONS.has(pr.authorAssociation) && pr.author?.__typename !== "Bot";
  if (labels.has(REBASE_LABEL)) {
    if (!outside || pr.mergeable === "MERGEABLE") return "clear-rebase";
    // Activity restarts the seven days and keeps the label, so a PR is asked to rebase once.
    const idle = now - updatedAt >= CONFLICT_IDLE_MS;
    return idle && pr.mergeable === "CONFLICTING" ? "close-conflict" : "skip";
  }
  return outside && pr.mergeable === "CONFLICTING" ? "request-rebase" : "skip";
}

function guideLink(context, anchor) {
  return `https://github.com/${context.repo.owner}/${context.repo.repo}/blob/main/CONTRIBUTING.md#${anchor}`;
}

async function removeLabel(github, context, number, name) {
  try {
    await github.rest.issues.removeLabel({ ...context.repo, issue_number: number, name });
  } catch (error) {
    if (error.status !== 404) throw error;
  }
}

async function act(github, context, pr, action) {
  const { number, baseRefName: base } = pr;
  const comment = (body) =>
    github.rest.issues.createComment({ ...context.repo, issue_number: number, body });
  const close = () =>
    github.rest.pulls.update({ ...context.repo, pull_number: number, state: "closed" });

  switch (action) {
    case "request-rebase":
      // The comment goes first: a label without it would start a clock nobody was told about.
      await comment(
        `This PR conflicts with \`${base}\`. Rebase it or merge \`${base}\` into it. If it still conflicts after 7 days with no activity, it will be closed automatically. See the [conflict window](${guideLink(context, "conflict-window")}).`,
      );
      await github.rest.issues.addLabels({
        ...context.repo,
        issue_number: number,
        labels: [REBASE_LABEL],
      });
      return;
    case "clear-rebase":
      return removeLabel(github, context, number, REBASE_LABEL);
    case "clear-notice":
      return removeLabel(github, context, number, CLOSING_LABEL);
    case "close-conflict":
      await comment(
        `Closing: this PR still conflicts with \`${base}\` and has had no activity for 7 days since the rebase request. Rebase the branch and reopen it, or open a new PR that links this one. See the [conflict window](${guideLink(context, "conflict-window")}).`,
      );
      await close();
      // Without this, a maintainer's reopen would be closed again by the next run.
      return removeLabel(github, context, number, REBASE_LABEL);
    case "close-notice":
      await comment(
        `Closing: 72 hours have passed since the notice above with no activity on this PR. Address the notice and comment here, or open a focused replacement PR that links this one. See [when your PR is closed](${guideLink(context, "when-your-pr-is-closed")}).`,
      );
      await close();
      return removeLabel(github, context, number, CLOSING_LABEL);
    default:
      throw new Error(`Unknown action ${action}`);
  }
}

async function sweep({ github, context, core, dryRun }) {
  const repo = { owner: context.repo.owner, repo: context.repo.repo };
  const list = async () => {
    const prs = [];
    for (let cursor = null; ;) {
      const page = (await github.graphql(LIST_QUERY, { ...repo, cursor })).repository.pullRequests;
      prs.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return prs;
      cursor = page.pageInfo.endCursor;
    }
  };

  let prs = await list();
  if (prs.some((pr) => pr.mergeable === "UNKNOWN")) {
    await pause(MERGEABLE_WAIT_MS);
    prs = await list();
  }

  const now = Date.now();
  const count = {};
  let writes = 0;
  for (const pr of prs) {
    let action = decide(pr, now);
    if (action === "skip") continue;
    if (action === "unknown-notice") {
      core.warning(`#${pr.number}: cannot tell when ${CLOSING_LABEL} was added, leaving it open.`);
      continue;
    }
    if (writes >= MAX_WRITES_PER_RUN) break;
    if (action.startsWith("close")) {
      // The list is minutes old by now. Closing is the one step worth a second look.
      const fresh = (await github.graphql(RECHECK_QUERY, { ...repo, number: pr.number })).repository
        .pullRequest;
      if (fresh.state !== "OPEN") continue;
      action = decide({ ...pr, ...fresh }, now);
      if (!action.startsWith("close")) continue;
    }

    count[action] = (count[action] ?? 0) + 1;
    core.info(`#${pr.number} ${action}${dryRun ? " (dry run)" : ""}`);
    if (dryRun) continue;
    await act(github, context, pr, action);
    writes += 1;
    await pause(WRITE_PAUSE_MS);
  }

  const summary = Object.entries(count).map(([action, n]) => `${n} ${action}`);
  core.info(
    `${dryRun ? "Dry run. " : ""}${prs.length} open PRs read: ${summary.join(", ") || "nothing to do"}.`,
  );
  return count;
}

module.exports = { decide, sweep, CONFLICT_IDLE_MS, NOTICE_MS };
