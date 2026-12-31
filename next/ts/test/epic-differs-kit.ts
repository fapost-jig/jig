// The spec of the tests of the decisions that differ from the request (epic-differs-*.test.ts), and the block they make.

export const specPath = (id = "x"): string => `.ai/specs/${id}/spec.md`;

/** A spec with two marked decisions, one over two lines, with a dash and text beyond ASCII. */
export const SPEC = [
  "# Idea x",
  "",
  "## Decisions",
  "",
  "- Differs from the request: sandbox mail goes out with a prefix — asked: no mail from the sandbox;",
  "  because тестеры должны видеть письма.",
  "- One token per account — rejected: a key and a secret.",
  "- Differs from the request: jobs run in the sandbox too — asked: skipped; because QA.",
  "",
].join("\n");

export const FIRST = "- sandbox mail goes out with a prefix — asked: no mail from the sandbox; because тестеры должны видеть письма.";
export const SECOND = "- jobs run in the sandbox too — asked: skipped; because QA.";
export const HEADING = "Decisions that differ from the request:";
export const BLOCK = `${HEADING}\n${FIRST}\n${SECOND}\n`;
