// The patch-id an acknowledgement of a commit on staging is remembered by (core/staging/own.ts `patchIds`), layer 2.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { patchIds } from "../src/core/staging/own.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce } from "./kit.ts";

const repo = repoOnce("staging-patch-ids", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "base");
  fs.writeFileSync(path.join(dir, "image.bin"), Buffer.from([0, 1, 2, 0, 3]));
  commitAll(dir, "a binary file");
  return dir;
});

test("a commit with a binary file has one patch-id however long git shortens a hash", async (t) => {
  const dir = repo(t);
  const sha = git(dir, "rev-parse", "HEAD").trim();
  const id = async (length: string): Promise<string> => {
    git(dir, "config", "core.abbrev", length);
    return patchIds(coreCtx(dir), [sha]);
  };
  const short = await id("7");
  assert.match(short, new RegExp(`^[0-9a-f]{40} ${sha}\n$`));
  assert.equal(await id("12"), short);
});
