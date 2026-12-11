// What `jig context` and `jig context resolve` select, written the way a project writes its documents: raw frontmatter
// (flow lists, quoted globs), every path-glob form, the status allowlist, and the load policies. The project is a
// directory with a fake git (context-helpers.ts); only the files are real.
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): files_glob_*, files_exact_match, files_csv_list,
// no_match_still_exits_0, status_*, skips_superseded_*, format_paths_*, global_files_*, resolve_load_*,
// resolve_status_proposed_*, resolve_active_and_accepted_*, resolve_domain_only_match_*, resolve_requires_*_is_fatal.
// Rests on ADR-0014 (context), ADR-0016 (a proposed document is invisible) and ADR-0004 (frontmatter).

import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import { jigContext, knowledgeProject, write } from "./context-helpers.ts";
import { labelled } from "./context-project-helpers.ts";

/** A document with its frontmatter lines exactly as given. */
function raw(dir: string, rel: string, ...front: string[]): void {
  write(dir, `.ai/knowledge/${rel}`, `---\n${front.join("\n")}\n---\n`);
}

const active = (id: string, ...more: string[]): string[] => [`id: ${id}`, "type: feature", "status: active", ...more];

test("a path glob matches in every form a document writes it, and the row names the glob", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "features/flow.md", ...active("feature-flow", "paths:", '  - "src/Flow/**"'));
  raw(dir, "features/dir.md", ...active("feature-dir", "paths:", "  - src/Dir/"));
  raw(dir, "features/trigger.md", ...active("feature-trigger", "paths:", '  - "app/Services/Trigger*"'));
  raw(dir, "conventions/shellish.md", ...active("convention-shellish", "paths:", '  - "**/*.sh"'));
  raw(dir, "features/exact.md", ...active("feature-exact", "paths:", '  - "docs/EXAMPLE.md"'));
  const rows = async (...files: string[]): Promise<string[]> => labelled((await jigContext(dir, ["--files", files.join(",")])).out, "matched");
  assert.deepEqual(await rows("src/Flow/A.php"), ["matched:   .ai/knowledge/features/flow.md  (paths: src/Flow/**)"]);
  assert.deepEqual(await rows("src/Flow/a/b/C.php"), ["matched:   .ai/knowledge/features/flow.md  (paths: src/Flow/**)"]);
  assert.deepEqual(await rows("src/Dir/A.php"), ["matched:   .ai/knowledge/features/dir.md  (paths: src/Dir/)"]);
  assert.deepEqual(await rows("app/Services/TriggerService.php"), ["matched:   .ai/knowledge/features/trigger.md  (paths: app/Services/Trigger*)"]);
  assert.deepEqual(await rows("app/Services/Other/TriggerService.php"), []);
  assert.deepEqual(await rows("scripts/lib/foo.sh"), ["matched:   .ai/knowledge/conventions/shellish.md  (paths: **/*.sh)"]);
  assert.deepEqual(await rows("top.sh"), ["matched:   .ai/knowledge/conventions/shellish.md  (paths: **/*.sh)"]);
  assert.deepEqual(await rows("docs/EXAMPLE.md"), ["matched:   .ai/knowledge/features/exact.md  (paths: docs/EXAMPLE.md)"]);
  assert.deepEqual(await rows("docs/OTHER.md"), []);
  const none = await jigContext(dir, ["--files", "nonexistent/path.php"]);
  assert.deepEqual([none.code, labelled(none.out, "global").length, labelled(none.out, "matched")], [0, 3, []]);
});

