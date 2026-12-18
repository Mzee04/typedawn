# Tirion prompt 03: review fixes, then build steps 1 and 2 (config, paths, ledger, plan)

Read `docs/ARCHITECTURE.md` (your plan) first. This session has three parts. Do not commit; the
operator reviews and commits.

## Part A: apply the review of the plan to `docs/ARCHITECTURE.md`

Edit the plan so it says the following, and remove what contradicts it:

1. Tirion must get `--prompt "<short instruction>"`: without `--prompt` it opens an interactive
   session and the night run would hang. The task text still goes on stdin; Tirion appends piped text
   to the prompt (verified on 18 Dec: `omega subagent run --command tirion --arg --prompt --arg "..."`
   with `--task` on stdin returned the right answer). Also pass `--access workspace`.
2. The `omega` CLI exists: it is the published package `@future-agi/omega` (1.5.0), not omega-core.
   Keep the library calls in TypeDawn's code, and use the CLI where a recipe's command is the point:
   CI runs `omega subagent replay-compare --baseline <id> --candidate <id> --store <file>
   --max-duration-regression-ms 5000 --check` (recipe 52), which gates on `passed`.
3. Tirion runs on the operator's Claude plan through Claude Code's own sign-in, so no provider key is
   passed (`secretEnv` stays empty; a Sonar token is never passed to Tirion). If `confineShell` is used,
   `~/.claude` and `~/.tirion` must be writable; build step 5 tests this.
4. Provider drops: when Tirion exits 75, or its stderr says `provider stream failed`, it is not a
   rejection. Wait (30 s, then 60 s, then 120 s), then rerun with `--resume <same session id>`, at most
   5 times per attempt, logging a `provider_retry` ledger event each time. After that the file is parked
   with reason `provider-unavailable`, and if three files in a row park that way the shift stops cleanly
   with `shift_finished` status `provider-down`. Add `provider_retry` (fields `attempt`, `retry`,
   `exitCode`, `waitMs`) and `provider-unavailable` to the formats.
5. Night runs use `--prompt-permission-mode fail-on-ask`, so Tirion needs explicit allow rules for what
   it runs in a worktree (reading and editing the one file, `npm run typecheck`, `npx tsc`, `npx jest`).
   Build step 5 writes them, checks each with `tirion permissions check`, and records a run where a
   command outside the rules fails the attempt instead of being allowed.

## Part B: build step 1 (config, paths, atomic writes, ledger)

- `typedawn.config.json` gains a `shift` object (keep the identity keys and `identityFiles` exactly as
  they are; the identity check must still pass): `targetPath` `~/typedawn-targets/p5.js-web-editor`,
  `fork` `Mzee04/p5.js-web-editor`, `upstream` `processing/p5.js-web-editor`, `baseBranch` `develop`,
  `targetNodeBin` `~/.nvm/versions/node/v18.20.8/bin`, `tirionBin` `~/.local/bin/tirion`,
  `workRoot` `~/typedawn-work`, `runsDir` `runs`, `supervisorId` `typedawn-converter`, `retryCap` 2,
  `fileTimeoutMs` 900000, `nightlySpendCapUsd` 40, `maxFiles` null.
- `src/config.ts`: load and validate it (clear error per bad field), expand a leading `~`.
- `src/paths.ts`: night ids (`YYYY-MM-DD`), file slugs (as in the plan), and every path the plan uses
  under `runs/<night>/` and the work root. Refuse a work root under `/tmp`, `/private/tmp`,
  `/var/folders` or `$TMPDIR`.
- `src/atomic.ts`: write JSON or text via a temp file in the same folder plus rename (with fsync of the
  file); read JSON with a typed validator.
- `src/ledger.ts`: the typed event union for every ledger type in the plan (plus `provider_retry`), an
  appender that adds `ts`, `night` and a per-night `seq` (continuing from the existing file after a
  restart), writes one line and fsyncs before returning, and a reader that drops an unparseable final
  line (torn write) and reports that it did, but throws on a bad line in the middle.

## Part C: build step 2 (the frozen plan and leaves-first order)

- `src/plan.ts`: the `plan.json` types from the plan, validation, `planHash` (sha256 of the files
  array), and freezing: writing a plan when one already exists is allowed only if the hash is the same;
  otherwise refuse with a clear error. After writing, make the file read-only.
- `src/surveyor/order.ts`: leaves-first order from an import graph (a file comes after everything it
  imports). Cycles are allowed: group them (strongly connected components), order the group by path,
  and record the cycle in the result. The order must be deterministic: ties break by path.

## Rules for this and every later session

- TypeScript with erasable syntax only, imports with `.ts` extensions, strict, no `any`.
- Tests with vitest, one file per module, temp folders under `test/.tmp/` (add it to `.gitignore`),
  never under `/tmp`. Cover the error paths too. Keep `src/` line coverage above 90%.
- Keep functions small, names clear, and nothing SonarQube would flag (no unused code, no empty
  catch, no duplicated blocks, cognitive complexity under 15 per function).
- Finish with `npm run typecheck`, `npm run check:identity` and `npm test` all passing, and a short
  summary: files changed, test count, coverage of `src/`, anything you were unsure about.
