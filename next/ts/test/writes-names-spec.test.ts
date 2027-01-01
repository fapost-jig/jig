// A new name for a write is never the branch of another spec: that spec keeps it for its own write.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, ROADMAP, clone, roadmap, waiting } from "./writes-kit.ts";
import { commitAll, git, writeFile } from "./kit.ts";

test("after a squash merge the new name is never the name of another spec, which keeps it for its own write", async (t) => {
  const c = clone(t);
  writeFile(c.dir, ".ai/specs/idea-x-2/spec.md", "# Idea X 2\n");
  writeFile(c.dir, ".ai/specs/idea-x-2/roadmap.md", "# Roadmap: Idea X 2\n\n## Phase 1 — One\n\n- [ ] Its own\n");
  commitAll(c.dir, "another spec");
  git(c.dir, "push", "-q", "origin", "main");
  waiting(c);
  c.baseGets({ [ROADMAP]: roadmap(["First"]) }, "squashed");

  const w = await c.opened();
  assert.deepEqual([w.branch, w.isNew], [`${BRANCH}-3`, true], w.message);
  assert.deepEqual(c.branches(), ["main", BRANCH]);

  const other = await c.opened("main", { target: "spec:idea-x-2" });
  assert.deepEqual([other.branch, other.isNew], [`${BRANCH}-2`, true], other.message);
});
