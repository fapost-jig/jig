// The price table and the cost worked out from tokens (core/metrics/prices.ts): list prices, cache arithmetic, and the cases that
// have no cost: an unknown model, a speed that is not standard.

import assert from "node:assert/strict";
import { test } from "node:test";
import { COST_BASIS, PRICES_AS_OF, costOf, priceOf } from "../src/core/metrics/prices.ts";
import type { TokenRow } from "../src/core/metrics/transcripts.ts";

const row = (model: string, o: Partial<TokenRow> = {}): TokenRow => ({ model, speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });

test("the table is the one of 2027-01-02 and names its basis", () => {
  assert.equal(PRICES_AS_OF, "2027-01-02");
  assert.equal(COST_BASIS, "anthropic-api-list-price");
  const table: Array<[string, number, number, number]> = [
    ["fable-5-2", 8, 40, 0.2], ["mythos-5-2", 8, 40, 0.2], ["fable-5-1", 10, 50, 0.25], ["mythos-5-1", 10, 50, 0.25], ["fable-5", 10, 50, 1],
    ["opus-5-6", 4, 20, 0.2], ["sonnet-5-6", 2, 10, 0.1], ["opus-5-5", 4, 20, 0.2], ["opus-5", 5, 25, 0.5], ["opus-4-8", 5, 25, 0.5], ["opus-4-7", 5, 25, 0.5], ["opus-4-6", 5, 25, 0.5],
    ["sonnet-5-5", 2, 10, 0.1], ["sonnet-5", 2, 10, 0.2], ["sonnet-4-6", 3, 15, 0.3], ["haiku-5-5", 0.1, 0.5, 0.01], ["haiku-4-5", 1, 5, 0.1],
  ];
  for (const [name, input, output, read] of table) {
    const p = priceOf(`claude-${name}`);
    assert.deepEqual([p?.input, p?.output, p?.cacheRead], [input, output, read], name);
  }
  assert.equal(priceOf("claude-haiku-4-5-20251001")?.input, 1, "a dated id is the model");
  assert.equal(priceOf("claude-sonnet-9"), undefined);
});

test("cost: input, output, cache read at its own price, cache writes at 1.25x and 2x of the input price", () => {
  const c = costOf([row("claude-sonnet-5-5", { input: 1e6, output: 1e5, cache_read: 2e6, cache_write_5m: 4e5, cache_write_1h: 1e5 })]);
  // 2 + 1 + 0.2 + 1.0 + 0.4
  assert.deepEqual(c, { cost_usd: 4.6, cost_note: null, cost_missing: null });
  assert.equal(costOf([row("claude-fable-5", { cache_read: 1e6 })]).cost_usd, 1, "an explicit cache-read price beats 0.1x");
  assert.equal(costOf([]).cost_usd, 0, "a window that cost nothing is 0, measured");
});

test("no cost, with the reason, for no tokens, an unknown model or a speed that is not standard; a partial sum is never given", () => {
  assert.deepEqual(costOf(null), { cost_usd: null, cost_note: null, cost_missing: "no token data" });
  assert.equal(costOf([row("claude-sonnet-5-5", { input: 1 }), row("claude-mystery-1", { input: 1 })]).cost_missing, "unknown model claude-mystery-1");
  assert.equal(costOf([row("claude-sonnet-5-5", { speed: "fast", input: 1 })]).cost_missing, "speed fast of claude-sonnet-5-5 is not priced");
});

test("haiku 5.5 is priced at its first step and says so", () => {
  const c = costOf([row("claude-haiku-5-5", { input: 1e6, output: 1e6 })]);
  assert.equal(c.cost_usd, 0.6);
  assert.match(c.cost_note ?? "", /first step/);
});
