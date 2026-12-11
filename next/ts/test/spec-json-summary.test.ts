// The `summary` and the `title` of a spec in `jig spec list --json` (moved from v0.51.2 tests/spec.t.sh, task
// bash-tests-to-ts-4): the paragraph opening with a `Summary:` line in the head of spec.md, before the first `##`
// heading; null when there is none or it is a placeholder; an invalid byte dropped, whatever the locale.

import assert from "node:assert/strict";
import fs from "node:fs";
import { before, describe, test } from "node:test";
import { plainRepo, suiteCtx } from "./fixture-helpers.ts";
import { specProject } from "./spec-cmd-helpers.ts";
import { jigBytes } from "./spec-json-helpers.ts";
import { jig, ok, writeFile } from "./task-helpers.ts";

/** A spec directory with this spec.md (bytes as given) and an empty roadmap. */
function spec(dir: string, id: string, text: string | Buffer): void {
  writeFile(dir, `.ai/specs/${id}/roadmap.md`, "");
  // writeFile writes text; bytes that are not UTF-8 go straight to the file.
  fs.writeFileSync(`${dir}/.ai/specs/${id}/spec.md`, text);
}

interface Listed {
  id: string;
  title: string | null;
  summary: string | null;
}

async function list(dir: string, env: Record<string, string> = {}): Promise<{ raw: string; specs: Listed[] }> {
  const r = await jigBytes(dir, ["spec", "list", "--json"], env);
  assert.equal(r.code, 0, r.err);
  const raw = r.out.toString("utf8");
  assert.ok(!raw.includes("�"), `the envelope is not valid UTF-8: ${raw}`);
  assert.deepEqual(Buffer.from(raw, "utf8"), r.out, "the envelope is not valid UTF-8");
  return { raw, specs: (JSON.parse(raw) as { data: { specs: Listed[] } }).data.specs };
}

describe("the summary of a spec", () => {
  const ctx = suiteCtx();
  let dir = "";
  before(() => {
    dir = plainRepo(ctx);
    spec(dir, "s-one", "# One\n\nSummary: Makes the list say what each spec is.\n\nDepth: easy\n\n## Idea\n\nBody.\n");
    spec(dir, "s-multi", '# Multi\n\nSummary:   First line.   \n   second line\nthird "quoted" line\n\nNot part of it.\n\n## Idea\n');
    spec(dir, "s-head", "# Head\n\nSummary: Only this.\n## Idea\n\ntext\n");
    spec(dir, "s-none", "# None\n\nJust a body.\n");
    spec(dir, "s-empty", "# Empty\n\nSummary:\n\nBody.\n");
    spec(dir, "s-late", "# Late\n\nDepth: easy\n\n## Idea\n\nSummary: quoted in the idea, not the spec's own.\n");
    spec(dir, "s-crlf", "# Crlf\r\n\r\nSummary: First.\r\nSecond.\r\n\r\n## Idea\r\n");
    spec(dir, "s-gap", "# Gap\n\nSummary:\n\nDepth: easy\n\n## Idea\n");
  });

  const summaryOf = async (id: string): Promise<string | null | undefined> => (await list(dir)).specs.find((s) => s.id === id)?.summary;

  test("a single line is the summary", async () => {
    assert.equal(await summaryOf("s-one"), "Makes the list say what each spec is.");
  });

  test("a paragraph is joined with single spaces, quotes escaped, and stops at the blank line", async () => {
    assert.equal(await summaryOf("s-multi"), 'First line. second line third "quoted" line');
    assert.ok((await list(dir)).raw.includes('"summary":"First line. second line third \\"quoted\\" line"'));
  });

  test("a heading ends it", async () => {
    assert.equal(await summaryOf("s-head"), "Only this.");
  });

  test("no Summary: line, an empty one, and an empty one then a blank line are null", async () => {
    assert.equal(await summaryOf("s-none"), null);
    assert.equal(await summaryOf("s-empty"), null);
    assert.equal(await summaryOf("s-gap"), null);
  });

  test("a Summary: line after the first section is never read", async () => {
    assert.equal(await summaryOf("s-late"), null);
  });

  test("a CRLF file's summary carries no CR", async () => {
    assert.equal(await summaryOf("s-crlf"), "First. Second.");
  });
});

test("the summary the template leaves as its placeholder is null", async (t) => {
  const dir = specProject(t);
  await ok(dir, ["spec", "new", "idea-x"]);
  assert.ok(fs.readFileSync(`${dir}/.ai/specs/idea-x/spec.md`, "utf8").includes("Summary: <"));
  const r = await jig(dir, ["spec", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"id":"idea-x","title":"<Spec name>","summary":null,'), r.out);
});

describe("a byte that is not UTF-8 in a title or a summary", () => {
  const ctx = suiteCtx();
  let dir = "";
  before(() => {
    dir = plainRepo(ctx);
    spec(dir, "s-bad", Buffer.from("# Bad\n\nSummary: caf\xc3\xa9 \xe9 tail\n\n## Idea\n", "latin1"));
    spec(dir, "t-bad", Buffer.from("# Caf\xc3\xa9 \xff title\n\nBody.\n", "latin1"));
  });

  // The port reads no locale: the envelope is the same valid UTF-8 whatever LC_ALL says.
  for (const loc of ["C", "en_US.UTF-8", "C.UTF-8"]) {
    test(`is dropped, and the envelope stays valid UTF-8, under LC_ALL=${loc}`, async () => {
      const { specs, raw } = await list(dir, { LC_ALL: loc });
      assert.equal(specs.find((s) => s.id === "s-bad")?.summary, "café  tail");
      assert.equal(specs.find((s) => s.id === "t-bad")?.title, "Café  title");
      assert.ok(raw.includes('"summary":"café  tail"'), raw);
      assert.ok(raw.includes('"id":"t-bad","title":"Café  title"'), raw);
    });
  }
});
