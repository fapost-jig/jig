// The setting `monitor.steps`: a key of the project's file and of a person's own, and the values it takes. That `jig monitor` reads it,
// and that `--steps` answers before it, is test/scenario/monitor.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KEY_ROWS, isLocalKey, isLocalOnlyKey } from "../src/core/config/registry.ts";
import { configValueProblem } from "../src/core/config/validate.ts";

test("monitor.steps is listed with its default, may be set by a person for themselves, and takes whole numbers from 1 to 50", () => {
  const row = KEY_ROWS.find((r) => r.key === "monitor.steps");
  assert.deepEqual([row?.default, row?.kind], ["10", "number"]);
  assert.deepEqual([isLocalKey("monitor.steps"), isLocalOnlyKey("monitor.steps")], [true, false]);
  for (const v of ["1", "10", "50"]) assert.equal(configValueProblem("monitor.steps", v), undefined, v);
  for (const v of ["0", "-1", "1.5", "ten", "51", "9999"]) assert.match(configValueProblem("monitor.steps", v) ?? "", /whole number of steps \(1 to 50\)/, v);
});
