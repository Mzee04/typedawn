# Tirion prompt 04: build step 3, the Surveyor

Read `docs/ARCHITECTURE.md` and the code from session 03 first. Do not commit.

## First: TypeScript 6 for the compiler API

TypeScript 7 (installed now) is the native compiler and has no JavaScript API (`ts.createSourceFile`
and `ts.transpileModule` are undefined in 7.1.2). The Surveyor and the Verifier need that API. Replace
the `typescript` dev dependency with `typescript@6.0.3` as a regular dependency (pin it), so both
`tsc` for TypeDawn and the API come from 6.0.3. Confirm `npm run typecheck` still passes. Note this in
`docs/ARCHITECTURE.md` section 0. The target keeps its own TypeScript for its own typecheck.

## The Surveyor (`agent:surveyor`)

Add to the `shift` config: `include` globs (`client/**`, `server/**`), `exclude` globs (tests and
specs, `__tests__`, `__mocks__`, `*.stories.*`, `server/migrations/**`, `server/scripts/**`).

1. `src/exec.ts` (if session 03 did not create it): run a command with an explicit argument list, no
   shell, a timeout, a clean environment (PATH, HOME, plus named variables), and optionally the target's
   Node 18 bin first on PATH. Return exit code, stdout and stderr. Everything below calls commands
   through it, so tests can pass a stub.
2. `src/surveyor/files.ts`: list candidate files with `git ls-files` in the target checkout, keep
   `.js`/`.jsx` that match `include` and not `exclude`, and also list the `.ts`/`.tsx` source files
   for the baselines.
3. `src/surveyor/imports.ts`: parse each candidate with the TypeScript API (`createSourceFile`, JSX
   script kind for `.jsx`) and collect module specifiers from static imports, re-exports,
   `require("...")` with a string literal, and `import("...")` with a string literal. Resolve relative
   specifiers to repo files (exact, then `.js`, `.jsx`, `.ts`, `.tsx`, then `/index.*`). Keep only
   edges between candidate files for ordering; record unresolved relative specifiers as warnings.
4. `src/surveyor/open-prs.ts`: files touched by open pull requests on the fork and on upstream, through
   `gh pr list --repo <repo> --state open --limit 500 --json number,url,files`. Return a map from path
   to PR URL. If `gh` fails, the survey fails with a clear message (never silently skip the check).
5. `src/surveyor/baselines.ts`: counts of JS and TS source files; `typedFileShare` (TS files over all
   source files; call it that, not "type coverage"); `anyCount` (`any` keyword type nodes in TS source
   files, via the API); suppressions (`@ts-expect-error`, `@ts-ignore`, `@ts-nocheck` comments in TS
   source files); the target's typecheck (`npm run typecheck`, error count) and client tests
   (`npx jest --selectProjects client --json --outputFile <file under the work root>`, passed and failed
   counts), both with Node 18; `sonar: null` while there is no token.
6. `src/surveyor/survey.ts`: puts it together for a night: candidate files, the open-PR skip list
   (`skipped` with reason `open-pr` and the URL), leaves-first order from session 03's `order.ts`,
   baselines, target head sha, then freeze `runs/<night>/plan.json` through `plan.ts`. Log ledger events
   for the survey (add a `surveyed` type with counts: candidates, skipped, planned, cycles, warnings).
7. `src/cli.ts` with a first command, `survey --night <id> [--runs-dir <dir>] [--max-files n]`, run as
   `node src/cli.ts survey ...` and as `npm run survey -- ...`. Other commands come later.

## Tests

A fixture target under `test/fixtures/target-mini/` (a few `.js`/`.jsx` files with imports, a
`require`, an import cycle, a test file and a mock that must be excluded, one `.ts` file with an `any`
and a `@ts-expect-error`), built into a real git repo inside `test/.tmp/` by the test. Stub `gh` and
`npm` through the exec stub. Cover: filtering, every import form, resolution order, the cycle, the
open-PR skip, `gh` failure, baselines, and the frozen plan.

## Then a dry run on the real fork

Run `node src/cli.ts survey --night 2026-12-18 --runs-dir test/.tmp/dry-runs` against
`~/typedawn-targets/p5.js-web-editor` (network is allowed for `gh`). It must not write anything inside
the target checkout. Report: candidate files, files skipped for open PRs, planned files, cycles,
unresolved imports, the baselines, and how long it took.

Finish with typecheck, identity check and tests passing, and the usual short summary.
