// `jig knowledge new --copy`: the scan for secrets that comes before a copy, in-process (moved from v0.51.2
// tests/knowledge.t.sh, task bash-tests-to-ts-4: test_new_copy_detects_*, test_new_copy_refuses_without_secrets_reviewed_*,
// test_new_copy_with_secrets_reviewed_warns_and_copies, test_new_copy_warns_and_copies_when_no_secrets_found).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { suiteCtx } from "./fixture-helpers.ts";
import { jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const KINDS: readonly (readonly [string, string])[] = [
  ["aws-access-key", "AKIAABCDEFGHIJKLMNOP"],
  ["private-key", "-----BEGIN RSA PRIVATE KEY-----"],
  ["github-token", "ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  ["slack-token", "xoxb-0000000000"],
  ["openai-anthropic-key", "sk-ant-ABCDEFGHIJKLMNOPQRSTUVWX"],
  ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwZmFrZQ."],
  ["assignment", "password = fakepassword123"],
];

describe("new --copy secret scan", () => {
  let dir = "";
  const ctx = suiteCtx();
  before(() => {
    dir = project(ctx);
  });

  test("each kind of secret is named with its line, refused without --secrets-reviewed, and its value never printed", async () => {
    for (const [kind, value] of KINDS) {
      write(dir, "docs/secret.md", `harmless line one\n${value}\nharmless line three\n`);
      const r = await jigKnowledge(dir, ["new", "convention", `secret-${kind}`, "--copy", "docs/secret.md", "--domains", "a"]);
      assert.equal(r.code, 1, `kind: ${kind}`);
      assert.equal(r.out, "", `kind: ${kind}`);
      assert.equal(
        r.err,
        `  line 2: ${kind}\njig: error: knowledge new: possible secrets in docs/secret.md (above); look at those lines, remove real secrets from the file, then run again with --secrets-reviewed\n`,
        `kind: ${kind}`,
      );
      assert.ok(!(r.out + r.err).includes(value), `kind: ${kind} (value leaked into output)`);
      assert.equal(fs.existsSync(path.join(dir, `.ai/knowledge/conventions/secret-${kind}.md`)), false, `kind: ${kind}`);
    }
    // Every line that holds one, in the file's order; a line of two kinds is named by the first.
    write(dir, "docs/secret.md", "a\napi_key = abcdefghijkl\nAKIAABCDEFGHIJKLMNOP and token: abcdefghij\n");
    const two = await jigKnowledge(dir, ["new", "convention", "two", "--copy", "docs/secret.md", "--domains", "a"]);
    assert.ok(two.err.startsWith("  line 2: assignment\n  line 3: aws-access-key\njig: error: "), two.err);
  });

  test("with --secrets-reviewed the same file is copied, with a warning, and the value is still not printed", async () => {
    write(dir, "docs/secret.md", "harmless\nAKIAABCDEFGHIJKLMNOP\nharmless\n");
    const r = await jigKnowledge(dir, ["new", "convention", "secretdoc", "--copy", "docs/secret.md", "--secrets-reviewed", "--domains", "a"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "copied docs/secret.md -> .ai/knowledge/conventions/secretdoc.md (proposed)\n");
    assert.ok(r.err.includes("  line 2: aws-access-key\njig: warning: knowledge new: copying docs/secret.md with the possible secrets above marked reviewed\n"), r.err);
    assert.ok(!(r.out + r.err).includes("AKIAABCDEFGHIJKLMNOP"));
    assert.match(read(dir, ".ai/knowledge/conventions/secretdoc.md"), /^status: proposed$/m);
  });

  test("a file with nothing that looks like a secret is copied with the warning that the check finds obvious ones only", async () => {
    write(dir, "docs/style.md", "# Coding Style\n\nUse tabs.\n");
    const r = await jigKnowledge(dir, ["new", "convention", "style", "--copy", "docs/style.md", "--domains", "a"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "copied docs/style.md -> .ai/knowledge/conventions/style.md (proposed)\n");
    assert.ok(
      r.err.includes("jig: warning: knowledge new: no obvious secrets in docs/style.md; the check finds obvious ones only, so read the file before it is committed\n"),
      r.err,
    );
    assert.match(read(dir, ".ai/knowledge/conventions/style.md"), /^status: proposed$/m);
  });
});
