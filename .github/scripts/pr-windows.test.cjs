const test = require("node:test");
const assert = require("node:assert/strict");
const { decide, CONFLICT_IDLE_MS, NOTICE_MS } = require("./pr-windows.cjs");

const NOW = Date.parse("2026-12-17T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

function pr({
  labels = [],
  mergeable = "MERGEABLE",
  updatedAgo = 0,
  association = "CONTRIBUTOR",
  bot = false,
  labeled = [],
} = {}) {
  return {
    number: 1,
    mergeable,
    baseRefName: "main",
    updatedAt: ago(updatedAgo),
    authorAssociation: association,
    author: { __typename: bot ? "Bot" : "User", login: "someone" },
    labels: { nodes: labels.map((name) => ({ name })) },
    timelineItems: {
      nodes: labeled.map(([name, msAgo]) => ({ createdAt: ago(msAgo), label: { name } })),
    },
  };
}

test("an outside PR that conflicts is asked to rebase", () => {
  assert.equal(decide(pr({ mergeable: "CONFLICTING" }), NOW), "request-rebase");
});

test("maintainer and bot PRs are never asked to rebase", () => {
  assert.equal(decide(pr({ mergeable: "CONFLICTING", association: "OWNER" }), NOW), "skip");
  assert.equal(decide(pr({ mergeable: "CONFLICTING", bot: true }), NOW), "skip");
});

test("an unknown mergeable state waits", () => {
  assert.equal(decide(pr({ mergeable: "UNKNOWN" }), NOW), "skip");
  assert.equal(
    decide(
      pr({ labels: ["needs-rebase"], mergeable: "UNKNOWN", updatedAgo: CONFLICT_IDLE_MS * 2 }),
      NOW,
    ),
    "skip",
  );
});

test("a rebased PR loses the label", () => {
  assert.equal(
    decide(pr({ labels: ["needs-rebase"], mergeable: "MERGEABLE" }), NOW),
    "clear-rebase",
  );
});

test("a conflicting PR closes only after 7 idle days", () => {
  const base = { labels: ["needs-rebase"], mergeable: "CONFLICTING" };
  assert.equal(decide(pr({ ...base, updatedAgo: CONFLICT_IDLE_MS - 1 }), NOW), "skip");
  assert.equal(decide(pr({ ...base, updatedAgo: CONFLICT_IDLE_MS }), NOW), "close-conflict");
});

test("a closing notice closes after 72 hours with no activity", () => {
  const labeled = [["triage:closing", NOTICE_MS]];
  assert.equal(
    decide(pr({ labels: ["triage:closing"], labeled, updatedAgo: NOTICE_MS }), NOW),
    "close-notice",
  );
  assert.equal(
    decide(
      pr({
        labels: ["triage:closing"],
        labeled: [["triage:closing", NOTICE_MS - 1]],
        updatedAgo: NOTICE_MS - 1,
      }),
      NOW,
    ),
    "skip",
  );
});

test("activity after the notice clears it", () => {
  const labeled = [["triage:closing", NOTICE_MS]];
  assert.equal(
    decide(pr({ labels: ["triage:closing"], labeled, updatedAgo: 60_000 }), NOW),
    "clear-notice",
  );
});

test("the closing notice applies to maintainer-labeled PRs from anyone", () => {
  const labeled = [["triage:closing", NOTICE_MS]];
  assert.equal(
    decide(
      pr({ labels: ["triage:closing"], labeled, updatedAgo: NOTICE_MS, association: "OWNER" }),
      NOW,
    ),
    "close-notice",
  );
});

test("a notice with no label event is left alone", () => {
  assert.equal(decide(pr({ labels: ["triage:closing"] }), NOW), "unknown-notice");
});

test("keep-open overrides both windows", () => {
  const labeled = [["triage:closing", NOTICE_MS]];
  assert.equal(
    decide(
      pr({ labels: ["triage:closing", "triage:keep-open"], labeled, updatedAgo: NOTICE_MS }),
      NOW,
    ),
    "skip",
  );
  assert.equal(
    decide(
      pr({
        labels: ["needs-rebase", "triage:keep-open"],
        mergeable: "CONFLICTING",
        updatedAgo: CONFLICT_IDLE_MS,
      }),
      NOW,
    ),
    "skip",
  );
});
