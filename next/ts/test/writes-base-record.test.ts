// A write keeps to the branch its record names: it waits on that one, and once it is turned down the next name is cut.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, PR, clone } from "./writes-kit.ts";

const EPIC = "epic/idea-x";

test("the branch the record names is the one that waits, and once it is turned down the next name is cut from the epic", async (t) => {
  const c = clone(t);
  const [tip] = c.written(["Second"], { name: `${BRANCH}-2` }) as [string];
  c.putRecord({ branch: `${BRANCH}-2`, commit: tip });
  c.gh.url = PR;
  c.openEpic();

  const refused = await c.opened(EPIC);
  assert.equal(refused.code, "write-still-waits", refused.message);
  assert.ok(refused.message.includes(`${BRANCH}-2 still waits to go into main`), refused.message);

  c.gh.over("CLOSED");
  const w = await c.opened(EPIC);
  assert.deepEqual([w.branch, w.isNew, w.head], [`${BRANCH}-3`, true, c.rev(EPIC)], w.message);
});
