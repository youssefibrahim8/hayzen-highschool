// Checks a PR against CONTRIBUTING.md and .github/pull_request_template.md.
// Reads only the event payload (title and body). It never checks out or runs PR code.

const TITLE_PATTERN =
  /^(feat|fix|docs|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9][a-z0-9-]*\))?!?: \S.*$/;
const SECTIONS = ["Problem", "Change", "Scope", "Verification"];
const CHECKBOXES = [
  { match: /no student pii/i, label: "No student PII, credentials, cookies, or tokens committed" },
  { match: /verified with/i, label: "Verified with `pnpm typecheck`, `pnpm test`, and `pnpm build`" },
];

function stripComments(text) {
  // Remove repeatedly: a single pass can leave a new comment behind from crafted nesting.
  let out = text;
  for (;;) {
    const next = out.replace(/<!--[\s\S]*?-->/g, "");
    if (next === out) return out;
    out = next;
  }
}

// Returns the text under each `## Heading`, keyed by heading.
function sections(body) {
  const found = {};
  let current = null;
  for (const line of body.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      found[current] = "";
    } else if (current !== null) {
      found[current] += `${line}\n`;
    }
  }
  return found;
}

function check({ title, body }) {
  const problems = [];

  if (!TITLE_PATTERN.test(title.trim())) {
    problems.push(
      "The title is not a conventional commit title, e.g. `fix(server): handle Banner SESSID timeout`.",
    );
  }

  const text = stripComments(body ?? "");
  const found = sections(text);
  for (const name of SECTIONS) {
    if (!(name in found)) {
      problems.push(`The \`## ${name}\` section from the PR template is missing.`);
      continue;
    }
    const content = found[name].replace(/^\s*-\s*\[[ xX]\].*$/gm, "").trim();
    if (content === "") problems.push(`The \`## ${name}\` section is empty.`);
  }

  for (const box of CHECKBOXES) {
    const line = text.split(/\r?\n/).find((l) => /^\s*-\s*\[[ xX]\]/.test(l) && box.match.test(l));
    if (!line) problems.push(`The checklist item "${box.label}" is missing.`);
    else if (!/\[[xX]\]/.test(line)) problems.push(`The checklist item "${box.label}" is not ticked.`);
  }

  return problems;
}

module.exports = { check, TITLE_PATTERN };
