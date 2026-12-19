# Tirion prompt 09b: Tirion's cost cap is not enforced on a plan; TypeDawn enforces the per-file cap

Read `src/spend.ts`, `src/converter/tirion.ts`, `src/converter/night-rules.ts`, `src/shift/night-guard.ts`,
`src/verifier/verdict.ts` and the spend sections of `docs/ARCHITECTURE.md`. Do not commit. Do not run
the real Tirion from this session.

## What the operator found live (19 Dec, real Tirion 0.5.0.983, Claude plan provider)

In a real worktree, with the night settings file:

1. `[limits] session_cost_cap_usd = 0.01` in the settings file: the run spent $0.05 and ended
   `exit_classification: success`, `stop_reason: end_turn`, `outcome.status: completed`.
2. The same cap through `TIRION_SESSION_COST_CAP_USD=0.01`: `tirion doctor` showed "session cost cap
   $0.01, warns at 85%", but the run still spent $0.02 and ended `success`. Without it, `tirion
   doctor` says "no tirion session cost cap; subscription-backed provider". So on a subscription-backed
   provider the dollar cap is recognized but not enforced (the spend is covered).
3. `[limits] max_tool_calls_per_turn = 1` in the same settings file is enforced: extra calls were
   refused with "denied: per-turn tool-call budget exceeded: limit=1
   (limits.max_tool_calls_per_turn)", and the run went on and completed. So the settings file's
   `[limits]` is read, and the request and tool-call limits are real bounds on every provider.

## Do

- Keep writing `session_cost_cap_usd` (it should bind on an API-key provider), but do not rely on it:
  after every attempt, if the file's spend so far (all its attempts and resumes, from the ledger) has
  reached `perFileCapUsd`, park the file `spend-cap` and do not retry or resume it. Also check before
  a retry or resume, so a file at its cap never starts another attempt.
- Record in the plan (spend section and section 0) the three findings above, with the date, and that
  on the Claude plan a single file is bounded by the request and tool-call limits, the file timeout,
  and TypeDawn's own per-file check; the nightly cap is TypeDawn's.
- Close the test gap from session 09: extend the session-05 kill test (or add one beside it) so a
  real child is `SIGKILL`ed after a `spend` event is written, and the resumed shift's night total
  counts that spend once.
- Tests for the per-file check: over the cap after attempt 1 parks without a retry; a resume is not
  started for a file at its cap.

Finish with typecheck, identity check (`npm run check:identity`) and tests passing (`src/` line
coverage above 90%), and a short summary.
