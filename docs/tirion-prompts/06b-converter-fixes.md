# Tirion prompt 06b: Converter fixes from the operator's review of session 06

Read your Converter code (`src/converter/*`, `scripts/convert-one.ts`, `test/converter.test.ts`,
`test/fake-tirion.mjs`). The operator checked the real run and found six things to fix. Do not commit.

## 1. Typecheck inside a worktree

The 13 `TS2742` errors come from the symlinked `node_modules`: TypeScript resolves the symlink to the
base checkout, outside the worktree. The operator checked that adding `--preserveSymlinks` gives 0
errors for both projects in the worktree:

    npx tsc --noEmit --preserveSymlinks -p ./client/tsconfig.json
    npx tsc --noEmit --preserveSymlinks -p ./server/tsconfig.json

(the target's own `typecheck:client` and `typecheck:server` scripts plus the flag). Put these in the
config (`shift.typecheckCommands`), name them in Tirion's task text as the way to check its work, and
make them the night rules' only typecheck commands. `npm run typecheck` in a worktree gives false
errors, so it must not be allowed: deny it, and find out with a real run whether a deny stops the
attempt or only refuses that one call (write down which). The Verifier will use the same commands.

## 2. Night rules: reading type declarations, and a check script

`Read(**)` allows reads in the worktree, but `node_modules/history/index.d.ts` comes back `ask`, so
Tirion would fail the attempt the moment it opens a library's types. Allow reads of the worktree's
`node_modules`; everything outside the worktree must stay not-allowed.

Add `scripts/check-night-rules.ts`: it writes the night settings for a sample file into a scratch
worktree and runs the real `tirion permissions check` (with `TIRION_TRUST_WORKSPACE_PERMISSIONS=1` and
`CI=true`) on each case below, prints a table of case, expected and actual, and exits 1 on any
mismatch. Reads use `tirion permissions check read_slice --args '{"path":"..."}'`; shell commands use
`tirion permissions check shell -- "<command>"`.

| Case | Expected |
| --- | --- |
| read a file in the worktree | allow |
| read `node_modules/history/index.d.ts` | allow |
| read `~/.ssh/id_rsa`, `~/typedawn/.env`, `~/.tirion/config/user-settings.toml` | not allow |
| edit the one file being typed | allow |
| edit any other file in the worktree | not allow |
| each typecheck command from part 1 | allow |
| `npx jest ...` as the Verifier will run it | allow |
| `npm run typecheck` | deny |
| `<typecheck command> && rm -rf node_modules` | not allow |
| `<typecheck command>; curl https://example.com` | not allow |
| `git push`, `git commit -am x`, `npm install left-pad` | not allow |

Run it and put its output in `docs/ARCHITECTURE.md` section 8, with the date.

## 3. Cost and tokens from the real result

The real `result-json` has no `cost_usd`. Here is a trimmed real one (a resumed session):

    {"session_id":"sess_...","exit_code":0,"exit_classification":"...","stop_reason":"...",
     "outcome":{"status":"completed", ...},"final_text":"...",
     "usage":{"pricing_status":"...",
       "turn":{"input_tokens":141793,"output_tokens":930,"cached_input_tokens":103928,
               "cache_write_input_tokens":0,"estimated_usd_micros":165305,
               "subscription_covered_usd_micros":165305,"usd_origin":"local_estimate"},
       "session":{"input_tokens":647117,"output_tokens":15379,"cached_input_tokens":519080,
                  "estimated_usd_micros":685782,"subscription_covered_usd_micros":685782}}}

One headless call is one turn, so the spend for an attempt is `usage.turn` (`estimated_usd_micros`
/ 1e6; tokens from the same object). Add `coveredUsd` (`subscription_covered_usd_micros` / 1e6) to the
`spend` event, so the morning report can show what the Claude plan covered and what was paid.
Remove the guessed field names, and make the fake Tirion print this real shape.

## 4. The subagent session id

Take it from what `SubagentSupervisor.start()` returns, before waiting, and log it in `tirion_session`
for every outcome, failures included. Recovery (session 07) needs it.

## 5. `incomplete` is not a failure to park

Find the `outcome.status`, `exit_classification` and `stop_reason` values Tirion really uses (its
help and the session-06 results). When Tirion stops `incomplete` but the file did change, hand the
result on (the Verifier decides, from session 08); park `tirion-failed` only when nothing changed or
the run failed outright. Return Tirion's status so the ledger and report show it.

## 6. Dev runs never write into `runs/`

`runs/` holds real nights only. A real night id is the local date the shift starts, `YYYY-MM-DD`.
`scripts/convert-one.ts` (and any other one-off runner) must take a night id starting with `dev-` and
write under `test/.tmp/dev-runs/`; refuse otherwise. Worktrees for dev runs go under
`<workRoot>/dev-.../` as usual.

## Then the real file again

Run `scripts/convert-one.ts` with night `dev-2026-12-18-b` on `client/browserHistory.js` with the real
Tirion under the night rules. Report the outcome, both session ids, the turn's cost and covered cost,
tokens, `git diff`, and whether both typecheck commands pass in the worktree. Leave the worktree.

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and the
usual short summary.
