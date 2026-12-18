# TypeDawn

<!-- identity:start -->
**Name:** TypeDawn
**Tagline:** Typed by Morning
**Track:** Night Shift
**Description:** TypeDawn: the nightly crew that turns JavaScript into real TypeScript, proves every file still behaves the same, and leaves small pull requests for review by morning.
<!-- identity:end -->

## What TypeDawn does

- **Surveyor:** picks files leaves-first and skips files touched by open pull requests.
- **Converter:** renames one `.js` file to `.ts` and has Tirion add the types in that file's own worktree and session.
- **Verifier:** proves the runtime code did not change (types stripped, compared with the original), then runs `tsc`, the tests and SonarQube.
- **Reporter:** writes the morning report and opens one small pull request per folder.

Omega runs the nightly shift, saves a checkpoint after every step and resumes after a crash without redoing finished files.

## Status

This is an early build. The agents do not run yet.

## Why not Vortex

Vortex is paid-only on our plan, so TypeDawn runs the same guide, verify and fix loop through the SonarQube MCP server.

## How it was built

Tirion (by Sonar) is the main tool and writes TypeDawn's code. Claude Code (by Anthropic) is used alongside it to write the prompts given to Tirion, review its changes and run commands. The prompts are kept in `docs/tirion-prompts/`.

## Setup

- Node.js 22.18 or later
- `npm install`
- `npm test`
- `npm run check:identity`

## License

MIT