test("the files list is a comma list or stdin, and the matches come out sorted by path in the paths form", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "features/zzz.md", ...active("feature-zzz", "paths:", '  - "x.php"'));
  raw(dir, "features/aaa.md", ...active("feature-aaa", "paths:", '  - "x.php"'));
  raw(dir, "features/b.md", ...active("feature-b", "paths:", '  - "b.php"'));
  const csv = await jigContext(dir, ["--files", "x.php,b.php", "--format", "paths"]);
  assert.deepEqual(csv.out.split("\n").filter((l) => l.includes("features")), ["aaa", "b", "zzz"].map((n) => `.ai/knowledge/features/${n}.md`));
  const stdin = await jigContext(dir, ["--files", "-", "--format", "paths"], {}, "b.php\n");
  assert.deepEqual(stdin.out.split("\n").filter((l) => l.includes("features")), [".ai/knowledge/features/b.md"]);
  const list = await jigContext(dir, ["--files", "x.php,b.php", "--format", "paths"]);
  for (const bad of ["global:", "matched:", "("]) assert.equal(list.out.includes(bad), false, bad);
  assert.equal(list.out.split("\n")[0], ".ai/knowledge/GLOSSARY.md");
});

test("a flow list of domains matches the domains given, and no domains given means no match on domains", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "adr/0007-x.md", "id: adr-0007-x", "type: adr", "status: accepted", "date: 2026-01-01", "domains: [triggers]");
  const given = await jigContext(dir, ["--domains", "triggers"]);
  assert.deepEqual(labelled(given.out, "matched"), ["matched:   .ai/knowledge/adr/0007-x.md  (domains: triggers)"]);
  assert.equal((await jigContext(dir, [])).out.includes("0007-x.md"), false);
});

test("status: superseded, deprecated, rejected, proposed and unknown values are left out unless --all; active and accepted always show", async (t) => {
  const dir = knowledgeProject(t);
  for (const [dirName, s] of [["features", "active"], ["adr", "accepted"], ["features", "superseded"], ["features", "deprecated"], ["adr", "rejected"], ["features", "proposed"], ["features", "banana"]] as const) {
    raw(dir, `${dirName}/${s}.md`, `id: doc-${s}`, `type: ${dirName === "adr" ? "adr" : "feature"}`, `status: ${s}`, "date: 2026-01-01", "paths:", '  - "x.php"');
  }
  const shown = (out: string): string[] => labelled(out, "matched").map((l) => path.basename(l.split(/ +/)[1] as string));
  assert.deepEqual(shown((await jigContext(dir, ["--files", "x.php"])).out), ["accepted.md", "active.md"]);
  const all = await jigContext(dir, ["--files", "x.php", "--all"]);
  for (const s of ["superseded", "deprecated", "rejected", "proposed", "banana"]) assert.ok(all.out.includes(`${s}.md`), s);
  // resolve reads the same allowlist: an unknown status is not resolved, with or without a catalog
  const resolved = await jigContext(dir, ["resolve", "--no-task", "--files", "x.php"]);
  assert.equal(resolved.out.includes("banana.md"), false);
});

test("the global documents are listed when present and left out when absent", async (t) => {
  const dir = knowledgeProject(t);
  const r = await jigContext(dir, []);
  assert.deepEqual(labelled(r.out, "global"), ["GLOSSARY", "ARCHITECTURE", "RULES"].map((g) => `global:    .ai/knowledge/${g}.md`));
  fs.rmSync(path.join(dir, ".ai/knowledge/ARCHITECTURE.md"));
  const absent = await jigContext(dir, []);
  assert.equal(absent.code, 0);
  assert.equal(absent.out.includes("ARCHITECTURE.md"), false);
  assert.ok(absent.out.includes("global:    .ai/knowledge/GLOSSARY.md"));
});

test("resolve: load always needs no selector, accepted counts like active, a proposed one is neither required nor in the catalog unless --all", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "features/always.md", ...active("feature-always", "load: always"));
  raw(dir, "adr/0001-accepted.md", "id: adr-0001-accepted", "type: adr", "status: accepted", "date: 2026-01-01", "load: always");
  raw(dir, "features/prop.md", "id: feature-prop", "type: feature", "status: proposed", "load: always", "domains: [payments]");
  const r = await jigContext(dir, ["resolve", "--domains", "payments", "--catalog", "--no-task", "--files", "zzz"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(labelled(r.out, "required"), [
    "required:  .ai/knowledge/adr/0001-accepted.md  (load: always)",
    "required:  .ai/knowledge/features/always.md  (load: always)",
  ]);
  assert.deepEqual(labelled(r.out, "catalog"), []);
  const all = await jigContext(dir, ["resolve", "--domains", "payments", "--catalog", "--all", "--no-task", "--files", "zzz"]);
  assert.ok(labelled(all.out, "required").includes("required:  .ai/knowledge/features/prop.md  (load: always)"), all.out);
});

