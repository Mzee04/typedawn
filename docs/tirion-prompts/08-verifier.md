# Tirion prompt 08: build step 8, the Verifier and the retry loop

Read `docs/ARCHITECTURE.md` (section 9), and the code so far, especially the Converter (session 06)
and the file step with its mailbox handoffs (session 07). Do not commit.

The Verifier (`agent:verifier`) uses no model. Each check returns `ok` or the exact messages a person
(and Tirion, on a retry) needs, and each writes a `proof` ledger event.

## Checks, in this order (stop at the first failure)

1. **Types-only proof** (`src/verifier/types-only.ts`), on the typed file against the original JS from
   the plan's `headSha` (`git show <headSha>:<old path>`):
   - Refuse first, without comparing, any construct that emits runtime code: `enum` (const or not),
     `namespace` / `module` blocks with values, parameter properties, decorators, `import x =` and
     `export =`. Park `runtime-change` naming the construct and line.
   - Strip the types with `ts-blank-space` (pin a version that supports TypeScript 6.0.3; fall back
     to `ts.transpileModule` only if it cannot handle a file, and record which was used). Format the
     stripped output and the original with Prettier (pinned, using the target's Prettier config when
     it has one) and compare. Equal is a pass; otherwise reject with the first differing hunk as a
     unified diff (a few lines of context).
   - Also compare syntax trees: parse both with the TypeScript API and compare the sequence of node
     kinds and identifier and literal texts, ignoring trivia. A difference is a reject with the first
     differing node and its line.
   - `detail` of the proof event: the stripper used, sha256 of both formatted sides, the AST digest.
2. **Typecheck** (`src/verifier/tsc.ts`): the config's `shift.typecheckCommands` (the target's own
   typecheck with `--preserveSymlinks`, added in session 06b; plain `npm run typecheck` gives false
   errors in a worktree because `node_modules` is a symlink) in the worktree with Node 18. Reject with the errors that are new compared with the plan's baseline (file, line, code,
   message), the changed file's own errors first.
3. **Lint** (`src/verifier/lint.ts`): the target's ESLint on the changed file only (`npx eslint
   <file>`), since the target's own CI runs `npm run lint`. Reject with the messages.
4. **Tests** (`src/verifier/tests.ts`): the Jest tests in the file's folder or importing it (the plan's
   import graph), run with `npx jest --selectProjects <client|server> --json <paths>` and Node 18. If
   none are found, run the folder's project tests and say so in the proof. Reject with the failing
   test names and the first lines of each failure. Use `CI=true`.
5. **SonarQube** (`src/verifier/sonar.ts`): while `SONARQUBE_TOKEN` is not set, write `check_skipped`
   with reason `no-sonar-token` and pass. Leave a clear interface for issues on changed lines (rule,
   line, severity, message) to be filled in when the token exists.

The worktree's `node_modules` is a symlink to the base checkout. Before trusting ESLint and Jest in a
worktree, run each on an unchanged file there and compare with the base checkout: same result, or find
the setting that makes it the same (as `--preserveSymlinks` did for tsc) and write it down.

Seen on a real file (19 Dec): Tirion imported the type `DecorationSet` in a value import
(`import { EditorView, Decoration, DecorationSet }`). Babel drops it, but a types-only proof that keeps
value imports (ts-blank-space does not elide imports) sees an extra name and rejects it. Keep that
reject (it is honest: the strip is the proof), make its message say "import types with `import
type`", and add that rule to the Converter's task text so most files pass on the first attempt. Use
this real file as a test fixture.

## Verdict and retry (`src/verifier/verdict.ts`, wired into the file step)

- All checks pass: commit the typed file on the file's branch (second commit, after the pure rename),
  message `TypeDawn: add types to <path>` plus the Tirion session id, then ledger `accepted` and the
  mailbox ack.
- A reject: ledger `rejected` (check and messages), then `retry`, and the Converter resumes the same
  Tirion session with the exact messages in the task text. At most 2 retries (`retryCap`); the third
  reject parks `retry-cap`.
- Park: ledger `parked` with the reason; the worktree stays for a person to look at.
- Update the per-file audit file at every step (attempts, checks, costs, verdict).

## Tests

Unit tests per check with small fixtures: a pure annotation (pass), `as`, `!`, `satisfies` and
`import type` (pass), a changed expression (reject with a diff), a removed `propTypes` assignment
(reject: runtime change), an enum and a parameter property (park), a typecheck error, a lint error,
a failing test, a missing Sonar token (skipped). A retry-loop test with a fake Converter that fixes the
problem on attempt 2, and one that never does (parked after 3 attempts).

## Then real files (the operator runs them)

Do not run the real Tirion from this session: a Tirion run nested inside your own session broke two
build sessions' provider. Instead, extend `scripts/convert-one.ts` (or add `scripts/type-one.ts`) so
one command runs the real Converter plus Verifier end to end on one file with a `dev-` night id and
prints, per file: attempts, which check rejected and why, the verdict, the Tirion session id, the cost,
and the time taken. Test it with the fake Tirion. The operator will run it on three small leaf files.

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and the
usual short summary.
