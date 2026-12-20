# Tirion prompt 11: build step 11, the Reporter, the morning report and folder PR branches

Read `docs/ARCHITECTURE.md` (sections 3 and 12), the plan's data formats, and the code so far,
especially the ledger types, the audit files, `src/spend.ts`, the shift command from session 10 and
its minimal `writeMorningReport`. Do not commit. Do not push or open anything on GitHub from this
session.

## 1. Numbers only from the record

`src/reporter/facts.ts`: one pure function that reads `ledger.jsonl`, the per-file audit files and
`plan.json`, and returns every number the report and the PR bodies use. Nothing else computes a number.

- Files: planned, accepted (typed / rename-only), parked by reason, not reached; attempts, rejects by
  check, retries.
- The Sonar loop: findings, rejects caused by Sonar, files Tirion then fixed, files parked after a Sonar
  reject. When the Sonar check was skipped, say why and how often; never show a loop that did not
  happen.
- Type facts: for each accepted file, `any` count and `@ts-ignore` / `@ts-expect-error` /
  `@ts-nocheck` count in the typed file (measured from the committed file; add a `measured` ledger
  event at the end of the shift so the numbers are in the record). Before/after for the repo:
  typed-file share, `any` count, suppressions (baseline from `plan.json` plus the accepted files).
- Time: first and last event, time spent working on files, time spent waiting (`quota_wait`,
  `provider_wait`), kills and resumes with what was redone.
- Spend: per file and total, estimated, plan-covered and paid, against the nightly cap.
- Each fact carries the ledger `seq` numbers it came from.

## 2. The morning report (`runs/<night>/morning-report.md`, plus `report.json` for the live page)

Written for the person who reads it at dawn, in plain words, most useful first:

1. Five-line summary: what was typed, what is ready to review, what needs a person, cost, whether the
   night ran clean (kills, waits).
2. Ready to review: each folder branch with its files and a one-line proof summary.
3. Needs a person: each parked file, the reason in plain words, the exact last error, and the next step
   (for example "this target's Babel cannot compile `declare` fields; enable `allowDeclareFields` or
   type this class by hand").
4. What happened overnight: a short timeline (start, kills and resumes, waits, finish).
5. Numbers: before/after table, spend, the Sonar loop counts (or why there were none).
6. How to check it: the commands to rerun one file's proof and to read the ledger.

Every number in the text comes from `facts`; a test rebuilds the facts from a fixture ledger and
checks each number in the text against them. Also test a night with a kill, a quota wait, a parked
file and a rename-only file.

## 3. Folder PR branches (prepared locally, not pushed)

`typedawn prs --night <id>`: in the target's base checkout, for each group whose planned files are all
accepted, create `typedawn/<night>/<group>` from the plan's `headSha` and cherry-pick each file's two
commits (pure rename, then types; one commit for a rename-only file) in plan order. Groups: by folder,
about 5 to 15 files each; merge tiny sibling folders under their parent, and split big ones. Write the
PR title and body to `runs/<night>/prs/<group>.md` from `facts`: files, before/after any count and
typed share, the proof per file (stripper, hashes, checks passed), tests run, the Sonar check result,
the Tirion session per file, and a link path to the audit files. Check after cherry-picking that the
group branch typechecks with the worktree-safe commands, and record it.

`typedawn prs --night <id> --open` pushes those branches to the fork's remote and opens PRs against the
fork's base branch with `gh`, only ever on the configured fork (refuse any other repo), and appends
`pr_opened`. Build and test it with a stubbed `gh`; never run it from this session.

Finish with typecheck, identity check (`npm run check:identity`) and tests passing (`src/` line
coverage above 90%), and a short summary.
