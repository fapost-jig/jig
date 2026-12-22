// `jig upgrade` through the whole CLI (convention-test-layers, layer 3): a real run on a repository with real git and the fake forge, to
// show that the command line reaches the core's answer — an upgrade built in Jig's own tree that merges itself, exit 0 — and what the
// dispatcher itself does with a run handed to a newer jig under `--json`: its exit status is the command's, and nothing is printed on
// stdout (the newer jig writes the envelope). What an upgrade decides is test/upgrade-*.test.ts. Moved from upgrade-merge.test.ts and
// upgrade-handoff.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has } from "../promote-kit.ts";
import { tmpDir } from "../helpers.ts";
import { PATH_NO_JIG } from "../status-head-helpers.ts";
import { PR, esc } from "../upgrade-kit.ts";
import { RUNNING, given, newerJig, tiny } from "../upgrade-kit.ts";
import { NO_GLOBAL, mergeProject } from "../upgrade-scenario-helpers.ts";
import { both, sourceV2, upgrade } from "../upgrade-project-helpers.ts";
import { jig } from "../task-helpers.ts";

test("jig upgrade at agent.git pr builds the upgrade in Jig's own tree and merges it: exit 0", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL.env });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
});

test("a run handed to a newer jig under --json answers with its exit status and prints nothing on stdout", async (t) => {
  const dir = tiny("github")(t);
  const src = newerJig(tmpDir(t));
  const out = path.join(tmpDir(t), "given.json");
  const r = await jig(dir, ["upgrade", "--json", "--from", src, "--unreleased"], { env: { PATH: PATH_NO_JIG, STUB_OUT: out, STUB_EXIT: "3" } });
  assert.equal(r.code, 3, r.err);
  assert.equal(r.out, "", "something was printed on stdout besides the newer jig's envelope");
  has(r.err, `upgrade: this jig is ${RUNNING}; handing the upgrade to 9.9.9 from `);
  assert.deepEqual(given(out)?.argv?.slice(-2), ["--unreleased", "--json"]);
  assert.equal(fs.existsSync(out), true);
});
