# Tirion prompt 12d: fixes from the first real shift on p5

Read `src/converter/tirion.ts`, `src/converter/night-rules.ts`, `src/shift/file-step.ts`,
`src/shift/night-guard.ts`, `src/reporter/facts.ts`, `src/reporter/report.ts`, `src/paths.ts` and their
tests first. Do not commit. Do not run the real Tirion.

The operator ran `node src/cli.ts shift --night dev-2026-12-20-a --max-files 3` on p5 with the real
Tirion (20 Dec, 16:04-16:10 UTC): 2 of 3 files accepted, $0.23 plan-covered, `check-run` clean. Four
problems showed up.

## 1. One refused shell command cost a whole file

`client/browserHistory.js` was parked `tirion-failed` after one attempt. Tirion ran
`grep -m1 '"version"' node_modules/history/package.json; ls node_modules/@types | grep -i history`.
The worktree's `node_modules` is a symlink into the target checkout, so at run time this became a
permission request ("reads outside this workspace"), and under `fail-on-ask` the attempt ended with
`error: non-interactive prompt requested permission ...`. `tirion permissions check shell` says
`deny` (matched `Bash(grep *)`) for the same command, so the static check does not show the
run-time outcome; `head -5 node_modules/history/package.json` is an `ask` even statically. Chasing each
command is not robust for a 6-hour night, so:

- Recognize this failure (the `non-interactive prompt requested permission` text, and Tirion's
  `permission_fail` outcome if the result JSON carries one). Append a `permission_refused` event with
  the refused tool and target (the command text, cut to 300 characters; never anything from `.env`),
  and do not park: resume the same Tirion session as a normal retry (it counts toward `retryCap`)
  with a message that says the command was refused, that the night allows no shell reads or
  searches (inside the worktree or outside it), that files, including the target's `node_modules`
  (give its real path), are read with Tirion's own read tool, and that the only commands allowed are
  the check commands named in the task.
- When the retry cap is used up, park with a new reason `permission-refused`, not `tirion-failed`.
- The end-of-night retry should give `permission-refused` files one more fresh try.
- Put the same guidance in the first task text too (the Converter's prompt), so it is rarer.
- Tests with the fake Tirion: a refusal then success on the retry; refusals until the cap, parked
  `permission-refused`.

## 2. The report's "How to check it" paths are wrong for dev nights

It says `runs/dev-2026-12-20-a/ledger.jsonl`, but dev nights live under `test/.tmp/dev-runs/`. Build
every path in the report from the run's real paths (relative to the repo root).

## 3. "Needs a person" must say the reason in plain words

The last error was cut mid-sentence from a long Tirion message. Keep the one line that names the
problem (for example `permission: grep, ... reads outside this workspace`), and write the reason and
next step per park reason in plain words, for example for `permission-refused`: "Tirion kept trying
a shell command the night rules don't allow (`grep ... node_modules/...`). Rerun the night; if it
keeps happening, add a named deny for that command in the night rules."

## 4. Times for the person at dawn

The timeline shows UTC ISO times. Show local times with the offset (for example `17:04 WAT (16:04
UTC)`, using the machine's time zone), and keep the exact ISO times in `report.json`.

Finish with typecheck, `npm run check:identity`, `npm run demo:kill` and `npm test` passing (run the
full suite twice), and a short summary.
