# Related repositories — one piece of work across several Jig projects, seen and handled as one

Summary: Work that touches several related repositories is seen and handled as one: one card from
filing to production shows every touched project and the state of each part. Groups of projects
are found without paths in configuration, and Jig comes to know a project's neighbours by
repository address.

Depth: normal, with the independent failure hunt — the decisions bind a committed configuration
line and behaviour in two repositories (Jig and Jig UI); the hunt changed seven of them.

## Idea

The owner, 2026-12-18:

> у меня в шипрелее два проекта, в фапост может быть вообще неограниченное кол-во, но сейчас уже
> штук 5. Довольно часто бывает, что в трекере одна задача аффектит оба репозитория. было бы не
> плохо иметь возможность 1. видеть на юай все задачи по всем смежным проектам. 2. если задача
> аффектит несколько проектов, то карточка задачи одна, но в карточке видно какие проекты задеты.
> ну и может еще что, что я сейчас не вижу, но может быть полезным

(I have two projects in ShipRelay; fapost may have any number, five already. Quite often one
tracker issue affects both repositories. It would be good to 1. see in the UI all tasks of all
related projects; 2. if a task affects several projects, have one card, showing which projects
are touched — and perhaps more that I do not see yet.)

> когда я начинаю задачу по трекеру, я еще могу не знать, оба репозитория затронутся или нет.
> Сначала делается первичный анализ и предварительный план агентом, потом уже заводится задача в
> джиге и уже тогда понятно один репозиторий или оба, и один агент ведет разработку в обоих
> репозиториях.

(When I start a tracker issue I may not know yet whether both repositories are touched. First the
agent makes a preliminary analysis and plan, then the Jig task is filed, and only then is it clear
whether one repository or both; one agent drives the work in both.)

> я не знаю как работают другие разработчики и заставлять их делать как я не правильно ...
> Возможно в джиге нужна настройка типа связан с другим репо и путь.

(I do not know how other developers work, and making them work my way is wrong ... Perhaps Jig
needs a setting such as "related to another repository" and a path.)

> нам нужна спека, кстати сам джиг и джиг юай тоже связанные репозитории, которая будет иметь
> несколько фаз чтобы мы шли подряд и ничего не пропустили

(We need a spec — Jig and Jig UI are related repositories too — with several phases, so that we go
in order and miss nothing.)

## Goal and problem

- Who is worse off without this, and how: anyone whose product lives in several repositories. In
  the owner's two-repository product (ShipRelay: a client console and a warehouse console, tracker
  issues `SRD-<n>`), 8 of the 16 tracker issues with a task in the warehouse console also have one
  in the client console (2026-12-18). Jig UI shows them as unrelated cards on two boards; the link
  lives in someone's head and in one sentence of each task's goal. In `SRD-2743` both tasks carry
  the identical id `SRD-2743-activity-log-lot-expiry`, neither has a `Linked:` line, the shared
  decision ("no snapshot at ship time") is copied into both goals, and both parts wait for
  "prepare for prod" separately. Jig and Jig UI are the same case without a tracker: Jig UI's
  roadmap records what it needs from Jig as text — "(after: Jig — fapost-lab/jig#364)".
- What is true when the work is done: a piece of work that touches several repositories is one card
  from filing to production; the group of projects appears with no setup where a shared tracker or
  a `related` line says so; a part promoted alone is a choice, never an accident; a spec item done
  in a neighbour repository is reported where the spec lives.

## Stress test

- Hidden assumptions — "this holds only if …": Jig UI can read the `origin` of a connected project
  itself, without a change in Jig; the agents of one piece of work file each part under the same
  tracker issue (observed in `SRD-2743`, not enforced); the parts of one piece of work live in
  repositories connected to the same Jig UI.
- The main trade-off: groups that find themselves (shared tracker issues, `related` lines) against
  configuration that is exact; ambiguity is shown rather than guessed — a proposal the person
  accepts, a card that says how many parts it knows.
