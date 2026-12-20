# Tirion prompt 12c: waits that survive a sleeping Mac

Read `src/converter/tirion.ts`, `src/shift/night-guard.ts`, `src/shift/shift-command.ts`, `src/ledger.ts`, `src/reporter/facts.ts`, `src/reporter/report.ts` and their tests first.

Do not commit; do not run the real Tirion.

A Mac that sleeps freezes timers: Node's setTimeout (and shell `sleep`) do not count time while the machine is asleep. On 20 Dec an operator wait set for 14:32 was still waiting at 16:37 because the Mac slept. `caffeinate -i -s` does not stop sleep on battery or with the lid closed. So:

1. Every wait in the night that targets a time (the Converter's quota wait in src/converter/tirion.ts, the provider retry backoff, the night guard's probe interval) must wait against the wall clock: sleep in short steps (say 15 s) until Date.now() passes the deadline, so a sleeping Mac resumes the wait at most one step late after it wakes.
2. The ledger must record the real elapsed time, not the planned one: add an end record for quota_wait (or a measured field) with the wall-clock wait, and the provider_wait probe's waitMs must be the measured time. When the wall-clock gap is much longer than the step (more than 2 minutes over), append a `host_slept` event with the from/to times, and show it in the morning report's overnight timeline. The Reporter's time-waiting numbers must come from the measured values.
3. Tests with a fake clock that jumps forward (simulated sleep).

Finish with typecheck, `npm run check:identity`, `npm run demo:kill` and `npm test` passing, and a short summary.
