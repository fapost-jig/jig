// What tools/affected-tests.ts says of this package itself: which test reads which page of this repository, that the map sends
// each such page to the suite, that a change deep in the core is narrowed here, and the tool as a program. The kinds of edge
// and of path are held on a planted package in affected-tests.test.ts.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { affectedTests, readsOf } from "../tools/affected-tests.ts";
import type { Affected } from "../tools/affected-tests.ts";
import { mapApply } from "../src/core/verify/map.ts";
import { tmpDir } from "./helpers.ts";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.join(PKG, "..", "..");

/** The pages of this repository that tests of this suite read, with those tests. */
const READ: Readonly<Record<string, readonly string[]>> = {
  "docs/configuration.mdx": ["test/config-keys-registry.test.ts"],
  "docs/install.mdx": ["test/adapters-install.test.ts"],
  "docs/manual-control.mdx": ["test/adapters-install.test.ts"],
  "schemas/config.md": ["test/config-keys-registry.test.ts"],
  "schemas/json.md": ["test/errors.test.ts"],
  "schemas/state.md": ["test/schemas.test.ts"],
  "skills/jig-setup/SKILL.md": ["test/config-keys-registry.test.ts"],
  "skills/jig-task/references/priority.md": ["test/adapters-install.test.ts"],
};

/** The test files that name a page of docs/ or schemas/ as data and do not read it: the map's and the selection's tests. */
const NAMES_ONLY: readonly string[] = ["test/affected-tests-here.test.ts", "test/affected-tests.test.ts", "test/verify-carry.test.ts", "test/verify-profile-maps.test.ts"];

/** Every document under docs/, schemas/ and skills/ of this repository, from its root. */
function pages(): string[] {
  return ["docs", "schemas", "skills"].flatMap((d) =>
    fs.readdirSync(path.join(REPO, d), { recursive: true, encoding: "utf8" }).filter((f) => /\.mdx?$/.test(f)).map((f) => `${d}/${f.split(path.sep).join("/")}`),
  );
}

/**
 * The pages of docs/ and schemas/ that `text` names in quotes, whole or in parts, whatever it does with them: wider than what
 * the selection takes for a read. Not of skills/: a dozen tests name a skill's file in a project they installed, so there the
 * guard sees what the selection sees.
 */
function namedPages(text: string, all: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  if (!/\b(?:docs|schemas)\b/.test(text)) return [];
  for (const m of text.matchAll(/(["'`])[^"'`\n]+\1(?:\s*,\s*(["'`])[^"'`\n]+\2)*/g)) {
    const words = [...m[0].matchAll(/["'`]([^"'`\n]+)["'`]/g)].map((w) => (w[1] as string).replace(/^\$\{\w+\}\//, ""));
    words.forEach((w, i) => {
      if (!/^(?:docs|schemas)\b/.test(w)) return;
      for (let j = i + 1; j <= words.length; j++) if (all.has(words.slice(i, j).join("/"))) out.add(words.slice(i, j).join("/"));
    });
  }
  return [...out].sort();
}

/** The files of the suite and its tools with their text, fixtures left out. */
function suiteTexts(): Array<readonly [string, string]> {
  const rel = ["test", "tools"].flatMap((d) => fs.readdirSync(path.join(PKG, d), { recursive: true, encoding: "utf8" }).map((e) => `${d}/${e.split(path.sep).join("/")}`));
  return rel.filter((f) => f.endsWith(".ts") && !f.startsWith("test/fixtures/")).map((f) => [f, fs.readFileSync(path.join(PKG, f), "utf8")] as const);
}

// Goes red when a test stops reading its page, when one starts reading a page this list does not hold, and when the map does
// not send a page of the list here.
test("the pages of this repository that tests of this suite read are these, and the map and the selection know each of them", () => {
  const all = new Set(pages());
  // The detector sees each form, and stays silent about a page that is not there (conventions/detectors.md).
  assert.deepEqual(namedPages('const PAGE = "docs/concepts.mdx"; join(root, PAGE); f(root, "docs", "install.mdx", "utf8"); `${root}/schemas/spec.md`; "docs/no-such.mdx"', all), ["docs/concepts.mdx", "docs/install.mdx", "schemas/spec.md"]);

  const texts = suiteTexts();
  const seen: Record<string, string[]> = {};
  for (const [f, text] of texts) for (const page of readsOf(f, text, "next/ts")) if (all.has(page)) (seen[page] ??= []).push(f);
  assert.deepEqual(seen, READ, "the files that read each page: a page more needs a line in .ai/verify/shell.map (next-ts::) and one in READ");

  const named = texts.map(([f, text]) => [f, namedPages(text, all)] as const).filter(([, p]) => p.length > 0);
  const unknown = named.flatMap(([f, p]) => (NAMES_ONLY.includes(f) ? [] : p.filter((page) => !(READ[page] ?? []).includes(f)).map((page) => `${f}: ${page}`)));
  assert.deepEqual(unknown, [], "a file that reads a page builds its path as readsOf sees it (tools/affected-tests.ts); one that only names it belongs in NAMES_ONLY");
  assert.deepEqual(NAMES_ONLY.filter((f) => !named.some(([n]) => n === f)), [], "these of NAMES_ONLY name no page any more");

  const map = fs.readFileSync(path.join(REPO, ".ai", "verify", "shell.map"), "utf8");
  for (const line of mapApply(map, Object.keys(READ))) assert.ok((line.split("\t")[1] ?? "").split(" ").includes("next-ts::"), line);
  const a = affectedTests({ pkg: PKG, pkgRel: "next/ts", changed: Object.keys(READ), map });
  assert.deepEqual([a.files, a.left], [[...new Set(Object.values(READ).flat())].sort(), []]);
});

test("on this package a module deep in the core and a generated schema are narrowed, and what most of the suite goes through stays bounded", () => {
  const map = fs.readFileSync(path.join(REPO, ".ai", "verify", "shell.map"), "utf8");
  const ask = (...changed: string[]): Affected => affectedTests({ pkg: PKG, pkgRel: "next/ts", changed, map });
  const deep = ask("next/ts/src/core/housekeeping/housekeeping.ts", "next/ts/schemas/task-state.schema.json");
  assert.deepEqual(deep.left, []);
  for (const f of ["test/housekeeping.test.ts", "test/schemas.test.ts"]) assert.ok(deep.files.includes(f), deep.files.join(" "));
  const broad = ask("next/ts/test/helpers.ts", "next/ts/package.json", "templates/config.yaml", "next/ts/src/cli/run.ts");
  assert.ok(broad.files.length * 2 <= broad.suite, `${broad.files.length} of ${broad.suite}`);
  assert.equal(broad.left.length, 4, broad.left.join("\n"));
});

test("the tool answers through a linked checkout, starts with the size of the suite, and fails rather than answer nothing", { skip: process.platform === "win32" }, (t) => {
  const link = path.join(tmpDir(t), "linked");
  fs.symlinkSync(PKG, link);
  const ask = (list: string, ...args: string[]) => spawnSync(process.execPath, [path.join(link, "tools", "affected-tests.ts"), ...args], { input: list, encoding: "utf8" });
  assert.match(ask("next/ts/package.json\ndocs/install.mdx\n", "-").stdout, /^suite \d+\nleft next\/ts\/package\.json: [^\n]+\ntest\/adapters-install\.test\.ts\n(?:test\/[^\n]+\n)*$/);
  const broken = ask("", path.join(link, "no-such-list"));
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, "");
  assert.match(broken.stderr, /^affected-tests: ENOENT/);
});
