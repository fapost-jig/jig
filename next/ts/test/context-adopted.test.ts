// `jig context resolve --task` of a round names the documents its own files bind, not those of the whole branch it took (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("context-adopted");

const doc = (id: string, p: string): string =>
  `---\nid: ${id}\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - ${p}\nsummary: ${id}\nreviewed_at: 2026-11-01\n---\n# ${id}\n`;

test("only the documents of the round's files are resolved, not those of the epic's", async (t) => {
  const dir = repo(t);
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  // Untracked, so they are on the branch taken.
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) writeFile(dir, `.ai/knowledge/${g}.md`, `# ${g}\n`);
  writeFile(dir, ".ai/knowledge/conventions/epic.md", doc("convention-epic", "epic.txt"));
  writeFile(dir, ".ai/knowledge/conventions/fix.md", doc("convention-fix", "fix.txt"));
  writeFile(dir, "fix.txt", "fix\n");
  let out = "";
  const say = { out: (s: string) => (out += s), err: quiet };
  const ctx = coreCtx(dir);
  const s = await resolveSelectors(ctx, { task: "R-1", noTask: false, filesStdin: false, filesArg: "", domainsArg: "", stage: "implement", topics: "", ids: "", catalog: false, all: false }, async () => "", say);
  await resolveContext(ctx, s, say);
  assert.match(out, /conventions\/fix\.md/);
  assert.ok(!out.includes("conventions/epic.md"), out);
});

test("a branch rewritten under the round is said by `jig context` too", async (t) => {
  const dir = repo(t);
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) writeFile(dir, `.ai/knowledge/${g}.md`, `# ${g}\n`);
  await file(dir, "R-2");
  await taskStart(coreCtx(dir), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  git(dir, "reset", "-q", "--hard", "main");
  writeFile(dir, "other.txt", "rewritten\n");
  git(dir, "add", "other.txt");
  git(dir, "commit", "-q", "-m", "rewritten");
  let err = "";
  await resolveSelectors(coreCtx(dir), { task: "R-2", noTask: false, filesStdin: false, filesArg: "", domainsArg: "", stage: "implement", topics: "", ids: "", catalog: false, all: false }, async () => "", { out: quiet, err: (s: string) => (err += s) });
  assert.match(err, /was rewritten/);
});
