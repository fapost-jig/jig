// `--format paths` of `jig context` and the metrics store (adr-20261216-past-findings-reach-the-agent-in-context;
// convention-test-layers, layer 2): the paths form names no finding, so it opens no store and makes no database; the list form of
// the same call does both. The function the command line reaches is called (core/context/stateless.ts, `statelessContext`); what
// the list form says of findings is context-past-findings.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { statelessContext } from "../src/core/context/stateless.ts";
import type { Format } from "../src/core/context/stateless.ts";
import { GLOBAL_DOCS } from "../src/core/storage/knowledge.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const X = "next/ts/src/x.ts";

const base = repoOnce("past-findings-store", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const g of GLOBAL_DOCS) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  commitAll(dir, "init");
  return dir;
});

/** `jig context --no-task --files <X> --format <format>`: what it printed. */
async function context(dir: string, format: Format): Promise<string> {
  let out = "";
  await statelessContext(coreCtx(dir), { task: "", noTask: true, filesArg: X, filesStdin: false, domainsArg: "", all: false, format }, () => Promise.resolve(""), { out: (s) => void (out += s), err: (s) => void (out += s) });
  return out;
}

test("--format paths never opens the metrics store: no database is made for it", async (t) => {
  const dir = base(t);
  const finding = { v: 1, kind: "finding", at: "2026-11-21T10:00:00Z", task: "old", finding: "F1", severity: "P1", status: "fixed", where: `${X}:371`, summary: "the summary", date: "2026-11-20", reason: null, finder: null, finder_source: "not recorded" };
  writeFile(dir, ".ai/runtime/extract.jsonl", `${JSON.stringify(finding)}\n`);
  const db = path.join(dir, ".ai", "runtime", "jig.db");
  const paths = await context(dir, "paths");
  assert.equal(paths, GLOBAL_DOCS.map((g) => `.ai/knowledge/${g}\n`).join(""));
  assert.equal(fs.existsSync(db), false);
  // The list form does open it, and imports the journal.
  const list = await context(dir, "list");
  assert.deepEqual(list.split("\n").filter((l) => l.startsWith("finding:")), [`finding:   P1 ${X}:371  the summary  [old F1, 2026-11-20]`]);
  assert.equal(fs.existsSync(db), true);
});
