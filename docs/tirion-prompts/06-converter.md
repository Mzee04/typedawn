# Tirion prompt 06: build step 5, the Converter (worktree, pure rename, Tirion as a subagent)

Read `docs/ARCHITECTURE.md` (sections 6, 8 and 10), recipe 52 and the how-to
`.reference/omega/how-to_multi-agent_supervise-cli-coding-agents.md`, and the code so far. Check
every Omega call against the `.d.ts` files. Run `tirion --help`, `tirion help headless`,
`tirion help permission-rules` and `tirion permissions tools` for Tirion's real flags and rule
grammar. Do not commit.

## 1. Worktree and the pure rename (`src/converter/worktree.ts`)

- `git worktree add` from the target's base checkout at the plan's `headSha`, on branch
  `typedawn/<night>/<slug>`, at `<workRoot>/<night>/<slug>`. If it already exists (a redo after a
  crash), `git reset --hard <headSha>` and `git clean -fdx -e node_modules` instead of failing.
- Symlink the base checkout's `node_modules` into the worktree (never committed).
- First commit: `git mv` of `.js` to `.ts` (`.jsx` to `.tsx`) and nothing else, with
  `-c user.name=TypeDawn -c user.email=typedawn@users.noreply.github.com`, message
  `TypeDawn: rename <path> to <new> (no content change)`. Verify with `git diff -M100% --name-status
  HEAD~1 HEAD` that it is a single `R100` line, and refuse otherwise.
- Never touch the base checkout's working tree.

## 2. The task text (`src/converter/prompt.ts`)

What Tirion gets on stdin: the file to type (new path), the rules (types only, no change to runtime
behaviour; no enums, namespaces, parameter properties, decorators or `import =`; no `any` unless
there is no honest type, and then a short comment why; no `@ts-nocheck` or `@ts-ignore`; edit only
this one file; check with `npm run typecheck`), and on a retry the exact rejection from the Verifier.
The `--prompt` text is one short fixed instruction ("Type the file described below...").

## 3. Tirion under Omega (`src/converter/tirion.ts`)

- Per attempt, a `createShellSubagentProfile` for the `tirionBin` with: `--prompt <instruction>`,
  `--access workspace`, `--prompt-permission-mode fail-on-ask`, `--timeout <secs>`,
  `--format result-json`, plus `--resume <sessionId>` on a retry or after a provider drop, plus the
  night access setup from part 4. Run it with a `SubagentSupervisor` (fixed `supervisorId` from the
  config, `FileSubagentSessionStore` at `runs/<night>/subagent-sessions.json`) in a `LocalSandbox`
  rooted at the worktree, `inheritEnv: false`, PATH with the target's Node 18 first. Try
  `confineShell: "auto"` with `~/.tirion` and `~/.claude` in `extraWritablePaths`; if Tirion cannot
  reach its provider that way, drop confinement and write down why.
- Parse Tirion's `result-json` from stdout: `session_id`, `outcome.status`, `final_text`, and cost and
  tokens from `usage`. Ledger: `tirion_session`, then `spend`.
- Outcomes: exit 0 and `completed` is done. A provider drop (exit 75, or stderr with
  `provider stream failed`) waits 30 s, 60 s, 120 s, ... and resumes the same session, at most 5 times,
  each logged as `provider_retry`; then park `provider-unavailable`. A quota stop (stderr
  `quota exhausted; resets in ...`, which names the reset time) logs a new `quota_wait` event
  (`until`, `waitMs`), waits until the reset plus 2 minutes (at most 5 hours in all per night), and
  resumes the same session. Exit 143 or a timeout parks `tirion-timeout`. Anything else parks
  `tirion-failed` with the last lines of stderr.

## 4. Night permissions (fail-on-ask with explicit rules)

Find Tirion's supported way to give one headless run a fixed rule set without changing the
operator's own settings (a named `access_profiles` entry selected with `--access-profile`, workspace
local settings, or another documented route) and use it. The rules: read anything in the worktree;
edit only the one file being typed; shell only `npm run typecheck`, `npx tsc ...` and `npx jest ...`;
no network. Check each rule with `tirion permissions check`, and keep the setup in a file TypeDawn
writes and owns (documented in the plan). A command outside the rules must fail the attempt, not be
allowed.

## Tests

A fake `tirion` script (a small Node file) that prints a `result-json` object and can act out:
success, a provider drop, a quota stop with a reset time, a timeout and a crash. Cover every outcome
path, the resume arguments, the ledger events, the worktree redo, and the `R100` check. Use a tiny git
repo built under `test/.tmp/`.

## Then one real file

Pick one small leaf `.js` file from the dry-run plan (`test/.tmp/dry-runs/2026-12-18/plan.json`, or run
the survey again) and run the real Converter on it once with the real Tirion, in a worktree under
`~/typedawn-work/`: the pure rename commit, then Tirion typing it under fail-on-ask with the night
rules. No Verifier yet. Report the file, the Tirion session id, the subagent session id, the outcome,
the cost, `git diff --stat` of the typing, and whether `npm run typecheck` passes in the worktree.
Leave the worktree in place for the operator to inspect.

Finish with typecheck, identity check and tests passing, and the usual short summary.
