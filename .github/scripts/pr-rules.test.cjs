const test = require("node:test");
const assert = require("node:assert/strict");
const { check, strayMedia } = require("./pr-rules.cjs");

const BODY = `## Problem
Banner sessions expire.
## Change
Refresh SESSID.
## Scope
Fixes #1.
## Verification
Synced twice.
- [x] No student PII, credentials, cookies, or tokens committed in code or test fixtures.
- [x] Verified with \`pnpm check\` and \`pnpm build\`.
`;

test("a PR that follows the template passes", () => {
  assert.deepEqual(check({ title: "fix(server): refresh Banner SESSID", body: BODY }), []);
});

test("an unticked checklist item fails", () => {
  const problems = check({
    title: "fix: x",
    body: BODY.replace("- [x] Verified", "- [ ] Verified"),
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not ticked/);
});

test("media inside the app's asset folders is fine", () => {
  const files = [
    { filename: "apps/web/src/assets/mascot/wave.png", status: "added" },
    { filename: "apps/site/public/og.jpg", status: "modified" },
    { filename: ".github/readme/hero.png", status: "modified" },
  ];
  assert.deepEqual(strayMedia(files), []);
});

test("screenshots committed elsewhere fail and are named", () => {
  const files = [
    { filename: "docs/before.png", status: "added" },
    { filename: "screenshots/after.MOV", status: "added" },
    { filename: "apps/web/src/routes/today.tsx", status: "modified" },
  ];
  const problems = strayMedia(files);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /`docs\/before\.png`/);
  assert.match(problems[0], /`screenshots\/after\.MOV`/);
});

test("deleting a stray screenshot is fine", () => {
  assert.deepEqual(strayMedia([{ filename: "docs/old.png", status: "removed" }]), []);
});