- The weakest point: a card knows only the parts filed so far, and parts are filed one repository
  at a time after the preliminary analysis. Until sister tasks (Phase 2) a card can look complete
  while a part is missing; it says "parts known: N" instead of "done".
- Failure modes — cause, what breaks, the signal that shows it (from the failure hunt; each is
  answered by a decision below or by an open question):
  - A part not filed yet makes the card "done" early; "prepare for prod" ships half the change —
    a bug report about the other repository; the card later moves back.
  - An identical id joins unrelated tasks (`release-notes-*`, `upgrade-jig`, an id reused after
    its task closed) — a card whose parts have different goals.
  - Promoting all parts stops halfway (CI, a conflict, the wrong account for one clone, an order
    the UI does not know) — production runs a mixed version; an error after part 1 of N.
  - One issue is several tasks in one repository (`-findings`, `-followup`, a reopened issue), or
    one repository has no `issue_pattern` — one project twice on a card, or a card with one part
    where the tracker shows two pull requests.
  - One repository under several addresses (`git@…:o/r.git`, `https://…/o/r`), forks, renames, two
    clones connected — a project shown twice, a neighbour read as not connected.
  - A stage comparison between parts of different classes is always "drifted" — people ignore the
    highlight, including where drift is real.
  - "Done" differs between repositories (merged, promoted, consolidated) — a column of stale cards.
  - A shared decision copied into two goals diverges while both parts are green — found only on
    staging or in production.
  - A project on an older Jig gives no `issue` — its parts stay separate cards with no error.
  - A tracker prefix shared by unrelated repositories proposes one huge group; a product with no
    tracker proposes none — people decline proposals and build groups by hand.
  - A committed `related` line is one-way and may name a private repository in a public one — a
    security comment on `.ai/config.yaml`.
  - A spec item in one repository closed by a task in another needs a write into the other
    repository — items never checked, spec progress stuck below 100%.
  - A group board reading every project on every refresh lags on about five repositories.
- Other shapes considered, and why this one: see Decisions.

## Scope and non-goals

- In scope: groups of projects in Jig UI and a board per group; one card per piece of work with its
  parts; promoting the parts of a card; Jig knowing its neighbours by repository address; sister
  tasks filed with the touched repositories named up front; a spec item done by a neighbour's task;
  a queue dependency on a neighbour's task; a tracker hook that waits for every part.
- Not doing: knowledge shared between repositories — that is the `shared-knowledge` spec; this one
  only names neighbours. One agent driving several repositories in one run (set aside). Groups on
  the team server (`team-board` in Jig UI); this spec keeps a group a set of repository addresses
  so that the team server can take it as it is.

## Decisions

- **The spec lives in Jig, with a companion in Jig UI.** The main spec is
  `.ai/specs/related-repos/` in Jig; Jig UI holds a companion spec of the same id with the Jig UI
  items, linked to this one by a `Linked:` line. The companion's roadmap is the source for Jig UI
  items; this roadmap lists them marked `(jig-ui)` so the whole plan is read in one place, and they
  are checked here by hand until `cross-repo-spec-items` reports them. Rejected: the whole spec in
  Jig UI — the decisions about Jig's model would live in another repository.
- **One epic in each repository, finished together.** Jig and Jig UI each build their part on
  `epic/related-repos`; the two final pull requests merge on the same day. Rejected: an epic in Jig
  only — Jig UI's items would reach users one by one; merging each phase as it lands — the owner
  chose one release.
- **A group is a set of repository addresses, never paths.** An address is normalised to
  `host/owner/repo` (SSH and HTTPS forms, a trailing `.git`). Two connected clones of one repository
  are shown with a warning, not merged silently; the forge id is the team server's concern later.
  Rejected: a group of paths — simpler first, rebuilt for the team server.
- **No workflow is imposed.** An umbrella folder with links to several repositories, a preliminary
  analysis before any task is filed, one agent driving both repositories — the owner's way, one of
  many. Every feature here works without them.
