// `jig spec item` with an item named as a person sees it: every verb writes, and its answer after the commit gives the
// item it wrote, whatever its name matches by then. The lookup itself is in spec-item.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specItem } from "../src/core/spec/item.ts";
import { textOf } from "../src/core/spec/out.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const ROADMAP = "# R\n\n## Phase 1\n\n- [ ] `t-1` — one\n- [ ] Second thing — goal\n- [ ] Third — goal\n- [ ] fog: Gamma — why\n";
const repo = repoOnce("named-items", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFile(dir, ".gitignore", ".ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", ROADMAP);
  commitAll(dir, "a roadmap");
  return dir;
});

interface Answer {
  readonly item?: { readonly text: string; readonly task: string | null };
  readonly items?: ReadonlyArray<{ readonly text: string }>;
}

test("add --after, move, check and file take a task id or a name", async (t) => {
  const dir = repo(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: commit\n");
  const run = async (...args: string[]): Promise<Answer> => {
    let said = "";
    const ctx = coreCtx(dir);
    const out = { out: (bytes: string): void => void (said += bytes), err: (): void => {} };
    await specItem(async () => ctx, [...args, "--json"], true, out, "usage", () => "");
    return JSON.parse(textOf(said)) as Answer;
  };
  assert.equal((await run("add", "idea-x", "--phase", "1", "--text", "New", "--after", "t-1")).item?.text, "New");
  assert.equal((await run("move", "idea-x", "Third", "--after", "Second thing")).item?.text, "Third — goal");
  assert.equal((await run("check", "idea-x", "second thing")).items?.[0]?.text, "Second thing — goal");
  // Filing takes the `fog:` out: the value names nothing by the time of the answer.
  assert.equal((await run("file", "idea-x", "fog: Gamma — why", "--new", "t-9")).item?.task, "t-9");
  assert.equal(
    git(dir, "show", "spec/idea-x:.ai/specs/idea-x/roadmap.md"),
    "# R\n\n## Phase 1\n\n- [ ] `t-1` — one\n- [ ] New\n- [x] Second thing — goal\n- [ ] Third — goal\n- [ ] `t-9` — Gamma — why\n",
  );
});
