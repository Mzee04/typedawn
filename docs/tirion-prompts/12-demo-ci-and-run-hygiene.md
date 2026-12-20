# Tirion prompt 12: build step 12, the judges' kill test, CI replay check, and run hygiene

Read `docs/ARCHITECTURE.md` (sections 7, 11 and 14), `.github/workflows/ci.yml`,
`.reference/omega/reference_cli_subagent.md` (replay and replay-compare), and the code so far,
especially `src/shift/shift-command.ts`, `src/cli.ts`, `src/paths.ts`, `test/night.test.ts` and the
fake converter. Do not commit. Do not run the real Tirion from this session.

## 0. Two fixes the operator found

- `node src/cli.ts shift --night dev-2026-12-20-a --max-files 3` failed with `Invalid night id
  "dev-2026-12-20-a": expected a real date as YYYY-MM-DD`. `shift` (and `recover`, `report`, `prs`)
  must accept `dev-` ids and write them under `test/.tmp/dev-runs/`, as the brief for session 10 said.
  Add a CLI-level test (run `src/cli.ts` as a child process) so this path is covered.
- Omega 1.5.0 encrypts the subagent session store by default (`omega-encrypted-store v2
  aes-256-gcm`, key in the user's key file; a `.encrypted` marker then refuses a plain file). The
  ledger, mailbox and delegated-work files are plain. `runs/` is committed for the judges, so every
  store there must be readable: set `OMEGA_STORE_ENCRYPTION=off` for TypeDawn's own process and its
  children whenever the store is under `runs/` or the dev runs folder (see
  `node_modules/@future-agi/omega-core/dist/store-encryption.js`), and write down why in the plan.
  Before a run's files may be committed, `typedawn check-run --night <id>` must pass: it scans the
  night's folder for secrets (token-like patterns such as `sk-ant-`, `ghp_`, `github_pat_`, `sqp_`,
  `squ_`, `AKIA`, private key blocks, and the values of `SONARQUBE_TOKEN`, `ANTHROPIC_API_KEY` and
  `OPENAI_API_KEY` from the environment when set, without ever printing a value), and checks that no
  store in it is encrypted. It prints file and line only.

- On 20 Dec the Claude CLI's sign-in expired ("OAuth session expired and could not be refreshed"),
  and Tirion then fails at once with `error: Claude Code isn't signed in · sign in with \`claude auth
  login\``. No wait fixes that; it needs a person. When a Tirion attempt fails with that text (or
  `tirion doctor`-style "isn't signed in"), do not park the file as `tirion-failed` and move on to burn
  the rest of the night: put the file back as not done, append `shift_finished` with a new status
  `signed-out`, make the morning report say plainly that the provider sign-in expired at <time> and how
  to fix it, and exit non-zero. Also check the sign-in before the first file (a cheap probe) and stop
  the same way. Tests with the fake Tirion.

## 1. The judges' kill test: `npm run demo:kill`

As section 11 of the plan: `typedawn demo kill-test [--dir d]` builds a tiny fixture repo (a few JS
files with imports and a test or two, its own typecheck command), runs `shift` with the fake converter
in a child process, kills the child with `SIGKILL` once the second file is in flight, appends a
`killed` event from the parent (the parent saw the signal; say so in the event), runs `recover`, runs
`shift` again to finish, and prints a short checklist read from the ledger: files accepted before the
kill, the file that was redone, the delivery copied once, no file converted twice, report written. It
exits non-zero if any item fails. It must need no network, no keys and no Tirion, and finish in a
couple of minutes. Document it in the README's "Try it" section.

## 2. CI: run the kill test, and Omega's replay check

- Add `npm run demo:kill` to `.github/workflows/ci.yml` (Linux: no `caffeinate`; that must be
  skipped cleanly).
- Replay check: `scripts/record-replay.ts` (the operator runs it, with the real Tirion) runs the
  Converter on one demo fixture file and saves that Tirion subagent session in a plain store at
  `ci/replay/subagent-sessions.json`, recording its id in `ci/replay/sessions.json` as `baseline` or
  `candidate` (a flag). CI then runs the `@future-agi/omega` CLI: `omega subagent replay <id> --store
  ... --check` for both, and `omega subagent replay-compare --baseline <id> --candidate <id> --store ...
  --check --json --out ci/replay/compare.json` with a `--max-duration-regression-ms` that tolerates a
  model's normal run-to-run variation (say why you chose the value). CI must skip the replay step
  with a clear message while `ci/replay/sessions.json` has no candidate yet, and fail when the
  comparison does not pass. Test the CI script logic with fixture stores.

Finish with typecheck, identity check (`npm run check:identity`), `npm run demo:kill` and tests passing
(`src/` line coverage above 90%), and a short summary that lists the exact commands the operator
should run to record the baseline and candidate sessions.
