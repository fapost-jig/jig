// The fake forges of kit.ts (`execWith`) and forge-stub.ts (`Stub`): a call they have no answer for fails the test file, even
// where the code under test swallowed the refusal. `PromoForge` shares the recorder (promote-forge.test.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { packageRoot, proc, tmpDir } from "./helpers.ts";

const kit = (name: string): string => JSON.stringify(pathToFileURL(path.join(packageRoot, "test", name)).href);

test("a test file whose tests all pass fails for a call no fake forge answers, and names each", (t) => {
  const file = path.join(tmpDir(t), "stray.test.mjs");
  fs.writeFileSync(
    file,
    `import { test } from "node:test";
import { execWith, forge } from ${kit("kit.ts")};
import { Stub } from ${kit("forge-stub.ts")};
test("swallows what the forge said", async () => {
  await execWith(".", forge())("gh", ["release", "delete", "v1"]).catch(() => {});
  await execWith(".", undefined)("glab", ["repo", "archive"]).catch(() => {});
  new Stub(".").gh(["secret", "list"]);
  new Stub(".").glab(["repo", "delete"]);
});
`,
  );
  // As in promote-forge.test.ts: a run of its own, and `--test`, or a failed `after` alone exits 0.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const r = proc(process.execPath, ["--test", "--test-reporter=spec", file], { cwd: packageRoot, env });
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /swallows what the forge said/);
  for (const call of ["gh release delete v1", "glab repo archive", "gh secret list", "glab repo delete"]) assert.match(r.stdout, new RegExp(call));
});
