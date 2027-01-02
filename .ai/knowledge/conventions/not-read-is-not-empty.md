---
id: convention-not-read-is-not-empty
type: convention
status: proposed
domains: []
paths:
  - "next/ts/src/core/**"
summary: A failed read, a question not asked and a value never recorded are their own answers, never an empty list, a zero or 'nothing changed'; test the read that fails.
reviewed_at: 2027-01-02
---
# What could not be read is not empty and not zero

A read that failed, a question that was not asked and a value that was never recorded are each their own answer. Code that
turns one of them into an empty list, a zero, "nothing changed" or "long ago" reports something nobody saw.

## Practice

- A function that reads git, a forge, a file or a store gives "unknown" apart from "none": a failure, `undefined`, `null`
  with the reason, or a refusal. The caller decides what an unknown means; where it would let something pass that a value
  could refuse, it refuses or says so.
- A count or a list a person or a gate acts on is not printed over a partial read.
- A missing date, number or finder is shown as missing, never as the oldest date, as zero or by leaving the row out.
- The test of such a read has one case where the read itself fails, not only one where it finds nothing.

## Example

`jig task findings --since` takes the findings and the failure from one read (`collectWhole`) and refuses with the reason
when `jig.db` or a ledger cannot be read in full, instead of counting what is left; a probe of one row before a second,
lenient read passed over a damaged page. A finding with no date is listed as `undated`.

## Rationale

Five tasks between 16 and 31 December 2026 had a P0 or P1 of this kind: a sign-in that failed read as "the project has no
forge" (review-round-on-open-pr F25), a value never measured shown as a measured 0 (finish-metrics-db F1), CI runs asked
for one event only and recorded as none (metrics-forge-ci F1), a git failure read as "no Jig file changed"
(JIG-8-upgrade-accept-commits F6) and a missing date read as long enough ago (JIG-3-findings-sweep F5).
