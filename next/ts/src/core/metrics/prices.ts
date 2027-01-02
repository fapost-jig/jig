// What the tokens of a model cost at Anthropic's API list prices. The journal stores tokens, never money: the cost is worked
// out when it is read, so correcting a price corrects the past. The table is Jig's and a release of Jig updates it. It is an
// estimate: under a Claude Code subscription no money is charged per token.

import type { TokenRow } from "./transcripts.ts";

/** The day the table below was taken from the price list. */
export const PRICES_AS_OF = "2027-01-02";
/** What `cost_usd` is, said in the output. */
export const COST_BASIS = "anthropic-api-list-price";

interface Price {
  /** Dollars per million tokens. */
  readonly input: number;
  readonly output: number;
  /** A read from the cache: 0.1x the input price unless the list says otherwise. */
  readonly cacheRead: number;
  readonly note?: string;
}

function p(input: number, output: number, cacheRead?: number, note?: string): Price {
  return { input, output, cacheRead: cacheRead ?? input / 10, ...(note === undefined ? {} : { note }) };
}

/** By model name without the `claude-` prefix. */
const TABLE: Readonly<Record<string, Price>> = {
  "fable-5-2": p(8, 40, 0.2),
  "mythos-5-2": p(8, 40, 0.2),
  "fable-5-1": p(10, 50, 0.25),
  "mythos-5-1": p(10, 50, 0.25),
  "fable-5": p(10, 50, 1.0),
  "opus-5-6": p(4, 20, 0.2),
  "opus-5-5": p(4, 20, 0.2),
  "opus-5": p(5, 25),
  "opus-4-8": p(5, 25),
  "opus-4-7": p(5, 25),
  "opus-4-6": p(5, 25),
  "sonnet-5-6": p(2, 10, 0.1),
  "sonnet-5-5": p(2, 10, 0.1),
  "sonnet-5": p(2, 10),
  "sonnet-4-6": p(3, 15),
  // Up to 100K tokens a request; above it 0.50/2.50. The tokens of a request are not kept apart, so the lower step is used.
  "haiku-5-5": p(0.1, 0.5, undefined, "haiku-5-5 is priced at its first step (up to 100K tokens a request)"),
  "haiku-4-5": p(1, 5),
};

/** Writing the cache: 1.25x the input price for five minutes, 2x for an hour. */
const WRITE_5M = 1.25;
const WRITE_1H = 2;

/** The price of a model id (`claude-sonnet-5-5`, with or without a date suffix), or undefined. */
export function priceOf(model: string): Price | undefined {
  const name = model.replace(/^claude-/, "").replace(/-[0-9]{8}$/, "");
  return TABLE[name];
}

export interface Cost {
  /** Dollars rounded to 6 decimals; null when a row cannot be priced. */
  readonly cost_usd: number | null;
  /** What to know about a number that is given; null for nothing. */
  readonly cost_note: string | null;
  /** Why there is no number; null when there is one. */
  readonly cost_missing: string | null;
}

/** The cost of the tokens, null (with the reason) when any row has an unknown model or a speed that is not priced. */
export function costOf(rows: readonly TokenRow[] | null): Cost {
  if (rows === null) return { cost_usd: null, cost_note: null, cost_missing: "no token data" };
  let usd = 0;
  const notes = new Set<string>();
  for (const r of rows) {
    if (r.speed !== "standard") return { cost_usd: null, cost_note: null, cost_missing: `speed ${r.speed} of ${r.model} is not priced` };
    const price = priceOf(r.model);
    if (price === undefined) return { cost_usd: null, cost_note: null, cost_missing: `unknown model ${r.model}` };
    if (price.note !== undefined) notes.add(price.note);
    usd +=
      (r.input * price.input +
        r.output * price.output +
        r.cache_read * price.cacheRead +
        r.cache_write_5m * price.input * WRITE_5M +
        r.cache_write_1h * price.input * WRITE_1H) /
      1e6;
  }
  return { cost_usd: Math.round(usd * 1e6) / 1e6, cost_note: notes.size === 0 ? null : [...notes].join("; "), cost_missing: null };
}
