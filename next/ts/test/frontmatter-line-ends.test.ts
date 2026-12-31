// The frontmatter writers of core/knowledge on a document whose lines end in CRLF, as a Windows checkout with
// `core.autocrlf` has them (test layer 1): a key it lacks is written, and the document keeps its line ends.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDoc, setBuildList, setBuildScalar } from "../src/core/knowledge/write.ts";

const crlf = (t: string): string => t.replaceAll("\n", "\r\n");
const DOC = "---\nid: x\nstages: [plan]\nstatus: active\n---\nBody.\n---\n";
const out = { out: assert.fail, err: assert.fail };

test("a CRLF document takes a new key, a changed one and a list, in its own line ends", () => {
  const doc = buildDoc("x.md", crlf(DOC));
  const cases: [string, string | undefined][] = [
    [DOC.replace("active\n", "active\nreviewed_at: 2026-12-31\n"), setBuildScalar(doc, "reviewed_at", "2026-12-31", out)],
    [DOC.replace("active", "rejected"), setBuildScalar(doc, "status", "rejected", out)],
    [DOC.replace("active\n", "active\npaths:\n  - a.ts\n"), setBuildList(doc, "paths", ["a.ts"], out)],
    [DOC.replace(" [plan]", "\n  - plan\n  - review"), setBuildList(doc, "stages", ["plan", "review"], out)],
    [DOC.replace("[plan]", "[]"), setBuildList(doc, "stages", [], out)],
  ];
  for (const [want, got] of cases) assert.equal(got, crlf(want));
});