- **Groups find themselves, and the person accepts them.** Jig UI proposes a group when two
  connected projects share tracker issues — by the number of shared issue numbers (about three or
  more), not by a shared prefix; a folder of links to Jig projects is a group; a group can be
  assembled by hand. From Phase 2, `related` lines form groups too. A proposal is never applied by
  itself.
- **The join key is the tracker issue within a group.** Several tasks of one project with the same
  issue (`-findings`, `-followup`) are one part with sub-tasks. Joining by an identical task id is
  switched on per group and counts only tasks that are not closed. Rejected: an identical id as the
  default key — ids like `release-notes-<date>` recur in every repository. Projects without a
  tracker get a reliable key from sister tasks (Phase 2).
- **A card never claims to be complete.** It says how many parts it knows and stands in the column
  of its least advanced part; a part filed later moves it back, visibly. Rejected: "done when every
  part is done" — a part nobody filed yet is not counted.
- **Promoting the parts.** Each part has its own "prepare for prod"; "all parts" shows the order of
  the parts, which the person may change, promotes them in that order, stops at the first failure
  and reports each part — in production, not promoted, or failed with the reason. Jig UI rolls
  nothing back.
- **One highlight only:** one part is ready for production and another is not. Rejected: comparing
  stages — parts of different classes take different routes, so the highlight would always be on.
- **A project whose Jig gives no `issue` is named, with the reason** its tasks are not joined, never
  left as separate cards in silence.
- **The group board reads what Jig UI already reads** — each project's task list; no `task.md` is
  read for the board.
- **`related` names neighbours by address.** A line in `.ai/config.yaml`, or in the personal
  `.ai/config.local.yaml` for a neighbour whose name must not be public; written by a command, never
  filled by hand. A group is the union: one repository naming another is enough. Each machine finds
  the path by matching addresses with the `origin` of its connected projects. Rejected: a path in
  configuration — every developer's folders differ.
- **Sister tasks are filed by the agent, with the touched repositories named up front.** When the
  analysis shows that a piece of work touches neighbours, the agent records which, and files a task
  in each with the same id (and issue) and `Linked:` lines both ways; a card knows all its parts from
  the start. Rejected: a button in Jig UI to file a part in another project — parts are filed by the
  agent after the analysis.
- **Nothing is written across repositories.** A roadmap item names a neighbour's task as
  `<repo>#<task-id>`; `jig spec list` reads its state through `related` and reports "done in
  <repo>, check the item"; the next pull request of the spec checks it. Rejected: consolidation in
  one repository writing into another's spec — it needs the other repository's branch and pull
  request, and such checks get lost.
- **Knowledge of a neighbour is not here.** It is the `shared-knowledge` spec, which already names
  its source by address in `.ai/config.yaml`.

## Open questions

- The threshold of shared issue numbers that proposes a group — what depends on it: how often a
  proposal is wrong.
- How the two epics are finished on one day — what depends on it: the last item of each roadmap.
- Where Jig UI keeps the groups assembled by hand — what depends on it: whether the team server can
  take them as they are.

## Set aside

- One agent driving several repositories in one run (a cross-repository autopilot) — set aside
  because it would grow this spec into another; nothing here may break it.
- The cost and time of a whole tracker issue across its parts — set aside because spend moved to a
  separate product (the owner, 2026-12-18); Jig's `jig metrics --json` stays its source.
- unexplored: groups on the team server — who in a team sees a group, and in what form.

## Assumptions left untested

- The reason for an epic: without Phases 2–3, groups for a product without a tracker, and for Jig
  and Jig UI themselves, do not find themselves, so Phase 1 alone would look unfinished — taken at
  normal (the owner chose the epic without naming the reason); the owner's own reason replaces it.
- Jig UI can read the `origin` of a connected project itself, without a change in Jig — taken at
  normal; the first item of Phase 1 tests it.
