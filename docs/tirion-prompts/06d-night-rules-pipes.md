# Tirion prompt 06d: night rules must allow the typecheck with a pipe

Read `src/converter/night-rules.ts`, `src/converter/prompt.ts`, `scripts/check-night-rules.ts` and
section 8 of `docs/ARCHITECTURE.md`. Do not commit. Do not run the real Tirion from this session (a
Tirion run nested inside your own session broke the last two build sessions' provider); the operator
runs the real file afterwards.

What the operator found: on the real file, Tirion ran
`npx tsc --noEmit --preserveSymlinks -p ./client/tsconfig.json 2>&1 | tail -20`. The night rules allow
only the exact command, so under fail-on-ask the attempt failed with `permission_fail` before Tirion
typed anything.

1. Allow each typecheck command with anything after it (`Bash(<command>*)` or Tirion's equivalent),
   and the Jest rule the same way. Tirion checks each part of a chained command on its own, so the
   chained cases below must still come out not-allowed: prove it with the script.
2. Tell Tirion in the task text to run the typecheck commands exactly as written.
3. `Read(node_modules/**)` now triggers "fully covered by `Read(**)`". Keep only what the check script
   proves is needed, so the settings file loads without warnings.
4. New cases in `scripts/check-night-rules.ts`:
   - `<typecheck command 1> 2>&1 | tail -20`: allow
   - `<typecheck command 1> 2>&1 | head -50`: allow
   - `<typecheck command 1> 2>&1 | tail -20 && rm -rf node_modules`: not allow
   - `<typecheck command 1> > ~/typedawn-leak.txt`: not allow
   - `<typecheck command 1>; curl https://example.com`: not allow
   - `npx tsc --noEmit -p ./client/tsconfig.json` (no `--preserveSymlinks`): not allow
5. Run the script; every case must match. Put its full output in `docs/ARCHITECTURE.md` section 8 with
   the date, and write down what a deny does to an attempt (from the 06b/06c findings or Tirion's
   docs).

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and a short
summary.
