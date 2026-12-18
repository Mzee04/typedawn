# Tirion prompt 05: build step 4, the SHIFT workflow, checkpoints and resume

Read `docs/ARCHITECTURE.md` (sections 0, 3, 5 and 7), recipe 39 in
`.reference/omega/39-crash-safe-workflow/` (README and `index.mjs`), and the code so far. Check every
Omega call against `node_modules/@future-agi/omega-core/dist/*.d.ts` before you use it. Do not commit.

This step uses a fake per-file tool: the real Converter and Verifier come later. What must be real
here is Omega's workflow, the checkpoint saver and the resume.

## Build

1. `src/shift/workflow.ts`
   - `buildShiftWorkflow(plan)`: `defineWorkflow` with `inputStep()`, one
     `toolStep("file:<slug>", "typedawn_file", { arguments: { slug } })` per planned file in plan
     order, `toolStep("report", "typedawn_report", ...)`, and `outputStep(...)`; return `.workflow`.
     Same plan in, same graph out (the resume depends on it).
   - `createShiftRuntime(tools)`: an `OmegaRuntime` with a `ToolRegistry` holding the two tools and a
     `ProviderRegistry` holding only `echoModel()` (the shift never asks a model anything).
   - A checkpoint saver as in recipe 39: on every `workflow.checkpointed` event, write
     `runs/<night>/checkpoint.json` (`planHash`, `workflowRunId`, `savedAt`, the checkpoint verbatim)
     through a temp file plus rename, and append a summary line to `checkpoints.jsonl` (phase,
     superstep, completed and next node ids), before returning, so the checkpoint is on disk before
     the next file starts.
2. `src/shift/run-shift.ts`: `runShift({ plan, paths, ledger, fileTool, reportTool })`
   - With no `checkpoint.json`: `runner.run(workflow, { input: { night } })`.
   - With one, and no `shift_finished` in the ledger: check its `planHash` equals the plan's (refuse
     with a clear error if not), rebuild the workflow from the same plan, `runner.resume(workflow,
     { input: checkpoint.state.input }, { checkpoint })`, and append a `resumed` ledger event
     (`fromCheckpoint` superstep, `completed` file slugs, `redo` = the file that will run again).
   - At the end append `shift_finished` with the status the steps report.
   - Find out what Omega 1.5.0 does with a tool step that started and never finished when you resume
     (the tool journal question in section 0, including the `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`
     warning in recipe 39). Pick the setup that re-runs the in-flight file step on resume, and write
     what you found into section 0 of the plan.
3. A fake file tool for tests and the demo (`src/shift/fake-file-tool.ts`): appends one line per call
   to an effects file and can be told to hang on a given slug.

## The kill test (the most important test in the project)

Like recipe 39: a test starts a child process that runs a 4-file shift with the fake tool hanging on
file 3, waits until the effects file shows file 3 started, kills the child with `SIGKILL`, then
resumes in the test process. Assert:

- the child really died by `SIGKILL`;
- checkpoints on disk before the resume list files 1 and 2 as completed and file 3 as next;
- after the resume, file 1 and file 2 ran exactly once in total, file 3 ran twice (once before the
  kill, once after), file 4 once, `report` once;
- the ledger has `resumed` with `redo` = file 3, then `shift_finished`;
- a second resume attempt after `shift_finished` does nothing;
- a plan whose hash differs from the checkpoint is refused.

Also test: a saver that throws stops the shift there; a torn `checkpoint.json.tmp` left by a kill is
ignored (the last renamed checkpoint wins). Child processes and their files live under `test/.tmp/`.

Finish with typecheck, identity check and tests passing (keep `src/` line coverage above 90%), and the
usual short summary, including what you found about the tool journal.
