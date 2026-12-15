// The comparison of the host's runtime with what a project asks for (core/verify/hostruntime.ts `hrSatisfies`): 0 meets, 1
// does not, 2 cannot be judged. The forms read are the common ones of composer.json `require.php`, package.json `engines.node`
// and `.python-version`; anything else is "could not compare", never a quiet ok.
//
// Moved from tests/hostruntime.t.sh (task bash-tests-to-ts-7): `_hr_satisfies`, called with a host version, a constraint and the
// mode of the file it came from. Rests on adr-20261001-checks-run-where-the-project-runs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hrSatisfies } from "../src/core/verify/hostruntime.ts";

type Case = readonly [expected: 0 | 1 | 2, host: string, constraint: string, mode: string];

function check(cases: readonly Case[]): void {
  for (const [expected, host, constraint, mode] of cases) {
    assert.equal(hrSatisfies(host, constraint, mode), expected, `${host} against '${constraint}' (${mode})`);
  }
}

test("caret, ranges, wildcards and alternatives of composer", () => {
  check([
    [1, "8.2.12", "^8.4", "composer"],
    [0, "8.4.1", "^8.4", "composer"],
    [1, "9.0.0", "^8.4", "composer"],
    [0, "8.3.0", ">=8.2 <8.5", "composer"],
    [1, "8.5.0", ">=8.2 <8.5", "composer"],
    [1, "8.5.0", ">=8.2,<8.5", "composer"],
    [0, "8.2.0", "^8.4 || ^8.2", "composer"],
    [1, "7.4.0", "^8.4 | ^8.2", "composer"],
    [0, "8.2.9", "8.2.*", "composer"],
    [1, "8.3.0", "8.2.*", "composer"],
    [0, "0.2.5", "^0.2.3", "composer"],
    [1, "0.3.0", "^0.2.3", "composer"],
  ]);
});

test("a tilde means one thing to composer and another to npm", () => {
  check([
    [0, "3.12.0", "~3.11", "composer"],
    [1, "3.12.0", "~3.11", "npm"],
    [0, "3.11.9", "~3.11", "npm"],
    [1, "3.12.0", "~3.11.2", "composer"],
  ]);
});

test("the version forms of package.json engines and of .python-version", () => {
  check([
    [0, "20.1.0", ">=20", "npm"],
    [1, "18.0.0", ">=20", "npm"],
    [1, "18.0.0", ">= 20", "npm"],
    [0, "20.0.0", "*", "npm"],
    [0, "3.12.3", "3.12", "prefix"],
    [1, "3.11.3", "3.12", "prefix"],
    [0, "3.12.3", "3.12.3", "prefix"],
    [1, "3.12.4", "3.12.3", "prefix"],
  ]);
});

test("forms it cannot judge are never ok, and an alternative it cannot read never turns a definite no into ok", () => {
  check([
    [2, "8.4.0", "8.1 - 8.5", "composer"],
    [2, "8.4.0", "^8.4@dev", "composer"],
    [2, "8.4.0", "dev-main", "composer"],
    [2, "20.0.0", ">20", "npm"],
    [2, "8.4.0", "", "composer"],
    // One alternative it can read and meets is enough; one it cannot read does not turn a definite "no" into "ok".
    [0, "8.4.0", "^8.4 || dev-main", "composer"],
    [2, "8.1.0", "^8.4 || dev-main", "composer"],
  ]);
});