test("resolve: load domain is needed by its domain or by a file it names, never by a file alone when it names none", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "domains/payments/RULES.md", "id: rule-payments", "type: rule", "status: active", "domains: [payments]", "load: domain");
  raw(dir, "domains/knowledge/RULES.md", "id: rule-knowledge", "type: rule", "status: active", "domains: [knowledge]", "paths:", '  - "scripts/lib/knowledge.sh"', "load: domain");
  const required = async (...args: string[]): Promise<string[]> => labelled((await jigContext(dir, ["resolve", "--no-task", ...args])).out, "required");
  assert.deepEqual(await required("--domains", "payments", "--files", "zzz"), ["required:  .ai/knowledge/domains/payments/RULES.md  (domains: payments)"]);
  assert.deepEqual(await required("--files", "zzz"), []);
  assert.deepEqual(await required("--files", "src/Payments/Charge.php"), []);
  assert.deepEqual(await required("--files", "scripts/lib/knowledge.sh"), ["required:  .ai/knowledge/domains/knowledge/RULES.md  (paths: scripts/lib/knowledge.sh)"]);
  assert.deepEqual(await required("--files", "scripts/lib/other.sh"), []);
});

test("resolve: a domain-only match is catalog and never required, and matched by paths, topics and domains alike", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "features/checkout.md", ...active("feature-checkout", "domains: [payments]", 'summary: "How checkout builds an order."', "topics: [refunds]", "paths:", '  - "src/Checkout/**"'));
  const domain = await jigContext(dir, ["resolve", "--no-task", "--files", "zzz", "--domains", "payments", "--catalog"]);
  assert.deepEqual(labelled(domain.out, "required"), []);
  assert.deepEqual(labelled(domain.out, "catalog"), ["catalog:   .ai/knowledge/features/checkout.md  [feature-checkout] How checkout builds an order."]);
  const paths = await jigContext(dir, ["resolve", "--no-task", "--files", "src/Checkout/Order.php"]);
  assert.deepEqual(labelled(paths.out, "required"), ["required:  .ai/knowledge/features/checkout.md  (paths: src/Checkout/**)"]);
  const topics = await jigContext(dir, ["resolve", "--no-task", "--files", "zzz", "--topics", "refunds"]);
  assert.deepEqual(labelled(topics.out, "required"), ["required:  .ai/knowledge/features/checkout.md  (topics: refunds)"]);
});

test("resolve: a required document that is deprecated or proposed is fatal, with the way out named", async (t) => {
  const dir = knowledgeProject(t);
  raw(dir, "features/a.md", ...active("feature-a", "load: always", "requires: [feature-old]"));
  for (const status of ["deprecated", "proposed"]) {
    raw(dir, "features/old.md", "id: feature-old", "type: feature", `status: ${status}`);
    const r = await jigContext(dir, ["resolve", "--no-task", "--files", "zzz"]);
    assert.deepEqual([r.code, r.out], [1, ""], status);
    assert.equal(r.err, "jig: error: context: .ai/knowledge/features/a.md requires unknown or inactive document: feature-old; run: jig knowledge check\n", status);
  }
  fs.rmSync(path.join(dir, ".ai/knowledge/features/old.md"));
  raw(dir, "features/a.md", ...active("feature-a", "load: always", "requires: [feature-ghost]"));
  const ghost = await jigContext(dir, ["resolve", "--no-task", "--files", "zzz"]);
  assert.equal(ghost.err, "jig: error: context: .ai/knowledge/features/a.md requires unknown or inactive document: feature-ghost; run: jig knowledge check\n");
});
