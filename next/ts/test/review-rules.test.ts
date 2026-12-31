// Which documents a review stage asks its reader to have read, and how the list is said (task receipt-needs-review-guard).
// Data only (convention-test-layers, layer 1).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Acknowledged } from "../src/core/context/ledger.ts";
import { isRule, rulesText, unreadRules } from "../src/core/context/rules.ts";

const row = (path: string, ack: Acknowledged["ack"], ackStage = "", reason = "global"): Acknowledged => ({ path, reason, ack, ackStage });

test("rules are RULES.md and documents of type rule or convention; ARCHITECTURE.md only at architecture-review", () => {
  const k = ".ai/knowledge";
  const asked = (stage: string): string[] =>
    [
      [`${k}/RULES.md`, ""],
      [`${k}/ARCHITECTURE.md`, "architecture"],
      [`${k}/GLOSSARY.md`, "glossary"],
      [`${k}/adr/x.md`, "adr"],
      [`${k}/domains/d/RULES.md`, "rule"],
      ["docs/style.md", "convention"],
    ]
      .filter(([p, t]) => isRule(p as string, t as string, stage))
      .map(([p]) => p as string);
  assert.deepEqual(asked("review"), [`${k}/RULES.md`, `${k}/domains/d/RULES.md`, "docs/style.md"]);
  assert.deepEqual(asked("architecture-review"), [`${k}/RULES.md`, `${k}/ARCHITECTURE.md`, `${k}/domains/d/RULES.md`, "docs/style.md"]);
});

test("only an acknowledgement of the content as it is, at either review stage, counts as a reviewer's reading", () => {
  const rows = [
    row("a", "current", "review"),
    row("b", "current", "architecture-review"),
    row("c", "current", "implement"),
    row("d", "current", "-"),
    row("e", "stale", "review"),
    row("f", "none"),
  ];
  assert.deepEqual(
    unreadRules(rows).map((r) => r.path),
    ["c", "d", "e", "f"],
  );
});

test("the list says why each rule is owed, the command, and the checkout to run it in when it is another", () => {
  const unread = [row("R.md", "current", "implement"), row("n.md", "current", "-"), row("t.md", "stale", "review", "paths: tests/**"), row("u.md", "none", "", "paths: x")];
  assert.equal(
    rulesText(5, unread, "T-1", "review", ""),
    "4 of 5 rule document(s) the task's change binds have no acknowledgement at a review stage:\n" +
      "  R.md  (global; acknowledged at implement)\n" +
      "  n.md  (global; acknowledged at no stage)\n" +
      "  t.md  (paths: tests/**; changed since it was acknowledged)\n" +
      "  u.md  (paths: x; not acknowledged)\n" +
      "read them, then: jig context acknowledge --task T-1 --stage review --files R.md,n.md,t.md,u.md\n",
  );
  assert.match(rulesText(1, [unread[0] as Acknowledged], "T-1", "architecture-review", "/w/t"), /\nread them, then, in \/w\/t: jig context acknowledge --task T-1 --stage architecture-review --files R\.md\n$/);
  assert.equal(rulesText(5, [], "T-1", "review", ""), "");
  // A path with a blank or a quote stays one argument.
  assert.match(rulesText(2, [row("docs/s t.md", "none"), row("it's.md", "none")], "T-1", "review", ""), /--files 'docs\/s t\.md,it'\\''s\.md'\n$/);
});
