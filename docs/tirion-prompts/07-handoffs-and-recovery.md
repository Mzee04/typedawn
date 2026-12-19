# Tirion prompt 07: build steps 6 and 7, mailbox handoffs and crash recovery

Read `docs/ARCHITECTURE.md` (sections 6 and 7), recipe 52 (README and `index.mjs`, section 4
"Crash recovery through the mailbox"), `.reference/omega/orchestration_subagents.md`, and the code so
far, especially the SHIFT workflow and its kill test from session 05. Check every Omega call against the
`.d.ts` files. Do not commit.

## Steps 6: the agents hand work to each other through the Omega mailbox

- `src/handoff/mailbox.ts`: one mailbox session per night in `runs/<night>/mailbox.json`, objective
  "Type tonight's planned files", participants `agent:surveyor`, `agent:converter`, `agent:verifier`,
  `agent:reporter`, worker `agent:converter`. Per file, thread id = the file path:
  1. `agent:surveyor` sends a `delegation` ("type <path>") to `agent:converter`, unless an open
     delivery for that thread already exists (then it reuses that one: no duplicate delegations);
  2. `agent:converter` claims it with a lease and sends a `status` note when it starts;
  3. when the typing is done the converter hands the result to `agent:verifier` (a message on the
     same thread);
  4. the verdict is acknowledged with `evidenceRefs` pointing at ledger `seq` numbers, and a `status`
     note goes back to `agent:surveyor`.
- `src/handoff/sessions.ts`: after every turn above, snapshot the mailbox session as an interactive
  worker session in `runs/<night>/delegated-work.json` (what `omega delegated-work
  interactive-session-save` does), so recovery always has a saved session to read.
- Wire it into the per-file tool from session 05: the file step now runs delegate, claim, work,
  verify, ack, with the work and the verdict still injected (fakes in tests; the real Converter and
  Verifier plug in later).
- Confirm where 1.5.0 writes the write-ahead log (`<store>.wal.jsonl` after 32 deliveries) with a
  test, and make sure both files are under `runs/<night>/`.

## Step 7: recovery after a crash (`src/recover.ts`, command `recover --night <id>`)

Order, each step logged to the ledger:

1. `SubagentSupervisor` with the fixed `supervisorId` from the config: `sweepStaleSessions()`.
2. Recovery plan from the saved sessions, written to `runs/<night>/recovery/plan.json`. A converter
   quiet for longer than `staleAfterMs` (config, default 300000) is presumed dead: `restart`, and its
   unacknowledged deliveries go on the redeliver list. The plan changes nothing.
3. Apply it, written to `runs/<night>/recovery/execution.json`: each listed delivery is re-delivered
   once as a new copy (a second apply re-delivers nothing). Ledger `redelivered`.
4. The restarted converter claims the copy; once the copy is handled, acknowledge the original as
   superseded (recovery does not close it).
5. Then the SHIFT workflow resumes from its checkpoint (session 05), and the file step that runs again
   finds the open copy and claims it instead of sending a new delegation.

Prefer recipe 52's own commands for steps 2 and 3, `omega workers recovery-plan --sessions ...
--mailbox-store ... --session-store ... --out ... --check --json` and `omega workers apply-recovery
--plan ... --json`, from the `@future-agi/omega@1.5.0` CLI added as a dev dependency (call its bin
through `src/exec.ts`), so the run shows the documented commands and their JSON output. First prove
with a test that the CLI reads the stores TypeDawn's library code writes. If it cannot, use the library
functions (`createOmegaWorkerRecoveryPlanFromSessions`, `applyOmegaWorkerRecoveryPlan`) and write down
why.

## The crash test

Extend session 05's kill test: the child dies (`SIGKILL`) while file 3's delegation is claimed and
unacknowledged. Then, in the test process: `recover` at `now + 10 minutes` (pass the time in, do not
wait), resume the shift, finish. Assert: the recovery plan says `restart` and lists exactly file 3's
delivery; apply re-delivers it once, and a second apply re-delivers nothing; file 3's work ran twice,
files 1, 2 and 4 once each; the original delivery ends acknowledged as superseded and the copy as
handled; no thread has two open deliveries; the ledger shows `killed`-free (the dead process writes
nothing), then `redelivered`, `resumed` and `shift_finished`. Also test `recover` at `now + 1 minute`:
`resume`, nothing re-delivered.

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and the usual
short summary, including whether the CLI read the library's stores.
