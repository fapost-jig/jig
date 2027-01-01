// The list of unread rules of a round on a taken branch is the round's own (task receipt-needs-review-guard; layer 2). The rest
// of the guard's list is review-rules-guard.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { guardWithRules, unreadRulesText } from "../src/core/context/rules.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { taskReceipt } from "../src/core/task/receipt.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, quiet, roundRepo } from "./adopted-kit.ts";

const round = roundRepo("review-rules");

test("a round on a taken branch is not asked for the rules of the branch's earlier commits", async (t) => {
  const dir = round(t);
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  const doc = (id: string, p: string): string => `---\nid: ${id}\ntype: convention\nstatus: active\npaths:\n  - ${p}\n---\n`;
  // Untracked, so they are on the branch taken.
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) writeFile(dir, `.ai/knowledge/${g}.md`, `# ${g}\n`);
  writeFile(dir, ".ai/knowledge/conventions/epic.md", doc("convention-epic", "epic.txt"));
  writeFile(dir, ".ai/knowledge/conventions/fix.md", doc("convention-fix", "fix.txt"));
  writeFile(dir, "fix.txt", "fix\n");
  const r = { out: "" };
  const say = { out: (s: string) => (r.out += s), err: quiet };
  const ctx = coreCtx(dir);
  const s = await resolveSelectors(ctx, { task: "R-1", noTask: false, stage: "review", filesArg: "", filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false }, async () => "", say);
  await guardWithRules(ctx, s, say, async () => dir);
  assert.match(r.out, /conventions\/fix\.md {2}\(paths: fix\.txt; not acknowledged\)/);
  assert.ok(!r.out.includes("epic.md"), r.out);
  // A rule that cannot be read is not in the list, so whoever asks for the list alone, as the receipt does, is told.
  writeFile(dir, ".ai/knowledge/conventions/bad.md", "---\nid: convention-bad\ntype: convention\nstatus: active\npaths: [fix.txt\n---\n");
  let warned = "";
  await unreadRulesText(coreCtx(dir), "R-1", "review", dir, (text) => (warned += text));
  assert.match(warned, /conventions\/bad\.md/);
});

test("a receipt on a branch rewritten under the round says so once; the list asked for alone says it too", async (t) => {
  const dir = round(t);
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) writeFile(dir, `.ai/knowledge/${g}.md`, `# ${g}\n`);
  await file(dir, "R-2");
  await taskStart(coreCtx(dir), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  git(dir, "reset", "-q", "--hard", "main");
  writeFile(dir, "other.txt", "rewritten\n");
  git(dir, "add", "other.txt");
  git(dir, "commit", "-q", "-m", "rewritten");
  let said = "";
  assert.equal(await taskReceipt(coreCtx(dir), ["R-2", "--stage", "review"], () => undefined, (text) => (said += text)), 0, said);
  assert.equal(said.split("was rewritten").length - 1, 1, said);
  // The guard of another checkout gives no warning of its own, so the list it asks for carries it.
  let alone = "";
  await unreadRulesText(coreCtx(dir), "R-2", "review", dir, (text) => (alone += text));
  assert.match(alone, /was rewritten/);
});
