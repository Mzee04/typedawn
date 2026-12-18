# Tirion prompt 02: plan the night shift (plan only, no code yet)

Plan first, then build: this session writes `docs/ARCHITECTURE.md` and nothing else. Read the
identity and README you wrote in session 01, then the Omega material in `.reference/omega/`
(recipes 39, 40, 41, 52 and 09, and the how-tos). In this repo the Omega packages are the published
`@future-agi/omega-core` (and `-sdk`, `-memory`) at 1.5.0; the recipes import the monorepo name
`@omega/core`. Never install anything from the `@omega` npm scope. Install `@future-agi/omega-core@1.5.0`
now (network is allowed) and check every Omega class, function and option you name in the plan
against its type definitions in `node_modules/@future-agi/omega-core/dist/*.d.ts`. If an API in
this brief does not exist or works differently, say so in the plan and design around what exists.

## What TypeDawn does each night

It converts one target repository's JavaScript to TypeScript, one file at a time, on a fork. The
first target is a fork of processing/p5.js-web-editor at `~/typedawn-targets/p5.js-web-editor`
(Node 18.20.8 at `~/.nvm/versions/node/v18.20.8/bin`, Jest, `npm run typecheck`, tsconfig already
`strict: true` with `allowJs`). TypeDawn itself runs on Node 24.

Agents and their roles (Omega agent ids in brackets):

1. Surveyor (`agent:surveyor`): lists the target's non-test `.js`/`.jsx` files, orders them leaves
   first by import graph, skips files touched by open pull requests on the fork or upstream (via
   `gh`), records baselines (file counts, `any` count, `@ts-expect-error`/`@ts-nocheck` count, type
   coverage, test and typecheck results, Sonar issues), and freezes tonight's plan in
   `runs/<night>/plan.json`.
2. Converter (`agent:converter`): for one file: a git worktree per file under
   `~/typedawn-work/<night>/<file-slug>` (never under /tmp or $TMPDIR: Tirion's fail-on-ask breaks
   there on macOS), a first commit that is a pure `git mv` from `.js` to `.ts` (or `.jsx` to `.tsx`),
   then Tirion adds the types, run as an Omega CLI subagent under `SubagentSupervisor` with a
   `FileSubagentSessionStore`, one Tirion session per file. The task reaches Tirion on stdin;
   Tirion's own flags: `--prompt`, `--format result-json`, `--prompt-permission-mode fail-on-ask`,
   `--timeout`. A retry resumes the same Tirion session with `--resume <session_id>`. Pass only the
   environment Tirion needs (`secretEnv` / `--pass-env`, `confineShell: "auto"`, Tirion's home
   `~/.tirion` in `extraWritablePaths`).
3. Verifier (`agent:verifier`), no model in the checks: (a) types-only proof: strip the types from
   the new file (TypeScript's `transpileModule` or ts-blank-space), format both sides with Prettier
   and compare with the original JavaScript, plus a type-stripped syntax-tree comparison; refuse
   anything that emits runtime code (enums, namespaces, parameter properties); a runtime change
   parks the file; (b) `tsc` (the target's `npm run typecheck`); (c) the target's tests for the
   affected area; (d) SonarQube issues on the changed lines, read through the SonarQube MCP server
   or Web API (the token comes later; design for it but let the check be skipped with a clear ledger
   note while no token exists). Verdict: accept, reject with the exact errors for a retry (cap 2), or
   park with a reason.
4. Reporter (`agent:reporter`): at the end of the shift writes `runs/<night>/morning-report.md` from
   the ledger only, so every number matches the log, and prepares one pull request per folder whose
   files were all accepted (opening PRs comes later and only on the fork).

## How Omega runs it (the design to check and detail)

- Schedule (recipe 41 / how-to "Schedule a nightly agent"): cron calls `typedawn tick` every 15
  minutes. The tick runs `runDueOmegaDurableTaskSchedules` with a `DurableRunDueTaskScheduler`, so
  each night's shift is queued once as a durable run in `runs/omega/runs.sqlite` even if cron fires
  twice. TypeDawn then claims that run itself with the `DurableRunController` (`claimNext`), runs the
  SHIFT workflow, and calls `complete` or `fail`. The controller's runtime only needs Omega's free
  `echoModel()`, since the shift never asks a model to decide anything.
- SHIFT workflow (recipe 39): built with `defineWorkflow` from the frozen `plan.json`: one tool step
  per file (`file:<slug>`), then `report`. A checkpoint saver writes every `workflow.checkpointed`
  event to disk (temp file plus rename) before the next step starts. On restart, rebuild the same
  workflow from the same `plan.json` and `resume` from the saved checkpoint: finished files are not
  redone, the file that was in flight runs again, so every per-file step must be idempotent.
- Handoffs (recipe 52): each file step delegates "type file X" from `agent:surveyor` to
  `agent:converter` through the Omega agent mailbox (`FileAgentMailboxStore` or the `omega
  agent-mailbox` CLI, thread id = file path), the converter claims it, reports status, hands the
  result to `agent:verifier`, and the verdict is acknowledged with evidence refs. Save the
  delegated-work session after every turn so `omega workers recovery-plan --sessions` has something
  to read. On restart: `sweepStaleSessions()` with a fixed `supervisorId`, then `omega workers
  recovery-plan` and `omega workers apply-recovery`; the restarted converter claims the re-delivered
  copy and closes the original as superseded. A per-file step that finds an open delegation for its
  file waits for that one instead of sending a new one.
- Spend cap (recipe 09 where it applies): Tirion runs on a Claude plan, so count Tirion's reported
  cost and tokens per file in the ledger and stop the shift cleanly at a nightly cap.
- Ledger: `runs/<night>/ledger.jsonl`, one JSON event per line with an ISO timestamp, written and
  flushed before the action it records continues: queued, started, renamed, tirion_session,
  sonar_finding, rejected, retry, proof, accepted, parked, killed, resumed, redelivered, pr_opened,
  spend. Per-file audit files in `runs/<night>/files/`.
- Everything a judge needs is committed under `runs/`: ledger, plan, checkpoints, the subagent
  session store, the mailbox store and its `.wal.jsonl`, recovery plans and outputs, reports.

## What the plan must contain

`docs/ARCHITECTURE.md` with: a module list with file paths and one-line purposes; the exact Omega
APIs used, each checked against the `.d.ts` (name the file you checked); data formats (plan.json,
ledger event types with fields, per-file audit, checkpoint file); the per-file state machine and its
idempotency rules; the crash and resume sequence step by step; the commands (`typedawn tick`,
`typedawn shift --night <id>`, `typedawn recover`, `typedawn report`, a demo command for the
judges' kill test on a tiny repo); how the target's Node 18 is used for its checks; what is
deliberately left out; and a build order of small sessions, each ending with tests passing. Keep it
under 400 lines. Do not write source code in this session.
