# Tirion prompt 01: project skeleton, identity strings and the CI identity check

You are building TypeDawn, an entry for the Night Shift hackathon (WeMakeDevs x Sonar x Future AGI).
TypeDawn is a nightly crew of Omega agents that turns JavaScript files into real TypeScript, one file
at a time, proves each file still behaves the same, and leaves small pull requests for review by
morning. You (Tirion) write all of TypeDawn's code. This session only lays the foundation; the agents
come in later sessions.

The folder is a fresh git repo with a `.gitignore` and a git-ignored `.env`. Never read, print, copy
or change `.env`. Do not commit, push, or create anything on GitHub: the operator reviews and commits.

## The identity strings (must be byte-for-byte identical everywhere)

- name: `TypeDawn`
- tagline: `Typed by Morning`
- track: `Night Shift`
- description: `TypeDawn: the nightly crew that turns JavaScript into real TypeScript, proves every file still behaves the same, and leaves small pull requests for review by morning.`

## What to create

1. `typedawn.config.json` with exactly the four keys `name`, `tagline`, `track`, `description`
   holding the strings above, plus `"identityFiles": ["README.md"]` (more files join later).
2. `README.md` with:
   - an identity block between `<!-- identity:start -->` and `<!-- identity:end -->`, one line per
     field, exactly in this form: `**Name:** TypeDawn` (same for Tagline, Track, Description);
   - "What TypeDawn does": a Surveyor picks files leaves-first and skips files touched by open pull
     requests; a Converter renames one `.js` file to `.ts` and has Tirion add the types in that file's
     own worktree and session; a Verifier proves the runtime code did not change (types stripped,
     compared with the original), then runs `tsc`, the tests and SonarQube; a Reporter writes the
     morning report and opens one small pull request per folder. Omega runs the nightly shift, saves a
     checkpoint after every step and resumes after a crash without redoing finished files;
   - "Status": say plainly that this is an early build and the agents do not run yet;
   - "Why not Vortex": `Vortex is paid-only on our plan, so TypeDawn runs the same guide, verify and fix loop through the SonarQube MCP server.`
   - "How it was built": Tirion (by Sonar) is the main tool and writes TypeDawn's code; Claude Code
     (by Anthropic) is used alongside it to write the prompts given to Tirion, review its changes and
     run commands. The prompts are kept in `docs/tirion-prompts/`;
   - "Setup" (Node.js 22.18 or later, `npm install`, `npm test`, `npm run check:identity`);
   - "License": MIT.
3. `LICENSE`: the MIT license, `Copyright (c) 2026 Mzee04`.
4. `package.json`: name `typedawn`, `"private": true`, `"type": "module"`, `engines.node`
   `>=22.18.0`, scripts `typecheck` (`tsc --noEmit`), `check:identity`
   (`node scripts/check-identity.ts`), `test` (`vitest run --coverage`). Dev dependencies:
   `typescript`, `vitest`, `@vitest/coverage-v8`, `@types/node`, at current versions.
5. `tsconfig.json`: strict, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `noEmit`,
   `module`/`moduleResolution` `nodenext`, `allowImportingTsExtensions`, `verbatimModuleSyntax`,
   target ES2023, including `src`, `scripts` and `test`. TypeDawn runs its `.ts` files directly with
   Node's built-in type stripping, so use only erasable syntax: no enums, no namespaces, no parameter
   properties. Import local files with their `.ts` extension.
6. `src/identity.ts`: small, pure, exported functions to read the config, extract the identity block
   from a Markdown file, and compare every field exactly (no trimming, so a stray space is a
   mismatch). Return a structured result listing each mismatch (file, field, expected, actual);
   do not throw for a mismatch. A missing block, a missing field or a duplicated field is a mismatch.
7. `scripts/check-identity.ts`: runs the comparison for every file in `identityFiles`, prints one
   clear line per mismatch, exits 1 on any mismatch and 0 when all match.
8. `test/identity.test.ts` (vitest): matching files; each field wrong; trailing space; missing
   block; missing field; duplicated field; a second identity file that differs. Aim for over 90%
   line coverage of `src/`. Configure vitest coverage to cover `src/**/*.ts` and to write `lcov`
   to `coverage/lcov.info` (SonarQube reads it later).
9. `.github/workflows/ci.yml`: on push to `main` and on pull requests: checkout, setup Node 24 with
   npm cache, `npm ci`, `npm run typecheck`, `npm run check:identity`, `npm test`.
10. `.env.example` with names only, no values: `SONARQUBE_TOKEN`, `SONAR_ORGANIZATION`,
    `SONAR_REGION`.
11. Add `coverage/` to `.gitignore`.

Keep the code small and clean enough that SonarQube finds nothing to flag: no unused code, no
`any`, no empty catch blocks, clear names.

## Finish

Run `npm install`, then `npm run typecheck`, `npm run check:identity` and `npm test`, and fix
anything that fails until all three pass. Then also prove the check fails: change one character of
the description in a temporary copy (not in the real files), show that the check exits 1, and leave
the real files untouched. End with a short summary: the files you created, the command results, and
the coverage figure.
