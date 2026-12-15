// The per-user jig-pr-review (core/install/global-skill.ts; adr-20261112-the-pr-review-skill-is-installed-per-user): the
// cases of tests/globalskill.t.sh, a link moved off a version the install left, and the installer's entry to it, `jig
// self-update --place-skill <source> <version>`, run as a program.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { placeGlobalSkill, skillOwner } from "../src/core/install/global-skill.ts";
import { cleanEnv, proc, repoRoot, tmpDir } from "./helpers.ts";

const links = process.platform !== "win32";
const noLinks = (): boolean => false;

/** A HOME and a minimal framework source root holding the one skill. */
function world(t: { after(fn: () => void): void }, src = "fw"): { home: string; src: string } {
  const home = tmpDir(t, "jig-gs-");
  const s = path.join(home, src);
  fs.mkdirSync(path.join(s, "skills", "jig-pr-review", "references"), { recursive: true });
  fs.writeFileSync(path.join(s, "skills", "jig-pr-review", "SKILL.md"), "skill v1\n");
  fs.writeFileSync(path.join(s, "skills", "jig-pr-review", "references", "draft.md"), "draft\n");
  return { home, src: s };
}

const claude = (home: string): string => path.join(home, ".claude", "skills", "jig-pr-review");
/** A path as the port prints it: its own form, forward slashes on Windows too. */
const shown = (p: string): string => p.replaceAll("\\", "/");
const codex = (home: string): string => path.join(home, ".agents", "skills", "jig-pr-review");
const isLink = (p: string): boolean => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;

test("no runtime, nothing placed and no directory made", (t) => {
  const { home, src } = world(t);
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env: { HOME: home } }), []);
  assert.equal(fs.existsSync(path.join(home, ".claude")), false);
  assert.equal(fs.existsSync(path.join(home, ".agents")), false);
});

test("a source without the skill places nothing", (t) => {
  const { home } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  assert.deepEqual(placeGlobalSkill(path.join(home, "nothing"), "1.2.3", { env: { HOME: home } }), []);
});

test("links into the source for Claude Code and Codex, and a repeat run keeps the link", { skip: !links }, (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  fs.mkdirSync(path.join(home, ".codex"));
  const env = { HOME: home };
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env }), [`pr-review skill: linked ${claude(home)}`, `pr-review skill: linked ${codex(home)}`]);
  assert.ok(isLink(claude(home)) && isLink(codex(home)));
  assert.equal(fs.readFileSync(path.join(claude(home), "SKILL.md"), "utf8"), "skill v1\n");
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env }), [`pr-review skill: linked ${claude(home)}`, `pr-review skill: linked ${codex(home)}`]);
});

test("copies with a marker where links cannot be made, and the next release refreshes its own copy", (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  const env = { HOME: home };
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env, linksWork: noLinks }), [`pr-review skill: copied ${shown(claude(home))} (1.2.3)`]);
  assert.equal(isLink(claude(home)), false);
  assert.equal(fs.readFileSync(path.join(claude(home), "references", "draft.md"), "utf8"), "draft\n");
  assert.equal(fs.readFileSync(path.join(claude(home), ".jig-global"), "utf8"), `source: ${src}\nversion: 1.2.3\n`);
  fs.writeFileSync(path.join(src, "skills", "jig-pr-review", "SKILL.md"), "skill v2\n");
  assert.deepEqual(placeGlobalSkill(src, "1.3.0", { env, linksWork: noLinks }), [`pr-review skill: copied ${shown(claude(home))} (1.3.0)`]);
  assert.equal(fs.readFileSync(path.join(claude(home), "SKILL.md"), "utf8"), "skill v2\n");
  assert.match(fs.readFileSync(path.join(claude(home), ".jig-global"), "utf8"), /version: 1\.3\.0/);
  assert.deepEqual(fs.readdirSync(path.dirname(claude(home))).sort(), [".jig-pr-review.placed", "jig-pr-review"]);
});

test("a skill of the person's own is left alone", (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(claude(home), { recursive: true });
  fs.writeFileSync(path.join(claude(home), "SKILL.md"), "mine\n");
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env: { HOME: home } }), [`pr-review skill: left alone ${shown(claude(home))} (not installed by Jig)`]);
  assert.equal(fs.readFileSync(path.join(claude(home), "SKILL.md"), "utf8"), "mine\n");
  assert.equal(fs.existsSync(path.join(path.dirname(claude(home)), ".jig-pr-review.placed")), false);
});

test("a link elsewhere is left alone", { skip: !links }, (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.dirname(claude(home)), { recursive: true });
  fs.mkdirSync(path.join(home, "other"));
  fs.symlinkSync(path.join(home, "other"), claude(home));
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env: { HOME: home } }), [`pr-review skill: left alone ${shown(claude(home))} (not installed by Jig)`]);
  assert.equal(fs.readlinkSync(claude(home)), path.join(home, "other"));
});

