# Tirion prompt 10: build step 10, the real commands (tick, shift, recover, report) and the schedule

Read `docs/ARCHITECTURE.md` (sections 4, 5, 7, 11 and 14), recipe 41 in
`.reference/omega/41-*` (README and `index.mjs`) and the how-to on scheduling a nightly agent, and the
code so far: `src/cli.ts`, `src/shift/*`, `src/handoff/*`, `src/recover.ts`, `src/spend.ts`,
`src/converter/*`, `src/verifier/*`. Check every Omega call against the `.d.ts` files. Do not commit.
Do not run the real Tirion from this session; the operator runs the first real shift afterwards.

Today the pieces work alone (`scripts/type-one.ts` runs Converter plus Verifier on one real file) but
nothing runs a whole night. Wire them.

## 1. `typedawn shift --night <id> [--max-files n] [--fake-converter]`

- Night ids: a real night is `YYYY-MM-DD` (the local date the shift starts) and writes under `runs/`;
  a `dev-` id writes under `test/.tmp/dev-runs/` as today.
- No `plan.json` yet: survey and freeze it (with `--max-files`). Then run the SHIFT workflow from
  session 05, or resume it from its checkpoint, with the real per-file step: the mailbox handoff
  (session 07) around Converter plus Verifier with retries (sessions 06 and 08, as `type-one` composes
  them), the night guard before each file and the per-file cap (session 09), the outage wait, and the
  end-of-night retry of `provider-unavailable` parks, then the report step.
- The report step calls `writeMorningReport(night)`; for now a minimal version that writes
  `morning-report.md` with the counts from the ledger. The real Reporter is the next session.
- `--fake-converter` swaps Tirion for a fake that types a file deterministically (for tests and the
  demo); everything else stays real.
- On macOS keep the machine awake for the whole shift: spawn `caffeinate -i -s -w <own pid>` and log
  that it is held (a ledger event or the shift's start event).
- `SIGINT` / `SIGTERM`: append `killed` (signal, phase, current file) and exit non-zero; a later
  `shift` resumes. (`SIGKILL` writes nothing; recovery handles it.)
- Before resuming after an unclean stop, run the recovery steps from session 07 (sweep, plan, apply)
  so a claimed delivery is re-delivered once, exactly as `recover` does.

## 2. `typedawn tick [--now iso]` and the schedule (recipe 41)

As section 4: a `SqliteDurableRunStore` under `runs/omega/`, a `DurableRunDueTaskScheduler` with a
daily schedule in `runs/schedule.json` (`lastRunAt`, a start time from the config, e.g. `shift.startAt:
"22:30"` local), `runDueOmegaDurableTaskSchedules` so a night queues once even when the tick fires
twice, then `claimNext` with `recoverStaleAfterMs` above the longest shift, run the shift, `complete`
or `fail`. `maxAttempts` 1. A lock so two ticks never run at once (macOS has no `flock`: a lock
directory with the holder's pid, taken over when that pid is dead). Log to `runs/tick.log`.

Also write `scripts/install-schedule.ts` that prints (does not install) a launchd plist for macOS
that runs `tick` every 15 minutes with the right `PATH`, working directory and log files, plus the
`launchctl` commands to load and unload it. The operator decides whether to install it.

## 3. `typedawn recover --night <id> [--run]` and `typedawn report --night <id>`

`recover` exists; add `--run` to continue the shift after recovery. `report` regenerates the morning
report from the ledger.

## Tests

- `shift --fake-converter` on the fixture repo end to end: plan frozen, every file through the mailbox,
  accepted commits on the file branches, `shift_finished`, a report written.
- The same, killed with `SIGKILL` mid-file in a child process, then `shift` again: recovery runs, the
  in-flight file is redone once, finished files are not.
- `SIGTERM` writes `killed` and a second `shift` resumes.
- `tick` twice for the same night queues one run; a second tick while the first holds the lock exits
  quietly; a stale lock (dead pid) is taken over; a failed shift is not requeued.
- `install-schedule` prints a plist that `plutil -lint` accepts (skip on non-macOS).

Finish with typecheck, identity check (`npm run check:identity`) and tests passing (`src/` line
coverage above 90%), and a short summary that lists the exact commands the operator should run for a
first short real shift.
