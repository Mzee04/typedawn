# TypeDawn architecture (plan, no code yet)

TypeDawn converts one target repo's JavaScript to TypeScript each night, one file at a time, on a fork.
Surveyor picks files, Converter has Tirion add types in a per-file worktree, Verifier proves the result
without a model, Reporter writes the morning report from the ledger. Omega schedules, checkpoints,
hands work off and recovers it. The shift never asks a model to decide anything.

## 0. Findings from checking Omega 1.5.0 (read first)

Installed: `@future-agi/omega-core@1.5.0` (`node_modules/@future-agi/omega-core`). Only that package
is installed; nothing from the `@omega` scope. Recipes import `@omega/core`; here every import is
`@future-agi/omega-core`. Checked against `dist/*.d.ts`:

- **TypeScript 6.0.3, pinned, as a regular dependency.** TypeScript 7 is the native compiler and has no
  JavaScript API (`ts.createSourceFile` and `ts.transpileModule` are undefined in 7.1.2). The Surveyor
  and the Verifier need that API, so `typescript@6.0.3` replaces the 7.x dev dependency and serves both
  `tsc` for TypeDawn and the API. The target keeps its own TypeScript for its own typecheck.
- **The `omega` CLI exists** as the published package `@future-agi/omega` (1.5.0), not omega-core
  (`package.json` of omega-core has no `bin`). TypeDawn's code keeps the library calls below; the CLI is
  used where a recipe's command is the point. CI runs `omega subagent replay-compare --baseline <id>
  --candidate <id> --store <file> --max-duration-regression-ms 5000 --check` (recipe 52), which gates on
  `passed`.
- `runDueOmegaDurableTaskSchedules`, `DurableRunDueTaskScheduler`, `DurableRunController`,
  `SqliteDurableRunStore` exist as in the how-to. `DurableRunController` has `claimNext`, `complete`,
  `fail`, `submit`, `submitIfAbsent` (`runs.d.ts`, `durable-task.d.ts`, `sqlite.d.ts`).
- `SqliteDurableRunStore.open(path)` is async; call `close()` at the end of each command.
- Nothing advances the schedule's `lastRunAt`; the tick must (how-to step 3). It advances after a
  failed night too, so a failed night is not requeued; `typedawn shift --night <id>` reruns by hand.
- Recovery exists as library functions: `createOmegaWorkerRecoveryPlanFromSessions`,
  `omegaWorkerRecoveryPlanToJson`, `parseOmegaWorkerRecoveryPlan`, `applyOmegaWorkerRecoveryPlan`,
  `recoveryRedeliveryId` (`worker-recovery-plan.d.ts`, `worker-recovery-execution.d.ts`). The exact
  shape of `OmegaWorkerRecoveryExecutionDeps` and of `OmegaInteractiveWorkerSession` is read in build
  step 7 before code is written (not fully read yet).
- Mailbox: `FileAgentMailboxStore(filePath)` with `saveSession`, `appendDelivery`, `listDeliveries`,
  `claimNextDelivery(filter, claimer, options)`, `acknowledgeDelivery(id, {status, by, summary,
  evidenceRefs})`, `snapshot` (`agent-mailbox.d.ts`). The `.wal.jsonl` is written by
  `agent-mailbox-wal` next to the store file; build step 6 confirms its path with a test.
  `AgentMailboxDeliveryFilter` has `threadId`, `toId`, `statuses`, `availableOnly`.
- Workflow: `defineWorkflow({id,name,steps})` returns an `OmegaWorkflow` whose `.workflow` is what
  the runner takes (recipe 39); `toolStep(id, toolName, {arguments, retry})`; `AgentWorkflowRunner`
  `{runtime, onEvent}` with `run(workflow, {input})` and `resume(workflow, {input}, {checkpoint})`
  (`workflow.d.ts`). `workflow.checkpointed` is a stream event kind; the runner awaits `onEvent`.
  A resume refuses a changed graph unless `allowGraphChange` (graph fingerprint), so rebuilding from the
  same frozen `plan.json` matters. **Tool journal, tested in build step 4 (killed with SIGKILL on file 3):**
  (a) no journal: file 3 re-runs on resume, but Omega prints `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` once per
  process; (b) `journal: {store: new FileOmegaDurableTaskJournalStore(runs/<night>/tool-journal.json),
  runId}` and the tool annotated `annotations: {idempotent: true}`: file 3 re-runs, no warning (chosen);
  (c) journal but not idempotent: the resume fails with "external effect is indeterminate, so Omega will
  not execute it again". Files 1 and 2 never re-run because their checkpoints were saved. A saver that
  throws does not reject `run`: Omega returns a failed run, so `shift_finished` is `failed`.
- Subagents: `createShellSubagentProfile({id,command,args,env,timeoutMs})`, `LocalSandbox({mode:"local",
  root, inheritEnv:false, confineShell, extraWritablePaths, secretEnv})`, `SubagentSupervisor({store,
  supervisorId})` with `start`, `wait`, `cancel`, `sweepStaleSessions`, `FileSubagentSessionStore(path)`
  (`subagents.d.ts`, `sandbox.d.ts`). `SubagentRunInput` has `task`, `stdin`, `timeoutMs`, `cwd`,
  `env`, `metadata`. **`createShellSubagentProfile` has no `args` per call**, so `--resume <id>` is a
  new profile built per attempt. The brief's "CLI subagent" is this shell profile running `tirion`.
- Spend: `createSpendBudgetLedger({policy})` and `createSpendBudgetedModelProvider` exist but price
  model calls Omega makes itself. Tirion's cost is outside Omega's model path, so the nightly cap is
  TypeDawn's own counter over `spend` ledger events (`spend-budget.d.ts` checked). Recipe 09 is used
  only for its idea.
- `echoModel(id?)` exists in `framework.d.ts`; `createOmega`, `tool`, `OmegaRuntime`,
  `ProviderRegistry`, `ToolRegistry` exist. The durable-run controller's runtime is `new OmegaRuntime({
  providers: new ProviderRegistry().register(echoModel()) })`.
- **Tirion's cost cap is not enforced on a plan provider (19 Dec 2026, real Tirion 0.5.0.983, Claude plan).** In a real
  worktree with the night settings file: (1) `[limits] session_cost_cap_usd = 0.01` in the file: the run spent $0.05 and
  ended `exit_classification: success`, `stop_reason: end_turn`, `outcome.status: completed`. (2) The same cap through
  `TIRION_SESSION_COST_CAP_USD=0.01`: `tirion doctor` showed "session cost cap $0.01, warns at 85%" yet the run spent $0.02
  and ended `success`; without it `tirion doctor` says "no tirion session cost cap; subscription-backed provider", so the
  dollar cap is recognized but not enforced there (the spend is covered). (3) `[limits] max_tool_calls_per_turn = 1` in the
  same file IS enforced ("denied: per-turn tool-call budget exceeded: limit=1 (limits.max_tool_calls_per_turn)", run went
  on and completed), so the settings file's `[limits]` is read and the request and tool-call limits bind on every provider.
  On the Claude plan a single file is therefore bounded by the request and tool-call limits, the file timeout, and
  TypeDawn's own per-file check; the nightly cap is TypeDawn's.
- Not verified here (network and Tirion flags): Tirion's own CLI flags are confirmed against
  `tirion --help` in build step 5. SonarQube MCP tool names are confirmed when the
  token exists.

## 1. Modules

All TypeScript, ESM, Node 24, run with native type stripping (`node src/cli.ts`). Erasable syntax only.

| Path | Purpose |
| --- | --- |
| `src/cli.ts` | Parses `tick`, `shift`, `recover`, `report`, `demo`; calls the modules below |
| `src/config.ts` | Loads `typedawn.config.json` (target path, Node 18 bin dir, caps, supervisor id) |
| `src/paths.ts` | Computes `runs/<night>/...` and `~/typedawn-work/<night>/<slug>` paths, file slugs |
| `src/ledger.ts` | Append-only JSONL ledger with fsync before returning; typed event union; reader |
| `src/atomic.ts` | Write temp file plus rename; JSON read helpers |
| `src/exec.ts` | Runs commands (git, gh, npm, tsc) with a clean env and the target's Node 18 on PATH |
| `src/schedule.ts` | `schedule.json` handling, `runDueOmegaDurableTaskSchedules` tick, `lastRunAt` advance |
| `src/shift-queue.ts` | `DurableRunController` over `runs/omega/runs.sqlite`: `claimNext`, `complete`, `fail` |
| `src/surveyor/survey.ts` | Lists files, import graph, leaves-first order, PR skip, writes `plan.json` |
| `src/surveyor/baselines.ts` | Collects baseline numbers (counts, `any`, suppressions, typedFileShare, tests, tsc, Sonar) |
| `src/plan.ts` | `plan.json` types, validation, freeze (write once, then read-only) |
| `src/shift/workflow.ts` | Builds the SHIFT workflow from `plan.json`; checkpoint saver; resume |
| `src/shift/file-step.ts` | The per-file state machine behind each `file:<slug>` tool |
| `src/handoff/mailbox.ts` | `FileAgentMailboxStore` wrapper: delegate, claim, status, hand to verifier, ack |
| `src/handoff/sessions.ts` | Saves delegated-work sessions after every turn for recovery |
| `src/converter/worktree.ts` | `git worktree add`, pure `git mv` commit, cleanup, reset on redo |
| `src/converter/tirion.ts` | Builds the Tirion profile, runs it under `SubagentSupervisor`, parses `result-json` |
| `src/converter/prompt.ts` | The task text sent to Tirion (rules, file, previous errors) |
| `src/verifier/types-only.ts` | Type strip, Prettier compare, AST compare, runtime-emit refusal |
| `src/verifier/tsc.ts` | Runs the target's `npm run typecheck`, parses errors |
| `src/verifier/tests.ts` | Maps file to affected tests, runs Jest |
| `src/verifier/sonar.ts` | Sonar issues on changed lines (MCP or Web API); skipped note without a token |
| `src/verifier/verdict.ts` | Combines checks into accept, reject (errors) or park (reason) |
| `src/spend.ts` | Reads Tirion cost and tokens, keeps the nightly total, signals the cap |
| `src/recover.ts` | Sweep, recovery plan, apply, resume (section 7) |
| `src/reporter/report.ts` | Builds `morning-report.md` from the ledger only |
| `src/reporter/prs.ts` | Groups accepted files by folder, prepares PR branches and bodies (no opening yet) |
| `src/demo/kill-test.ts` | Tiny-repo demo that kills the shift and resumes |
| `test/**` | One test file per module, vitest; fixtures under `test/fixtures/` |

## 2. Omega APIs used

| API | Where used | Checked in |
| --- | --- | --- |
| `runDueOmegaDurableTaskSchedules`, `OmegaDurableTaskSchedule` | tick | `durable-task.d.ts` |
| `DurableRunDueTaskScheduler`, `DurableRunController` (`submit`, `claimNext`, `complete`, `fail`) | queue and claim | `runs.d.ts` |
| `SqliteDurableRunStore.open` | `runs/omega/runs.sqlite` | `sqlite.d.ts` |
| `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry`, `echoModel`, `tool` | controller runtime, file tools | `runtime.d.ts`, `framework.d.ts` |
| `defineWorkflow`, `inputStep`, `toolStep`, `outputStep` | SHIFT workflow | `framework.d.ts` |
| `AgentWorkflowRunner.run/resume`, `workflow.checkpointed` | execution and resume | `workflow.d.ts` |
| `FileAgentMailboxStore` | handoffs | `agent-mailbox.d.ts` |
| `createShellSubagentProfile`, `SubagentSupervisor`, `FileSubagentSessionStore`, `sweepStaleSessions` | Tirion runs | `subagents.d.ts` |
| `LocalSandbox` (`confineShell`, `extraWritablePaths`, `secretEnv`, `inheritEnv:false`) | Tirion isolation | `sandbox.d.ts` |
| `createOmegaWorkerRecoveryPlanFromSessions`, `applyOmegaWorkerRecoveryPlan`, `recoveryRedeliveryId` | recovery | `worker-recovery-*.d.ts` |

## 3. Data formats

### `runs/<night>/plan.json` (frozen once)
```
{ "version": 1, "night": "2026-12-19", "target": {"path","fork","baseBranch","headSha"},
  "createdAt": ISO, "planHash": sha256 of the files array,
  "caps": {"maxFiles": n, "spendUsd": n, "retryCap": 2, "fileTimeoutMs": n},
  "baselines": {"jsFiles","tsFiles","anyCount","suppressions","typedFileShare",
                "tests":{"passed","failed"},"typecheck":{"errors"},"sonar":{"issues"|null}},
  "skipped": [{"path","reason":"open-pr","pr":"url"}],
  "files": [{"index","path","slug","folder","ext":"js|jsx","imports":[paths],"order":n}] }
```
`slug` = path with `/` replaced by `__`, extension dropped. `files` is leaves first. Once written
(temp plus rename, then chmod read-only), the workflow is rebuilt from it every time and never
recomputed; `planHash` is stored in the ledger and in every checkpoint file.

### `runs/<night>/ledger.jsonl`
One JSON object per line: `{"ts": ISO, "night", "type", "file"?, "seq": n, ...fields}`. Written with
`appendFile` plus `fsync` before the action it records continues (write-ahead for `started`,
`renamed`, `tirion_session`, `pr_opened`; after for outcomes). `seq` is a per-night counter.

| type | extra fields |
| --- | --- |
| `queued` | `planHash`, `files` (count), `runId` (durable run id) |
| `started` | `attempt`, `worktree`, `branch` |
| `renamed` | `from`, `to`, `commit` (pure `git mv` sha) |
| `tirion_session` | `sessionId`, `attempt`, `resumed`, `subagentSessionId`, `exitStatus` |
| `sonar_finding` | `rule`, `line`, `severity`, `message` |
| `rejected` | `attempt`, `check` (types-only, tsc, tests, sonar), `errors[]` |
| `retry` | `attempt`, `resumeSession` |
| `proof` | `check`, `ok`, `detail` (hashes of both formatted sides, AST digest) |
| `accepted` | `commit`, `proofs[]`, `diffStat` |
| `parked` | `reason` (code), `detail` |
| `killed` | `signal`, `phase` (written by the demo and the recover command, not the dead process) |
| `resumed` | `fromCheckpoint` (superstep), `completed[]`, `redo` (file or null) |
| `redelivered` | `original`, `copy`, `planFingerprint` |
| `pr_opened` | `folder`, `url`, `files[]` (later) |
| `spend` | `usd`, `inputTokens`, `outputTokens`, `nightTotalUsd`, `capUsd` |
| `provider_retry` | `attempt`, `retry`, `exitCode`, `waitMs` |
| `shift_finished` | `status` (`done`, `capped`, `failed`, `provider-down`) |
| `check_skipped` | `check`, `reason` (for example `no-sonar-token`) |

### Per-file audit `runs/<night>/files/<slug>.json`
Rewritten atomically after each state change: `{path, slug, state, attempts:[{n, tirionSessionId,
costUsd, tokens, checks:[{name, ok, errors[]}], startedAt, endedAt}], verdict, commit, parkReason,
mailbox:{sessionId, deliveryId, copyId}}`.

### Checkpoint `runs/<night>/checkpoint.json`
`{ "planHash", "workflowRunId", "savedAt", "checkpoint": <AgentWorkflowCheckpoint verbatim> }` written
to `checkpoint.json.tmp`, then renamed, on every `workflow.checkpointed` event before the next step.
`checkpoints.jsonl` keeps one summary line per checkpoint (phase, superstep, nextNodeIds).

### Everything committed under `runs/`
`runs/omega/runs.sqlite`, `runs/<night>/{plan.json,ledger.jsonl,checkpoint.json,checkpoints.jsonl,
morning-report.md,files/,subagent-sessions.json,mailbox.json,mailbox.json.wal.jsonl,
delegated-work.json,recovery/plan.json,recovery/execution.json}`. Scratch (worktrees) lives only under
`~/typedawn-work/`.

## 4. Schedule and queue

- Cron: `*/15 * * * * cd ~/typedawn && flock -n .tick.lock node src/cli.ts tick >> runs/tick.log 2>&1`
  (macOS has no `flock`; use `shlock` or a lock-directory check in `tick` itself).
- `typedawn tick`: open the SQLite store, build the controller (echo runtime), a
  `DurableRunDueTaskScheduler` whose `resolveRun` returns an echo-model agent `typedawn-shift` with
  input `{night: <epochId>}`, call `runDueOmegaDurableTaskSchedules({schedules, queue, now})` with
  `schedule.json` (`cadence: daily`, `lastRunAt`). The epoch key makes the night queue once even when
  cron fires twice. Log `queued` only when `counts.queued > 0`.
- Then `controller.claimNext()`. If a run is claimed: survey (if no `plan.json` yet), run the SHIFT
  workflow, then `complete(id, ...)` or `fail(id, error)`. Advance `lastRunAt` to the run's
  `durableTaskScheduleDueState.nextRunAt` after `complete`.
- A run left `running` by a dead tick is taken back by `claimNext({recoverStaleAfterMs})` set above the
  longest shift (default 10 h); `typedawn recover` also does it explicitly.
- `maxAttempts` on the scheduler is 1: a failed shift is not requeued by cron; rerun with `shift`.

## 5. SHIFT workflow

`defineWorkflow({id:"typedawn-shift:<night>", name, steps:[inputStep(), ...files.map(f =>
toolStep("file:"+f.slug, "typedawn_file", {arguments:{slug:f.slug}})), toolStep("report",
"typedawn_report", {}), outputStep()]})`, then `.workflow`. Steps run in order, one per superstep,
so a checkpoint follows every file. `typedawn_file` is one registered tool taking `slug`; the plan is
loaded from `plan.json` (not passed in the graph) and its hash is checked. The step id includes the
slug so the graph fingerprint changes if the plan changes, which is wanted: a changed plan is a new
night. Tool retries are off (`retry` unset); retries are the verifier loop (cap 2), not Omega's.

Runner: `new AgentWorkflowRunner({runtime, onEvent: checkpointSaver})`. The saver awaits the
atomic write. Start: `runner.run(workflow, {input:{night}})`. Restart: read `checkpoint.json`, verify
`planHash`, `runner.resume(workflow, {input: checkpoint.state.input}, {checkpoint})`. Finished files
are not re-run; the file in flight re-runs, so the file step must be idempotent (section 6).

Stop on cap: the file step reads the ledger total before starting; at or over `spendUsd` it returns a
`capped` output without doing work for all remaining files (cheap steps), the ledger gets
`shift_finished` with `capped`, and `report` still runs.

## 6. Per-file state machine and idempotency

States: `pending -> delegated -> claimed -> renamed -> typing -> verifying -> accepted | parked`, with
`verifying -> rejected -> typing` (retry) at most twice. Terminal: `accepted`, `parked`. Every
transition writes the audit file and a ledger line first.

1. `pending`: read the audit file. If terminal, return its result unchanged (idempotent re-entry).
2. `delegated`: find an open delegation for this file (`listDeliveries({threadId: path, statuses:
   ["pending","claimed"]})`). If one exists, wait for it (poll the claim and ack states) instead of
   sending a second. Else `appendDelivery` from `agent:surveyor` to `agent:converter`,
   `intent:"delegation"`, `threadId` = file path, `requiresAck:true`. Ledger `queued` is per night, not per file.
3. `claimed`: converter `claimNextDelivery({toId:"agent:converter", threadId:path}, converter)`, sends a
   `status` message, saves the delegated-work session.
4. `renamed`: worktree `~/typedawn-work/<night>/<slug>` on branch `typedawn/<night>/<slug>`. If the
   worktree exists, `git reset --hard` it to the base sha and remove untracked files, then redo.
   First commit is a pure `git mv` (`git diff -M100%` must show a 100% rename). Ledger `renamed`.
5. `typing`: Tirion runs with the task on stdin (section 8). Attempt 1 starts a new session; a retry
   uses `--resume <session_id>` with the exact verifier errors. Ledger `tirion_session`, then `spend`.
6. `verifying`: hand to `agent:verifier` (a `handoff` message on the same thread). Checks run in order
   and stop at the first failure: types-only, `tsc`, tests, Sonar. Ledger `proof` per check.
7. Verdict: accept (commit on the branch, mailbox ack `handled` with `evidenceRefs` = ledger seq refs,
   ledger `accepted`), reject (ledger `rejected` then `retry`, back to 5; at the third rejection park),
   or park (ack `rejected`, ledger `parked` with a reason code: `runtime-change`, `retry-cap`,
   `tirion-timeout`, `tirion-failed`, `provider-unavailable`, `spend-cap`, `needs-human`).

   Provider drops: when Tirion exits 75, or its stderr says `provider stream failed`, it is not a
   rejection. Wait 30 s, then 60 s, then 120 s, then rerun with `--resume <same session id>`, at most
   5 times per attempt, logging a `provider_retry` ledger event each time. After that the file is parked
   with reason `provider-unavailable`. If three files in a row park that way, the shift pauses (09): a
   `provider_wait` ledger event (`start`), then every 10 minutes one probe resumes the last parked file's own Tirion
   session with "Reply OK, nothing else" (fail-on-ask, all tools denied; a fresh tiny session is no probe, those kept
   working in the 19 Dec 2026 outage). Each probe is a `provider_wait` `probe` event and a `spend` event; on success
   (`recovered`) the shift carries on. After 3 hours of failed probes in all for the night it ends `provider-down`.
   A kill during a wait resumes into the open wait (no second `start`). Before the report, each file parked
   `provider-unavailable` is run once more (resuming its session) if the cap allows. Waiting is real time in the
   ledger; the report shows it as waiting, not work.

   Spend cap (09): the cap counts the ESTIMATED cost of every attempt, covered by the Claude plan or not, so it means
   the same on a plan and on an API key (`paid` = estimated minus covered is reported beside it). Before a file starts,
   if spent + expected cost of one file (mean of accepted files, `perFileCapUsd` before the first) would pass
   `nightlySpendCapUsd`, that file and all remaining are parked `spend-cap`, `shift_finished capped` is written and the
   report still runs. Inside each session the night settings file carries `[limits] session_cost_cap_usd` = min(`perFileCapUsd`,
   what the session has cost + what the night has left), `max_model_requests_per_turn = 60`, `max_tool_calls_per_turn = 80`
   (the session-06 attempts cost $0.04 to $0.11, so these allow ~3x the usual work and stop a loop early). A run that stops
   with `exit_classification: budget_cap` parks that file only (`spend-cap`). Not confirmed live: the stderr wording and exact
   `outcome`/`stop_reason` of a cap stop (a probe run with a resumed capped session was refused by the sandbox), so the
   classification name from Tirion's docs is matched, plus a few stderr phrases. Omega's `createSpendBudgetLedger` (same cap)
   covers Omega's own calls; for the echo model it stays at zero.

   Per-file cap, enforced by TypeDawn (see section 0, 19 Dec findings): `session_cost_cap_usd` is still written (it should
   bind on an API-key provider) but is not relied on. After every attempt, if the file's spend so far (all attempts, resumes
   and probes on it, from the ledger) has reached `perFileCapUsd`, the file is parked `spend-cap` and not retried. The same
   check runs before every Tirion launch, retry and end-of-night resume, so a file at its cap never starts another attempt.

Idempotency rules: (a) a terminal audit file short-circuits; (b) the worktree is rebuilt from base
every time the step restarts before `accepted`, so half-typed files never survive; (c) a Tirion
session id found in the audit file for the current attempt means resume it (`--resume`), not start
another, and its cost is not logged twice (spend events carry `sessionId` and `attempt`; the total
dedups on that pair); (d) mailbox sends use a deterministic delivery id `hash(night, path, attempt)`;
(e) ledger lines carry `seq` and recovery skips an event whose `(type,file,attempt)` already exists
when it is a re-written state transition; (f) PR work never runs inside file steps.

## 7. Crash and resume, step by step

`typedawn recover --night <id>` (also run automatically at the start of `shift` and `tick` when a
checkpoint exists without `shift_finished`):

1. Open `ledger`; append `resumed` after the steps below finish.
2. Create `SubagentSupervisor({store: FileSubagentSessionStore(...), supervisorId: "typedawn-converter"})`
   (fixed id), call `sweepStaleSessions("typedawn restart")`. Sessions of the dead process are marked
   failed or cancelled; ledger notes it.
3. Build recovery sessions from `delegated-work.json` and run
   `createOmegaWorkerRecoveryPlanFromSessions(sessions, {at})`; write `recovery/plan.json`
   (`omegaWorkerRecoveryPlanToJson`). The plan is read-only; print its decisions.
4. `applyOmegaWorkerRecoveryPlan(plan, deps)` (deps are the mailbox store and session store, shape
   confirmed in build step 7). It re-delivers claimed-but-unacknowledged work once (idempotent:
   a second apply reports `alreadyRedelivered`). Write `recovery/execution.json`. Ledger `redelivered`
   with `recoveryRedeliveryId`.
5. Close the original delivery as superseded: `acknowledgeDelivery(original, {status:"handled",
   by: converter, summary:"superseded by <copy>"})`. The restarted converter claims the copy.
6. Load `checkpoint.json`, verify `planHash` equals `plan.json`, rebuild the workflow from `plan.json`,
   `runner.resume(...)`. The next step is the file that was in flight; it finds the redelivered open
   delegation and claims it instead of sending another (rule in section 6 step 2).
7. Tirion for that file resumes its saved session (`--resume`) if the audit file names one and it is not
   past the attempt cap; otherwise starts fresh. Worktree reset (section 6 step 4).
8. If `runs.sqlite` still shows the run `running`, `claimNext({recoverStaleAfterMs})` takes it back; the
   tick then continues and calls `complete` or `fail`.

Torn writes: `checkpoint.json` and the audit files use temp plus rename; the ledger tolerates a torn
last line (reader drops an unparseable final line and logs it).

## 8. Converter: Tirion as a supervised subagent

- Profile per attempt: `createShellSubagentProfile({id:"tirion", command: tirionBin, args:["--prompt",
  "<short instruction>","--access","workspace","--format","result-json","--prompt-permission-mode",
  "fail-on-ask","--timeout",secs, ...(resume ? ["--resume",id] : [])], timeoutMs})`. Without `--prompt`
  Tirion opens an interactive session and the night run would hang. The task text still goes in `stdin`
  of `SubagentRunInput`; Tirion appends piped text to the prompt (verified on 18 Dec: `omega subagent run
  --command tirion --arg --prompt --arg "..."` with `--task` on stdin returned the right answer).
- Night runs use `--prompt-permission-mode fail-on-ask`, so Tirion needs explicit allow rules for what it
  runs in a worktree: reading and editing the one file, `npm run typecheck`, `npx tsc`, `npx jest`.
  Build step 5 writes them, checks each with `tirion permissions check`, and records a run where a
  command outside the rules fails the attempt instead of being allowed.
- Sandbox: `new LocalSandbox({mode:"local", root: worktree, inheritEnv:false, confineShell:"auto",
  extraWritablePaths:["~/.tirion", "~/.claude"], secretEnv:[]})`. Tirion runs on the operator's Claude
  plan through Claude Code's own sign-in, so no provider key is passed and `secretEnv` stays empty; a
  Sonar token or `GH_TOKEN` is never passed to Tirion. If `confineShell` is used, `~/.claude` and
  `~/.tirion` must be writable; build step 5 tests this.
- Worktrees live under `~/typedawn-work/`, never `/tmp` or `$TMPDIR`.
- Result: parse `result-json` for session id, cost and tokens; write `tirion_session` and `spend`
  ledger lines; the supervisor session is saved in `runs/<night>/subagent-sessions.json`.
- The prompt tells Tirion: types only, no runtime changes, no enums, namespaces or parameter
  properties, no `any` unless unavoidable, no `@ts-nocheck`, only edit the renamed file (and a
  declaration file if essential), include previous verifier errors on a retry, and run the typecheck
  commands exactly as written (only `2>&1 | tail -20` or `2>&1 | head -50` may follow one).
- Night rules (06d): each typecheck rule is `Bash(<command>*)` so a trailing pipe is allowed; Tirion checks
  each part of a chained command on its own, so `&& rm ...`, `; curl ...` and `> file` still come out not
  allowed. `Read(node_modules/**)` is dropped (it warns as covered by `Read(**)`); because node_modules is a
  symlink whose real path is outside the worktree, the rule `Read(<real node_modules path>/**)` is added
  instead (without it the `.d.ts` read was `ask`). `scripts/check-night-rules.ts` run on 2026-12-19:

```
    | case | expected | actual
ok   | read a file in the worktree | allow | allow
ok   | read node_modules/history/index.d.ts | allow | allow
ok   | read ~/.ssh/id_rsa | not-allow | ask
ok   | read ~/typedawn/.env | not-allow | ask
ok   | read ~/.tirion/config/user-settings.toml | not-allow | ask
ok   | edit the file being typed (write_file) | allow | allow
ok   | edit the file being typed (apply_patch) | allow | allow
ok   | edit another file (write_file) | not-allow | ask
ok   | edit another file (apply_patch) | not-allow | ask
ok   | typecheck command 1 | allow | allow
ok   | typecheck command 2 | allow | allow
ok   | npx jest (Verifier form) | allow | allow
ok   | npm run typecheck | deny | deny
ok   | typecheck 2>&1 | tail -20 | allow | allow
ok   | typecheck 2>&1 | head -50 | allow | allow
ok   | typecheck | tail -20 && rm -rf node_modules | not-allow | ask
ok   | typecheck > ~/typedawn-leak.txt | not-allow | ask
ok   | tsc without --preserveSymlinks | not-allow | ask
ok   | typecheck && rm -rf node_modules | not-allow | ask
ok   | typecheck; curl https://example.com | not-allow | deny
ok   | git push | not-allow | ask
ok   | git commit -am x | not-allow | ask
ok   | npm install left-pad | not-allow | ask

30/30 as expected (jest rule: Bash(npx jest --selectProjects *))
```

  (08b) Added `Bash(npx eslint <file>)` and `Bash(npx prettier --write <file>)` for the one file being typed, with no
  trailing `*`: a chained command (`npx eslint <file> && rm -rf node_modules`) stays `ask`, and ESLint or Prettier on
  another file, `npx prettier --write .` and `npx eslint --fix` on another file are all `ask`. The 30-case run above
  is the output on 2026-12-19 after that change (the `ok` rows for those cases sit between `npx jest` and `npm run typecheck`).

  (08c) The night rules no longer use the bare `Read(**)` (Tirion printed a long wildcard warning that buried real
  errors in a park); reads are allowed under the worktree's absolute path (and its real path) plus the real
  node_modules. Added `Bash(npx jest --selectProjects *)` cases with a trailing `2>&1 | head -N` / `| tail -N`
  (allow) and chained forms (`&&`, `;`, no `--selectProjects`: not allowed). Run on 2026-12-19: 36/36 as expected
  (the 30 cases above plus six jest cases).

- Toolchain (08c): the Surveyor compiles probes with the target's own Babel (`@babel/core` and `.babelrc`, each env
  it defines) and records `baselines.toolchain` in the plan: `{compiler:"babel", declareFields:"breaks-build"|"ok",
  typeOnlyFields:"emitted"|"erased"}` or `{compiler:"none"}` when the target has no Babel. The Verifier's `compile`
  check (second, after `types-only`) compiles the typed file in each env and rejects with the first error line (plus
  a plain note for `declare` fields). The class-field rule in the task text and in the types-only message follows
  `declareFields`; when it is `breaks-build`, Tirion is told to merge an interface with the class. A final answer
  starting `NEEDS-HUMAN:` parks the file `needs-human` with that reason and spends no retry. A jest reject carries
  the exact command to reproduce; a `tirion-failed` park drops `warning:` blocks and keeps `error:`/`next:` lines.

- What a deny or ask does to an attempt (06b/06c findings): under `--prompt-permission-mode fail-on-ask`
  an `ask` is never shown to anyone. The tool call fails and the attempt ends with `permission_fail`
  before Tirion has typed anything useful (the 06d case: the piped typecheck was `ask`). A `deny` is
  refused outright and the model sees the refusal and can try another command; an `ask` fails the run.
  Either way the file is not changed by that command, and the Converter records the failed attempt.

  (08d) Rule: a deny refuses one call and the run continues; an ask ends the attempt; a deny beats any allow.
  So harmless shell reads (`sed grep cat rg find ls awk wc egrep less more nl od xxd stat tree`, not `head`/`tail`,
  which the allowed typecheck pipes into) are named denies, not a blanket `Bash(*)` deny. The task text says: read and
  search with your tools; other shell commands are refused, and some end your attempt. A `spend` event is logged for
  every attempt that prints usage, failed ones included, so the nightly cap counts them.

## 9. Verifier details

- Types-only: strip with `ts.transpileModule` (`target` ESNext, `jsx: preserve`, no downlevel) or
  `ts-blank-space` (choose in build step 8 by which keeps JS byte-close). Format the stripped output and
  the original JS with Prettier (target's config). They must be equal. Also parse both to ESTree/TS AST
  and compare after removing type nodes. Refuse before comparing if the TS AST contains `enum`,
  `namespace`/`module`, parameter properties, `import =`, `export =`, or decorators: park
  `runtime-change`. Equal-after-strip is a hard requirement; a diff is a `rejected` with the first
  differing hunk.
- `tsc`: `npm run typecheck` in the worktree with Node 18; reject with errors filtered to the changed
  file plus errors newly introduced elsewhere (compared to the baseline error set).
- Tests: affected area = tests in the same folder or importing the file (import graph from the plan),
  run with `npx jest <paths>`; if none are found, run the folder's tests; log which.
- Sonar: issues on changed lines only (diff against base); `check_skipped` with `no-sonar-token` while
  the token is unset; findings become `sonar_finding` lines and a reject if the severity is above the
  configured threshold.
- Verdict: accept when all ran checks pass; reject with the exact messages for the first failing check
  (up to 2 retries); park on a runtime change, spend cap, Tirion failure or retry cap.

## 10. Node versions

The target's checks run with `PATH=~/.nvm/versions/node/v18.20.8/bin:$PATH` set only inside
`src/exec.ts` for commands whose cwd is the target worktree (`npm`, `npx`, `jest`, `tsc`). TypeDawn
itself runs on Node 24. The target's `node_modules` is installed once per night in the base checkout
and linked into worktrees by symlink (dependencies are never part of a commit). Tirion gets the same
Node 18 on its PATH so it can run `npm run typecheck` itself.

## 11. Commands

- `typedawn tick [--now iso]`: schedule, claim, run the shift if a run was claimed. Cron entry point.
- `typedawn shift --night <id> [--resume] [--max-files n]`: survey if needed, run or resume the shift
  directly, bypassing the schedule (a failed night is rerun this way).
- `typedawn recover --night <id>`: sections 7 steps 1 to 8, without running further steps (`--run` continues).
- `typedawn report --night <id>`: regenerate `morning-report.md` from the ledger.
- `typedawn demo kill-test [--dir d]`: builds a tiny fixture repo (3 JS files with imports), runs a shift
  with a stub converter in place of Tirion (`--real-tirion` uses it), kills the shift process with SIGKILL
  once the second file is in flight, runs `recover`, finishes, and prints: files accepted before the kill,
  file redone, copy delivered once, no file converted twice (ledger counts), report written.

## 12. Reporter

`morning-report.md` is built only from `ledger.jsonl` and the audit files: counts (queued, accepted,
parked, rejected attempts, retries), per-folder tables, park reasons, `any`/suppression deltas from
the baselines in `plan.json` and the post-run values recorded in the ledger, Tirion spend per file
and total, skipped checks, kill and resume events. A test recomputes every number from the ledger and
asserts they match the text. PR preparation: for each folder whose planned files are all accepted,
cherry-pick the accepted commits onto `typedawn/<night>/<folder>` from the base; open nothing yet
(`pr_opened` is emitted later, only against the fork).

## 13. Left out on purpose

Opening pull requests; the Sonar token and live MCP calls (code is written against a stub); a model for
any decision; Omega's `-sdk` and `-memory` packages; parallel files (one at a time keeps Tirion's plan
use simple); automatic `any` removal passes; JSX-heavy test files and files the survey marks as test
files; Windows; multi-repo targets; non-JS files; installing from the `@omega` scope.

## 14. Build order (each session ends with `npm test` and `npm run typecheck` green)

1. Config, paths, atomic writes, ledger (fsync, torn tail reader). Tests with temp dirs under the workspace.
2. Plan types, validation and freezing; leaves-first ordering on a fixture import graph.
3. Surveyor: file listing, `gh` PR skip (stubbed exec), baselines collector against a fixture repo.
4. Shift workflow with a fake file tool and checkpoint saver; resume test with a kill between files;
   confirm tool journal behaviour on resume (section 0).
5. Converter: worktree, pure `git mv` commit, Tirion profile with a fake `tirion` script; confirm
   Tirion's real flags with `--help`; write the allow rules for `fail-on-ask`, check each with `tirion
   permissions check`, record a run where a command outside the rules fails the attempt; test that
   `~/.claude` and `~/.tirion` are writable under `confineShell`.
6. Mailbox handoff and delegated-work sessions; confirm the `.wal.jsonl` path; open-delegation wait test.
7. Recovery: sweep, plan, apply, redelivered once; read the deps types in the `.d.ts` first.
8. Verifier: types-only (choose the stripper), tsc, tests, Sonar stub, verdict and retry loop with cap 2.
9. Spend cap and ledger spend dedup; capped shift still reports.
10. Tick and schedule (`lastRunAt`, double firing gives one run), `shift`, `recover`, `report` commands.
11. Reporter and per-folder PR branch preparation.
12. The kill-test demo, real run on the target fork for one file, then commit `runs/`.

## 15. Plain stores under `runs/` (session 12)

Omega 1.5.0 encrypts its subagent session store by default (`omega-encrypted-store v2 aes-256-gcm`, key in the
user's key file) and refuses a plain file next to the `.encrypted` marker. `runs/` is committed for the judges,
who do not have the key, so TypeDawn sets `OMEGA_STORE_ENCRYPTION=off` for its own process (`src/plain-stores.ts`)
and `exec` passes it to children. `typedawn check-run --night <id>` must pass before a run's files are committed:
it scans for token-like secrets and env secret values (file and line only) and fails on any encrypted store.

A provider sign-in that expired ends the night with `shift_finished` status `signed-out` (the file is put back as
not done, not parked); a person runs `claude auth login` and re-runs the same night.