test("a skill the person removed stays removed until the record goes too; each runtime is its own choice", { skip: !links }, (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  fs.mkdirSync(path.join(home, ".codex"));
  const env = { HOME: home };
  placeGlobalSkill(src, "1.2.3", { env });
  const record = path.join(home, ".claude", "skills", ".jig-pr-review.placed");
  assert.ok(fs.existsSync(record) && fs.existsSync(path.join(home, ".agents", "skills", ".jig-pr-review.placed")));
  fs.rmSync(claude(home));
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env }), [
    `pr-review skill: removed by you, left out ${claude(home)} (delete ${record} to have it placed again)`,
    `pr-review skill: linked ${codex(home)}`,
  ]);
  assert.equal(fs.existsSync(claude(home)), false);
  fs.rmSync(record);
  assert.deepEqual(placeGlobalSkill(src, "1.2.3", { env }), [`pr-review skill: linked ${claude(home)}`, `pr-review skill: linked ${codex(home)}`]);
  assert.ok(isLink(claude(home)) && fs.existsSync(record));
});

test("a removed marked copy stays removed as well", (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  const env = { HOME: home };
  placeGlobalSkill(src, "1.2.3", { env, linksWork: noLinks });
  fs.rmSync(claude(home), { recursive: true });
  assert.match(placeGlobalSkill(src, "1.2.3", { env, linksWork: noLinks })[0] ?? "", /^pr-review skill: removed by you, left out /);
  assert.equal(fs.existsSync(claude(home)), false);
});

test("a skill placed before records existed gets its record; one of the person's own gets none", { skip: !links }, (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.dirname(claude(home)), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"));
  fs.mkdirSync(codex(home), { recursive: true });
  fs.symlinkSync(path.join(src, "skills", "jig-pr-review"), claude(home));
  placeGlobalSkill(src, "1.2.3", { env: { HOME: home } });
  assert.ok(fs.existsSync(path.join(home, ".claude", "skills", ".jig-pr-review.placed")));
  assert.equal(fs.existsSync(path.join(home, ".agents", "skills", ".jig-pr-review.placed")), false);
});

test("a link into another version of the same install root is moved to the new one, even once that version is gone", { skip: !links }, (t) => {
  const { home } = world(t, "root/versions/0.2.0");
  const root = path.join(home, "root");
  const v2 = path.join(root, "versions", "0.2.0");
  fs.mkdirSync(path.dirname(claude(home)), { recursive: true });
  // The link a run of 0.1.0 made, into a version since pruned; and the single checkout of the installers up to 0.51.2.
  for (const old of [path.join(root, "versions", "0.1.0", "skills", "jig-pr-review"), path.join(root, "skills", "jig-pr-review")]) {
    fs.rmSync(claude(home), { force: true });
    fs.symlinkSync(old, claude(home));
    assert.equal(skillOwner(claude(home), v2), "moved-link");
    assert.deepEqual(placeGlobalSkill(v2, "0.2.0", { env: { HOME: home } }), [`pr-review skill: linked ${claude(home)}`]);
    assert.equal(fs.readlinkSync(claude(home)), path.join(v2, "skills", "jig-pr-review"));
    assert.equal(skillOwner(claude(home), v2), "link");
  }
  // A link into another root, or deeper below versions/, is the person's.
  for (const other of [path.join(home, "elsewhere", "versions", "0.1.0", "skills", "jig-pr-review"), path.join(root, "versions", "a", "b", "skills", "jig-pr-review")]) {
    fs.rmSync(claude(home), { force: true });
    fs.symlinkSync(other, claude(home));
    assert.equal(skillOwner(claude(home), v2), "foreign");
  }
});

test("a moved link is replaced by a copy where links cannot be made", { skip: !links }, (t) => {
  const { home } = world(t, "root/versions/0.2.0");
  const v2 = path.join(home, "root", "versions", "0.2.0");
  fs.mkdirSync(path.dirname(claude(home)), { recursive: true });
  fs.symlinkSync(path.join(home, "root", "versions", "0.1.0", "skills", "jig-pr-review"), claude(home));
  assert.deepEqual(placeGlobalSkill(v2, "0.2.0", { env: { HOME: home }, linksWork: noLinks }), [`pr-review skill: copied ${shown(claude(home))} (0.2.0)`]);
  assert.equal(isLink(claude(home)), false);
  assert.equal(fs.readFileSync(path.join(claude(home), "SKILL.md"), "utf8"), "skill v1\n");
});

// --- the installer's entry ------------------------------------------------------------------------------------------

test("jig self-update --place-skill prints only the skill's lines, and refuses a wrong count of words", { skip: !links }, (t) => {
  const { home, src } = world(t);
  fs.mkdirSync(path.join(home, ".claude"));
  const port = path.join(repoRoot, "scripts", "jig");
  const env = cleanEnv({ HOME: home });
  const r = proc(port, ["self-update", "--place-skill", src, "1.2.3"], { cwd: home, env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `pr-review skill: linked ${claude(home)}\n`);
  assert.equal(r.stderr, "");
  for (const args of [["--place-skill"], ["--place-skill", src], ["--place-skill", src, "1.2.3", "x"], ["--place-skill", "", "1.2.3"]]) {
    const bad = proc(port, ["self-update", ...args], { cwd: home, env });
    assert.equal(bad.code, 1);
    assert.equal(bad.stdout, "");
    assert.equal(bad.stderr, "jig: error: self-update: --place-skill needs <source> <version>\n");
  }
});
