// The lexical path the link check of `jig knowledge check` resolves a relative link to (core/knowledge/check.ts
// canonical): on Windows the project root is `C:/…`, and a path that lost its drive names no file, so every relative link
// read as broken there (task ci-ts-suite).

import assert from "node:assert/strict";
import { test } from "node:test";
import { canonical } from "../src/core/knowledge/check.ts";

test("a link's directory is resolved lexically, and a Windows drive is kept", () => {
  assert.equal(canonical("/p/.ai/knowledge/features/../adr/./x"), "/p/.ai/knowledge/adr/x");
  assert.equal(canonical("/p//a/"), "/p/a");
  assert.equal(canonical("/../.."), "/");
  assert.equal(canonical("C:/Users/r/p/.ai/knowledge/features/../adr"), "C:/Users/r/p/.ai/knowledge/adr");
  assert.equal(canonical("d:/p/../../.."), "d:/");
});
