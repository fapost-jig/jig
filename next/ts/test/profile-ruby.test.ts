// The ruby module (core/verify/profiles/ruby.ts) against a stub `bundle` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ruby } from "../src/core/verify/profiles/ruby.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "lint", field: "command", value: "bundle exec rubocop" },
  { role: "lint", field: "narrowed", value: "{selection}" },
  { role: "tests", field: "narrowed", value: "{selection}" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

const LOCK = "GEM\n  specs:\n    rspec-core (3.13.0)\n    rubocop (1.60.0)\n";

/** A project with files, and a `bin/` holding a `bundle` that answers `--version` and logs every other call. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "bundle"), `#!/bin/sh\ncase "$*" in *--version) echo "1.0"; exit 0 ;; esac\necho "bundle $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withBundle = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "ruby", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return ruby(input, { root: p.root, env: { PATH: withBundle ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a narrowed rspec run lints the changed file and runs the spec named after it", skipOnWindows, async (t) => {
  const p = project(t, { "Gemfile.lock": LOCK, "app/models/user.rb": "", "spec/models/user_spec.rb": "" });
  const r = await run(p, { scope: changed("app/models/user.rb") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "ruby: lint (rubocop): pass (1.0, scope: 1 files)\nruby: tests (rspec): pass (1.0, scope: 1 test files)\n");
  assert.deepEqual(calls(p), ["bundle exec rubocop app/models/user.rb", "bundle exec rspec spec/models/user_spec.rb"]);
});

test("a lib file with no spec runs the full set, and says why", skipOnWindows, async (t) => {
  const p = project(t, { "Gemfile.lock": LOCK, "lib/tool.rb": "" });
  const r = await run(p, { scope: changed("lib/tool.rb") });
  assert.match(r.output, /ruby: tests \(rspec\): pass \(1\.0, scope: no test is named after lib\/tool\.rb, ran full set\)/);
});

test("without bundle both checks skip and the run ends 2; with no runner the tests skip by name", skipOnWindows, async (t) => {
  const p = project(t, { "Gemfile.lock": LOCK });
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(r.output, "ruby: lint (rubocop): skip (bundle not found on PATH)\nruby: tests (rspec): skip (bundle not found on PATH)\n");
  const bare = project(t, { "Gemfile.lock": "GEM\n" });
  const plan = await run(bare, { explain: true });
  assert.equal(plan.output, "PLAN ruby: lint (rubocop): skip (rubocop not listed in Gemfile.lock)\nPLAN ruby: tests: skip (no rspec or minitest runner found)\n");
});

test("minitest through rake cannot narrow: the plan says so", skipOnWindows, async (t) => {
  const p = project(t, { "Gemfile.lock": "GEM\n", Rakefile: "", "test/a_test.rb": "" });
  const r = await run(p, { explain: true, scope: changed("test/a_test.rb") });
  assert.match(r.output, /PLAN ruby: tests \(minitest\): full \(rake test cannot narrow by file\)/);
});
