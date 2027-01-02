// `jig knowledge new` with an option where the name goes (convention-test-layers, layer 2): `knowledge new adr --help` asks
// what the command takes, and must not file a document named after the word.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { knowledgeNew } from "../src/core/knowledge/new.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

test("a name that starts with a dash is refused with the usage, and no document is written", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".ai/templates/knowledge/adr.md", "---\nid: <id>\n---\n");
  const quiet = { out: () => undefined, err: () => undefined };
  await assert.rejects(knowledgeNew(coreCtx(dir), ["adr", "--help"], quiet), /knowledge new: a name does not start with '-': --help\nusage: jig knowledge/);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "knowledge")), false);
});
