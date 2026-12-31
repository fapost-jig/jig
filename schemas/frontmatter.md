# Knowledge document frontmatter

Applies to every file under `.ai/knowledge/` except the three global documents.
`.ai/knowledge/GLOSSARY.md`, `.ai/knowledge/ARCHITECTURE.md` and
`.ai/knowledge/RULES.md` are global and carry no frontmatter — recognised by their
repository-relative path, so `domains/payments/RULES.md` is an ordinary document that
must carry frontmatter like any other.
Reference: ADR-0004. The subset below is the whole grammar, and it is what a line reader
(`next/ts/src/core/storage/frontmatter-bash.ts`, no YAML library) reads: the `jig knowledge` commands
use it throughout. `jig context` reads the block with the YAML library (`storage/frontmatter.ts`, the
failsafe schema, every scalar a string) and falls back to the line reader only for a block YAML refuses
(below), so a document with valid YAML that the line reader reads differently (`'single quotes'`,
an unindented `- item`) answers by YAML in `jig context`.

## Grammar

```
---
key: scalar
key: [item, item]
key:
  - item
  - "quoted item"
---
```

- The block starts on line 1 with `---` and ends at the next line that is exactly `---`.
- Keys are `[a-z_]+`. Scalars run to end of line; a trailing `# comment` is stripped.
- Lists are either inline `[a, b]` or block `  - item` (two-space indent, one level).
  Items may be double-quoted; quotes are stripped.
- No nesting, no multi-line scalars, no anchors.
- A value may not contain `#` or `"`: the reader strips a trailing comment before it
  strips quotes, and the grammar has no escape. The writers refuse such a value
  rather than write one that reads back corrupted.
- **A scalar containing `: ` must be double-quoted.** jig's own reader takes
  everything after the first `key: ` and so accepts `summary: Terms: a, b`, but a
  real YAML parser reads it as a nested mapping and rejects the whole document —
  which is how editors and any other tool see this file. `fm_set` (and therefore
  `jig knowledge summary`) quotes it for you; `jig knowledge check` fails a document
  where something else wrote it unquoted.
