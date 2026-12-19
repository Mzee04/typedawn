# Tirion prompt 06c: finish the session-06b Converter fixes

Session 06b (`docs/tirion-prompts/06b-converter-fixes.md`) did most of its work and was then cut
off; its own session can no longer be resumed. Read that prompt, then the working tree
(`git status`, `git diff`, and the untracked `src/converter/`, `scripts/check-night-rules.ts`,
`scripts/convert-one.ts`, `test/converter.test.ts`, `test/fake-tirion.mjs`) to see what is done.
Do not redo finished work. Do not commit.

What the operator saw on disk: parts 1 (typecheck commands in the config), 3 (cost from
`usage.turn`, `coveredUsd`), 4 (subagent session id from `start()`), 5 (`incomplete` with a change is
handed on) and 6 (`dev-` night ids) look written; `scripts/check-night-rules.ts` exists. Check each
against the 06b prompt and finish what is missing, then:

1. Run `scripts/check-night-rules.ts` against the real Tirion; every case must match. Put its output
   in `docs/ARCHITECTURE.md` section 8 with the date, plus what a deny does to an attempt.
2. Typecheck, identity check and the full test suite must pass, with `src/` line coverage above 90%.
3. The real file again: `scripts/convert-one.ts` with night `dev-2026-12-19-c` on
   `client/browserHistory.js`, real Tirion, night rules. Report the outcome, both session ids, the
   turn's cost and covered cost, tokens, `git diff`, and whether both typecheck commands pass in the
   worktree. Leave the worktree.

Finish with the usual short summary, covering all six parts of the 06b prompt.
