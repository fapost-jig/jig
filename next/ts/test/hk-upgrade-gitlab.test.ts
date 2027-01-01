// The kind of forge the sweep asks is the one `jig housekeeping` works out for the project: on GitLab the open merge request
// of a superseded upgrade branch is found, so the dry run names it. What the sweep does on GitLab once it knows is in
// hk-upgrade-forge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { baseAt, glabRules, scene, shaOf, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";
import { programsEnv } from "./upgrade-kit.ts";
import { coreCtx, forge } from "./kit.ts";

const B = upgradeName("1.5.0");
const MR = "https://gitlab.com/example/example/-/merge_requests/9";

const repo = scene(
  "gitlab",
  "pr",
  (h) => {
    upgradeOn(h, B, "1.5.0");
    baseAt(h, "2.0.0");
  },
  undefined,
  "gitlab",
);

test("on GitLab a dry run names the merge request it would close", async (t) => {
  const dir = repo(t);
  const f = forge([
    { cmd: "glab", match: /^auth /, answer: { code: 0 } },
    { cmd: "glab", match: /^mr list --(all|per-page)/, answer: { code: 0, stdout: "[]\n" } },
    ...glabRules({ rows: [[B, "main", shaOf(dir, B), MR]] }),
  ]);
  let text = "";
  const code = await housekeeping(coreCtx(dir, { forge: f, env: programsEnv() }), ["--dry-run"], { out: (s) => (text += s), err: (s) => (text += s) });

  assert.equal(code, 0, text);
  assert.ok(text.includes(`would close pull request ${MR}\n`), text);
});