- **A value that starts with a character YAML reserves must be double-quoted**: `*`, `&`, `!`, `@`,
  `%`, `` ` ``, `[`, `{` — `paths: ["*.md"]`, `  - "[id]/**"`. The commands that write frontmatter quote it;
  `jig knowledge check` fails a document where it is not.
- A document with a fault YAML finds is still read, line by line, never refused; a value that only wants its quotes
  is read whole, but after a duplicate key or an unclosed `[` a field may be missing or wrong. `jig context`,
  `jig knowledge stale` and `jig knowledge paths` warn about a document YAML refuses, once each, on stderr,
  and `jig knowledge check` fails it once for every line with a fault.
- `--domains` and `--paths` on `jig knowledge new` are comma-separated, so a single
  glob cannot itself contain a comma. Add such a glob with
  `jig knowledge paths add <id> <glob>`, which takes one value.

## Fields

| Field | Required | Values |
|---|---|---|
| `id` | yes | `^[a-z0-9-]+$`, unique across `.ai/knowledge/`; prefix with the type: `feature-`, `adr-YYYYMMDD-` (legacy `adr-NNNN-`), `convention-`, `domain-`, `glossary-`, `rule-` |
| `type` | yes | `feature`, `adr`, `convention`, `domain`, `glossary`, `rule` |
| `status` | yes | `proposed` for any type; then everything except adr: `active`, `deprecated`, `superseded`, `rejected`; adr: `accepted`, `superseded`, `deprecated`, `rejected` |
| `date` | adr only | `YYYY-MM-DD` |
| `summary` | no | one-line scalar shown in the `jig context resolve --catalog` listing |
| `domains` | no | list of `^[a-z0-9-]+$` tags used by `jig context --domains` |
| `topics` | no | list of `^[a-z0-9-]+$` tags describing conceptual applicability, matched by `jig context --topics`; how a document reaches a task that touches no file it claims |
| `load` | no | `always`, `domain`, `matched` (default `matched`) or `stage` — see below |
| `stages` | no | list of route-stage names; additive promotion for matched catalog documents inside entered domains (ADR-0021); with `load: stage`, the only stages the document is required at |
| `requires` | no | list of document ids that must be loaded whenever this document is; transitive and acyclic |
| `paths` | no | list of globs relative to the repository root, matched by `jig context --files`; `**` matches any depth. `*` is the only wildcard — `?`, `[...]` and brace groups (`{a,b}`) are literal characters, not glob syntax. A glob ending in `/` names a directory and matches any file under it, including directly under it, the same as if `*` (or `**`) had been appended — never the directory itself: a glob is checked against files that exist, and an otherwise-empty directory is not a match (ADR-20260930-a-paths-glob-has-one-wildcard) |
| `exemplars` | no | list of files of the repository to follow as examples, exact paths; written by `jig knowledge exemplars` (see Exemplars) |
| `supersedes` | no | id of the document this one replaces; written by `jig knowledge supersede`, which also sets the old document's `status: superseded` |
| `reviewed_at` | no | `YYYY-MM-DD`, when the document was last reconciled with the code it describes; read by `jig knowledge stale` (ADR-0010) |
| `source` | no | repository-relative path of an existing tracked file this document links; makes it a stub (see below, ADR-0036) |
| `source_hash` | no | git blob hash of the source as a human approved it; written by `jig knowledge accept` and `jig knowledge reviewed` on a stub, never by hand |

## Linked sources

A stub links a project's existing rule document instead of copying it (ADR-0036). It lives in
`.ai/knowledge/sources/<slug>.md` — navigation only, like `domains/` — has `type` `adr`, `convention` or
`feature` (what the source is), id `<type>-<slug>`, and no `date` even as an ADR. Its body is a heading
and a relative link to the source.

`source` must be a regular, non-symlink file git tracks with exactly this case, not absolute, without
dot segments, not under `.ai/`, without `#`, `"`, a backslash, brackets, parentheses, a tab or a newline,
and never `CLAUDE.local.md`. One source has at most one stub.

**An accepted stub hands agents its source.** A stub is created `proposed` (`--source` requires
`--proposed`); `jig knowledge accept` takes it only while git tracks the source with exact case, and
records `source_hash`. Both forms of `jig context` select it by its own fields and name the source as
the path to read, with `linked by <id>`; the context ledger hashes the source. A missing source is
listed in the catalog as `missing source: <path>` and fails resolution only when the stub is selected.

A source is `ok` when it hashes to `source_hash`, `changed` when it does not, `unrecorded` when no hash
is recorded (counted as changed) and `missing` when it is gone. `jig status` prints
`sources changed: N` when N > 0, `jig knowledge stale` lists `changed:` lines, and
`jig knowledge sources [--diff <id>]` shows each link and the difference from the approved text.
`jig knowledge reviewed <id>` approves the current text.

`jig knowledge changed` lists edits to the sources of non-retired stubs as `source of <id>` (`, a decision
record` for an ADR stub). `jig knowledge adr-convention` prints, for every directory that holds an ADR stub's
source, `adr-dir: <dir>  next <n>  width <w>  example <file>`, or `unnumbered`, `(missing)`, `none`.

## Exemplars

`exemplars:` names code of the project to write like: "a new adapter is written like this one". Each item is one
file, a plain path from the repository root: not absolute, no dot segments, no trailing `/`, without `\`, `"`, `#`,
`*`, a tab or a line break. Brackets, parentheses, spaces and non-ASCII letters are fine. The document says what to
copy; a written rule outranks the example. One file for a convention is usually enough; there is no limit. The list is a block list as in
Grammar, or `exemplars: []`.

```
jig knowledge exemplars add <id> <path>
jig knowledge exemplars remove <id> <path>
```

`add` refuses a path that is not a file of the repository with exactly that case (tracked, or new and not ignored),
or that is a symlink; `remove` takes any listed path out. Both refuse a list the line reader cannot read whole.

Both forms of `jig context` print the exemplars of the documents whose bodies they select (`matched:`, `required:`),
never of a proposed or retired document, one row per file after those rows:

```
exemplar:  src/adapters/ftp.ts  (example to follow for convention-adapters)
exemplar:  src/adapters/old.ts  (missing; named by convention-adapters)
```

A missing file never fails resolution; `jig knowledge check` fails it. An exemplar is code, not knowledge:
`--format paths`, `guard`, `pending` and `acknowledge` do not know it.

## Copied documents

An untracked or ignored rule file is copied, not linked: `jig knowledge new <adr|convention|feature> <slug>
--copy <path> [--secrets-reviewed]`. The path follows the `source` shape rules — which refuse anything inside
a `.git/` directory, in any case — and must be a regular file with one link, not a symlink, under no
symlinked directory leading outside the repository, and not tracked by git. Lines
that look like secrets are reported as `line <n>: <kind>` — never the value — and refuse the copy until
`--secrets-reviewed`. The document gets its type's frontmatter with `status: proposed`, and the file's
content as its body; another tool's leading `---` block is dropped and printed. The original is never
written or deleted. A copy carries no `source`: it is an ordinary document from then on.

## Proposed knowledge

`status: proposed` is knowledge that has been written but not agreed to. The document
sits at its real path, is validated by `jig knowledge check`, and shows up as an ordinary
git diff — but **`jig context` never resolves it**, so nothing inferred can reach an
agent's context before a human decides. A proposal ends one of two ways, and either way
the document stays at its path — nothing under `.ai/knowledge/` is deleted by these
commands:

```
jig knowledge proposed          # list documents awaiting a decision
jig knowledge accept <id>...    # proposed -> active (adr: accepted)
jig knowledge reject <id>...    # proposed -> rejected
```

Resolution uses an allowlist — only `active` and `accepted` are loaded, listed in the
catalog, or usable as a `requires` target. A denylist of retired values would resolve
anything it had not heard of, including `proposed` and including a typo. `rejected` is
absent from that allowlist like every other historical status, so a rejected document
stays at its path and never resolves — it reads exactly like a `deprecated` or
`superseded` one to `jig context`. `--all` still shows everything, which is how a
proposed or rejected document is reviewed.

`jig-map` is the skill that writes proposed documents; nothing stops a human writing one
by hand.

## Load policy

`load` decides when `jig context resolve` requires a document's full body:

| Value | Required when |
|---|---|
| `always` | every resolution |
| `domain` | one of its `domains` is among the entered domains |
| `matched` (default) | one of its `paths` matches an affected file, or one of its `topics` matches a requested topic |
| `stage` | `--stage` names one of its `stages` — whatever domains are entered, with or without a task; its `paths`, `domains` and `topics` never select it |

A `matched` document whose *domain* matches but whose paths and topics do not is **not**
required: it appears in the catalog (`--catalog`), where an agent can see its id and
summary and pull it in explicitly with `--ids`. Domain membership is a discovery signal,
not proof that the body is relevant — loading every document of an entered domain would
defeat the purpose of resolving context at all.

The stateless `jig context` form is unchanged and still promotes a domain match to
`matched:`. That difference is deliberate and is the one seam between the two forms.

A `load: stage` document is the one-stage rule — "a public API change updates the published
docs" belongs to `consolidate` — without a domain it has no claim to and without the cost of
`load: always`. At any other stage, and with no `--stage`, it is neither required nor listed in
the catalog, and the stateless form, which has no stage, never lists it. Explicit selection still
reaches it: `--ids` at any stage, and the `requires` closure wherever a selected document requires
it — so a `matched` document that requires a stage-only one carries it along
(adr-20261113-a-document-can-be-required-at-named-stages).

## Domain packs

A domain may keep a pack under `.ai/knowledge/domains/<domain>/`:

| File | Type | Purpose |
|---|---|---|
| `OVERVIEW.md` | `domain` | orientation on entering the domain |
| `GLOSSARY.md` | `glossary` | terms specific to the domain |
| `RULES.md` | `rule` | constraints a change in the domain must not violate |

The directory is for human navigation and never implies applicability (ADR-0004): a
document filed under `domains/<d>/` must declare `<d>` in its own `domains`, and
`jig knowledge check` fails it when it does not. A document elsewhere may belong to the
domain just as well.

## Checks performed by `jig knowledge check`

| Finding | Severity |
|---|---|
| missing frontmatter on a non-global document | fail when `knowledge.require_frontmatter: true`, else warn |
| missing or invalid `id`, `type`, `status` | fail |
| invalid `load` value | fail |
| `load: stage` with no `stages`, or `stages: []` | fail |
| invalid `topics` item | fail |
| invalid `stages` item | fail |
| `stages` item no skill resolves (`specify`, `alternatives`, `design`, `plan`) | warn |
| document under `domains/<d>/` that does not declare domain `<d>` | fail |
| `requires` naming an unknown id | fail |
| `requires` naming a document that is not active | fail |
| a cycle in the `requires` graph | fail |
| duplicate `id` | fail |
| ADR file name not `YYYYMMDD-<slug>.md` (or a legacy `NNNN-<slug>.md`), an invalid date, a date other than `date:`, or a duplicate legacy number | fail |
| relative markdown link to a missing file | fail |
| `supersedes` pointing to an unknown id | fail |
| `status: superseded` that no document names in `supersedes` | warn |
| invalid `reviewed_at` (not `YYYY-MM-DD`) | fail |
| unquoted scalar containing `: `, which YAML reads as a nested mapping | fail |
| anything else YAML refuses in the frontmatter (a duplicate key, an unclosed list, a value that wants quotes), by line | fail |
| `exemplars` not a list, or a list the line reader does not read as YAML does | fail |
| an `exemplars` path that breaks the shape rules in "Exemplars" | fail |
| an `exemplars` file missing, a directory, a symlink, ignored by git, or in another case (`proposed`, `active` and `accepted` documents) | fail |
| `source` absent, a symlink, untracked, or tracked with different case | fail |
| `source` path breaks the rules in "Linked sources", or `type` is not `adr`/`convention`/`feature` | fail |
| two documents with the same `source` | fail |
| `paths` glob that matches no file in the repository | warn |
| resolvable document (`active`/`accepted`) with no `summary` | warn |
| document without `domains` and without `paths`, unless `load: stage` | warn |

## Maintenance

Frontmatter is written by scripts, not by hand — `paths` items are globs full of
characters that a careless `sed` would eat (ADR-0001, convention-shell):

| Command | Effect |
|---|---|
| `jig knowledge new <feature\|adr\|convention> <slug> [--proposed]` | instantiate `.ai/templates/knowledge/<type>.md`, allocating the next ADR number |
| `jig knowledge new <domain\|glossary\|rule> <domain> [--proposed]` | instantiate the pack file under `.ai/knowledge/domains/<domain>/` from `.ai/templates/knowledge/domain/` |
| `jig knowledge new <feature\|adr\|convention> <slug> --source <path> --proposed` | write a stub in `.ai/knowledge/sources/` from `.ai/templates/knowledge/source.md`; refuses the path before writing anything |
| `jig knowledge paths add\|remove <id> <glob>` | maintain one document's `paths` |
| `jig knowledge stages add\|remove <id> <stage>` | add/remove optional stage relevance idempotently |
| `jig knowledge exemplars add\|remove <id> <path>` | maintain one document's `exemplars` |
| `jig knowledge summary <id> <text>` | set the one-line `summary`; refuses `#`, which the reader would strip as a comment |
| `jig knowledge proposed` | list every document with `status: proposed` |
| `jig knowledge accept <id>...` | promote one or more `proposed` documents to `active` (adr: `accepted`) |
| `jig knowledge reject <id>...` | mark one or more `proposed` documents `rejected`; never deletes or moves the file |
| `jig knowledge inventory [--scope <dir>]` | deterministic facts about the repository's shape: tracked root files named individually (where manifests live), instruction files of every known tool (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md`, `.cursor/rules/*.mdc`) with their git state when untracked and the stub linking them, tracked file counts per directory, `doc:` candidates (Markdown-like files, tracked, untracked or ignored, with size and `linked by <id>`), and `skipped:` ignored directories it did not walk; `CLAUDE.local.md` never appears. It carries no knowledge of what a manifest *means* — that mapping is declared once in each profile's `detect` globs, and recognising it is the agent's judgement (ADR-0001). Prints neither the catalog nor the coverage gaps either — those are `jig context resolve --catalog` and `jig knowledge paths` |
| `jig knowledge supersede <old-id> --by <new-id>` | retire a document in favour of another of its own type: `status: superseded` on the old one, `supersedes: <old-id>` on the new one. Refuses an unknown id, the same id twice, documents of different types, an old document that is already superseded or not `active`/`accepted`, a new document that is not `active`/`accepted` or already supersedes another, and writes nothing when it refuses |
| `jig knowledge reviewed <id>` | stamp `reviewed_at` |
| `jig knowledge stale` | `stale` / `unreviewed` / `orphaned` (stamped, code gone) / `planned` (never stamped, code not written yet) |

`jig knowledge paths` with no subcommand reports the gap in both directions: files the
task touched that no document claims, and globs that claim nothing.

`jig knowledge new` takes its status from the template (`active`; `accepted` for an ADR).
`--proposed` creates the document as a proposal instead (ADR-0016), and a skill proposing
knowledge must use it rather than demote a document after writing it: the document
appears at its path only once, complete, so there is no moment when a proposal resolves.

## Stage relevance (ADR-0021)

Progressive resolve/pending/guard accept --stage: analyze, discover, specify, alternatives,
design, plan, implement, review, architecture-review, verify, consolidate. Human gates
use design context. `stages: [implement, review]` promotes a load: matched catalog document
only when one of its domains is entered and its stage matches. With `load: stage` the same
list is the whole selection: the document is required at those stages, domain or not, and
nowhere else (see Load policy). Existing path/topic/ID,
load: always/domain and requires selection is preserved. Stage is never an intersecting
filter. No stage/domain match leaves existing selection unchanged; metadata is optional.
New dependencies receive the same lifecycle filtering and hash-ledger checks as any other
required document. Missing mandatory globals, requested IDs or dependencies fail.

Write stages through `jig knowledge stages add|remove <id> <stage>`; unknown names fail.
Legacy stateless context rejects --stage with guidance to use resolve. Both context forms
support --no-task, conflicting with --task, for research without implicit workspace/domain
selection. Explicit file/domain/topic selectors remain available in their respective forms.
