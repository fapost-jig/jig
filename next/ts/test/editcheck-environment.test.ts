// The edit hook where the project's checks run in a container (core/editcheck/hook.ts, placement.ts): a fake docker that
// runs the command on this machine, so that the guard script, the file comparison and the markers are the real ones.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkOnEdit } from "../src/core/editcheck/hook.ts";
import { placementFile } from "../src/core/editcheck/placement.ts";
import { paths } from "../src/core/os/paths.ts";
import { calls, CAN_RUN, claudePayload } from "./editcheck-helpers.ts";
import { copyOf, eslint, WARNING } from "./editcheck-fake-docker.ts";
import { proc, tmpDir } from "./helpers.ts";

const opts = { skip: !CAN_RUN };
const SILENT = { code: 0, message: "" };

test("a finding in the container reaches the agent with the prefixed command; a stopped container is silence", opts, async (t) => {
  const { f, file } = eslint(t);
  const v = await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file));
  assert.equal(v.message, `jig check-on-edit: pkg/src/a.ts: eslint failed (docker compose exec app pkg/node_modules/.bin/eslint src/a.ts)\n1:7 no-unused-vars\n`);
  assert.equal(v.code, 2);
  assert.ok(!v.message.includes(WARNING));
  assert.deepEqual(calls(f.p), ["eslint src/a.ts"]);
  // Stopped within the ten minutes the answer is kept: the client's status 1 is not a finding.
  f.stop();
  assert.deepEqual(await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file)), SILENT);
  assert.equal(f.log().filter((l) => l.startsWith("check ")).length, 2);
  assert.equal(fs.readFileSync(placementFile(f.p.ctx), "utf8").split("\t")[2], "1", "the silence is kept");
  assert.deepEqual(await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file)), SILENT);
  assert.equal(f.log().filter((l) => l.startsWith("check ")).length, 2, "not asked again");
});

test("a worktree is checked by a container that sees it, and not by one that mounts another copy", opts, async (t) => {
  const { f, file } = eslint(t);
  // `.git` as a file, as a task worktree has it: the probe compares it with the container's.
  proc("git", ["init", "-q", "--separate-git-dir", paths.toOs(`${paths.fromOs(tmpDir(t, "jig-gitdir-"))}/git`)], { cwd: paths.toOs(f.p.root) });
  assert.equal((await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file))).code, 2);
  fs.rmSync(placementFile(f.p.ctx));
  const other = copyOf(t, f);
  fs.writeFileSync(`${other}/.git`, "gitdir: /somewhere/else\n");
  f.mount(other);
  assert.deepEqual(await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file)), SILENT);
  assert.equal(f.log().filter((l) => l.startsWith("check ")).length, 1, "no check in a tree that is not this one");
});
