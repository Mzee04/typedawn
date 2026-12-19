# Tirion prompt 09: build step 9, the nightly spend cap

Read `docs/ARCHITECTURE.md` (the spend parts of sections 3, 6 and 7), and the code so far, especially
the Converter's `spend` events (session 06b) and the file step (sessions 07 and 08). Check Omega calls
against the `.d.ts` files, and Tirion settings against `tirion config schema`. Do not commit.

The cap has two layers. TypeDawn keeps the night's total from the ledger and decides whether the next
file may start; Tirion enforces a hard cap inside each file's session, so one runaway file cannot spend
the whole night.

## 1. The night's total (`src/spend.ts`)

- `nightSpend(ledger)`: the sum of `spend` events, counted once per `(sessionId, attempt)` (a resumed
  shift may log the same attempt again), split into `estimatedUsd` and `coveredUsd` (what the Claude
  plan covered) and `paidUsd` (estimated minus covered).
- What counts against `nightlySpendCapUsd` is the estimated cost, whether or not a plan covers it, so
  the cap means the same thing on the Claude plan and on an API key. Write this down in the plan.
- Omega's own model calls: the shift uses only `echoModel()`, so there are none. Use Omega's
  `createSpendBudgetLedger` (check its 1.5.0 API) for them anyway, with the same cap, so a later model
  call cannot slip past the cap unseen; show in a test that it records zero for the echo model.

## 2. Before each file

In the file step, before the Converter starts a file: if `estimatedUsd` so far plus the expected cost
of one file (the mean of the night's accepted files so far, or `perFileCapUsd` before the first one)
would pass `nightlySpendCapUsd`, do not start it. Park it and every remaining file `spend-cap`, append
`shift_finished` with status `capped`, and let the report step run. A file already running is never
cut off by this check.

## 3. Inside each Tirion session

Add `shift.perFileCapUsd` (default 2.50) to the config. In the night settings file the Converter
writes into the worktree, set Tirion's `[limits]`: `session_cost_cap_usd` = the smaller of
`perFileCapUsd` and what is left of the nightly cap, plus `max_model_requests_per_turn` and
`max_tool_calls_per_turn` (pick sensible values from the session-06 run and say why). Find out with
the fake Tirion and Tirion's docs how Tirion ends a run that reaches its cap (exit code, `outcome`,
`stop_reason`), map that to a park with reason `spend-cap` for that file only, and keep the shift
going. A retry or a resume of the same session counts its earlier spend against the same per-file
cap.

Add `[limits]` cases to `scripts/check-night-rules.ts` if `tirion permissions check` or `tirion config`
can show the merged limits; otherwise check the written file in a test.

## 4. Riding out a provider outage

On 19 Dec 2026 between about 10:38 and 11:30 WAT, every long or resumed Tirion session failed with
`provider stream failed: Claude Code stopped before it answered` (cause `invalid_response`) while tiny
fresh sessions worked; an hour later the same sessions resumed fine. Today three
`provider-unavailable` parks in a row end the shift with `provider-down`, which would have thrown away
the rest of a night over a one-hour outage. Change that:

- After three `provider-unavailable` parks in a row, pause instead of finishing: append a new
  `provider_wait` ledger event, then every 10 minutes probe by resuming the last parked file's own Tirion
  session with "Reply OK, nothing else" (fail-on-ask, no tools). A fresh tiny session is not a good
  probe: those kept working during the outage. Log each probe's result and cost (`spend`). When a probe succeeds, carry on with the
  next file. Give up (`shift_finished provider-down`) only after 3 hours of failed probes in all for
  the night.
- At the end of the night, before the report, try each file parked `provider-unavailable` once more
  (resuming its Tirion session), if the spend cap allows.
- The time spent waiting is real time in the ledger; the report shows it as waiting, not work.

Tests: three drops then a successful probe carries on; 3 hours of failed probes ends `provider-down`;
end-of-night retry of parked files; a `SIGKILL` during a wait resumes into the wait, not a new one.

## Tests

- `nightSpend` with repeated `(sessionId, attempt)` events, plan-covered and paid events.
- The before-file check: under the cap starts; one file over parks it and all the rest `spend-cap`,
  then `shift_finished capped`, and the report still runs.
- The session cap written into the settings file shrinks as the night's spend grows.
- A Tirion run that stops at its own cap parks only that file.
- A resumed shift after `SIGKILL` does not count the same spend twice (extend the session 05 kill test,
  or add one beside it).

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and the
usual short summary.
