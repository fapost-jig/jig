// `jig upgrade --json` of the real Jig 0.51.2, the last one written in bash, which hands the run to a newer source's launcher and
// port. It reads the version from the source's scripts/lib/version.sh, starts `bash
// <source>/scripts/jig upgrade --json` under JIG_UPGRADE_JSON_DATA and _JIG_JSON_CODES, and puts what comes back into an envelope of
// its own. Everybody still on 0.51.2 comes this way, and only this test runs both sides: scenario/upgrade-land.test.ts holds the
// port's half of the contract, with the variables set by hand.
//
// Here and not in test/, because it runs the baseline itself twice: the `rollback` job runs it on Linux and Windows, and
// `npm run test:rollback` here.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { baselineJig, packageRoot, tmpDir } from "../test/helpers.ts";
import { copyFramework, git, releaseSource } from "../test/kit.ts";
import type { TestCtx } from "../test/kit.ts";
import { PATH_NO_JIG } from "../test/status-head-helpers.ts";
import { RUNNING, branchOf, hasRef, tiny } from "../test/upgrade-kit.ts";

/** This checkout's framework as a released source, whose bundle runs the sources of this checkout. */
function source(t: TestCtx): string {
  const dir = tmpDir(t);
  copyFramework(dir);
  fs.writeFileSync(path.join(dir, "scripts", "jig.mjs"), `import ${JSON.stringify(pathToFileURL(path.join(packageRoot, "src", "cli", "main.ts")).href)};\n`);
  releaseSource(dir);
  return dir;
}

test("Jig 0.51.2 hands its upgrade to this port and reads back a refusal's code, then the data of the upgrade", (t) => {
  const src = source(t);
  const dir = tiny("github")(t);
  // With no origin the upgrade is made in this checkout and nothing is asked of a forge.
  git(dir, "remote", "remove", "origin");
  const upgrade = (): ReturnType<typeof baselineJig> => baselineJig(dir, ["upgrade", "--from", src, "--json"], { PWD: dir, PATH: PATH_NO_JIG });

  // The tree is not clean: the port refuses, and its code reaches the envelope of 0.51.2.
  fs.appendFileSync(path.join(dir, "README.md"), "x\n");
  const refused = upgrade();
  assert.equal(refused.code, 1, refused.stderr);
  assert.ok(refused.stderr.includes(`upgrade: this jig is 0.51.2; handing the upgrade to ${RUNNING} from `), refused.stderr);
  const no = JSON.parse(refused.stdout) as { data?: unknown; error?: { code: string; message: string } };
  assert.equal(no.data, undefined, refused.stdout);
  assert.equal(no.error?.code, "upgrade-blocked", refused.stdout);
  assert.match(no.error?.message ?? "", /the working tree has uncommitted changes/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /\x1f|\\u001f/, "the mark of the code is 0.51.2's to take off, never the person's to read");
  assert.equal(branchOf(dir), "main");
  git(dir, "checkout", "--", "README.md");

  // A clean tree: the port upgrades the project, and its data object is the envelope's own, not an envelope in one.
  const done = upgrade();
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.stdout.split("\n").filter((l) => l !== "").length, 1, done.stdout);
  const yes = JSON.parse(done.stdout) as { schema: number; data: { schema?: unknown; mode: string; to: string; outcome: string } };
  assert.equal(yes.schema, 1);
  assert.equal(yes.data.schema, undefined, done.stdout);
  assert.deepEqual([yes.data.mode, yes.data.to, yes.data.outcome], ["copy", RUNNING, "upgraded"]);
  assert.ok(hasRef(dir, `refs/heads/jig/upgrade-${RUNNING}`), "the upgrade is a branch of the project");
});
