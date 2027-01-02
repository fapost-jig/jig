// The readers of `jig task pr-status` (core/prdo): the awk walk of `_prdo_json_fields`, bash's `read` of a line, a forge
// time, and GitHub's words for a review. The command itself was held to the bash recordings by the parity replay until
// it was retired.

import assert from "node:assert/strict";
import { test } from "node:test";
import { errorLine } from "../src/core/forge/forge.ts";
import { glabError } from "./forge-stub.ts";
import { approvalGithub, glabMr, jsonFields, readFields } from "../src/core/prdo/read.ts";
import { forgeTime } from "../src/core/prdo/status.ts";

test("json fields read top-level keys only, absent, null, empty and nested values as -", () => {
  const obj = '{"state":"opened","author":{"state":"active"},"draft":false,"sha":null,"target_branch":"","reviewers":[{"x":1}],"title":"a \\"q\\" \\/ \\\\"}';
  assert.deepEqual(jsonFields(["state", "draft", "sha", "target_branch", "reviewers", "title", "missing"], obj), [["opened", "false", "-", "-", "-", 'a "q" / \\', "-"]]);
});

test("json fields read each object of an array, one row each, and nothing of a text that is no JSON", () => {
  const arr = '[{"name":"a","status":"success"},\n {"name":"b]","status":"manual","x":{"name":"no"}}]';
  assert.deepEqual(jsonFields(["name", "status"], arr), [["a", "success"], ["b]", "manual"]]);
  assert.deepEqual(jsonFields(["name"], "HTTP 500"), []);
  assert.deepEqual(jsonFields(["name"], ""), []);
});

test("read of a line: | keeps empty fields and gives the rest to the last; a tab run splits once", () => {
  assert.deepEqual(readFields("OPEN|false||abc|MERGEABLE|CLEAN|x", "|", 6), ["OPEN", "false", "", "abc", "MERGEABLE", "CLEAN|x"]);
  assert.deepEqual(readFields("OPEN", "|", 3), ["OPEN", "", ""]);
  assert.deepEqual(readFields("a\t\tb\tc\td", "\t", 3), ["a", "b", "c\td"]);
});

test("a forge time keeps UTC seconds, drops fractions, and reads the zero time as none", () => {
  assert.equal(forgeTime("2026-11-13T10:00:00.123Z"), "2026-11-13T10:00:00Z");
  assert.equal(forgeTime("0001-01-01T00:00:00Z"), "");
  assert.equal(forgeTime("2026-11-13T10:00:00+01:00"), "");
});

test("GitHub's review words, as jig_pr_approval_github_v decides them", () => {
  const rows: Array<[string, string, string, string]> = [
    ["APPROVED", "APPROVED", "", "approved"],
    ["APPROVED", "APPROVED", "ann", "waiting"],
    ["CHANGES_REQUESTED", "APPROVED", "", "changes"],
    ["", "CHANGES_REQUESTED,APPROVED", "", "changes"],
    ["REVIEW_REQUIRED", "", "", "none"],
    ["REVIEW_REQUIRED", "APPROVED", "", "none"],
    ["", "APPROVED", "", "approved"],
    ["null", "APPROVED,COMMENTED", "", "approved"],
    ["", "", "", "none"],
    ["", "", "bo", "waiting"],
    ["SOMETHING_NEW", "APPROVED", "", "unknown"],
    ["CHANGES_REQUESTED", "", "ann", "changes"],
  ];
  for (const [d, r, p, want] of rows) assert.equal(approvalGithub(d, r, p), want, `${d}|${r}|${p}`);
});

test("a merge request's iid is the number after the last /merge_requests/", () => {
  assert.equal(glabMr("https://gitlab.example/a/b/-/merge_requests/99"), "99");
  assert.equal(glabMr("https://gitlab.example/a/b/-/merge_requests/99/diffs?x"), "99");
  assert.equal(glabMr("https://github.com/a/b/pull/9"), "");
});

test("the reason in what a forge CLI printed is read out of glab's frame, and any other error stays as it was", () => {
  assert.equal(errorLine(glabError("All attempts fail:", "#1: PUT https://gitlab.example/x/merge: 405 {message: 405", "Method Not Allowed}.")), "All attempts fail: #1: PUT https://gitlab.example/x/merge: 405 {message: 405 Method Not Allowed}.");
  assert.equal(errorLine(`DEPRECATION WARNING: old name.\n${glabError("404 Not Found.")}`), "404 Not Found.");
  assert.equal(errorLine("\nERROR: 403 Forbidden\nmore\n"), "ERROR: 403 Forbidden");
  assert.equal(errorLine("GraphQL: Base branch policy prohibits the merge\n"), "GraphQL: Base branch policy prohibits the merge");
});
