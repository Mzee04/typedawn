# TypeDawn morning report 2027-01-02

Shift status: unfinished

## Summary

1. Typed 20 of 56 planned files; 1 accepted as a rename only.
2. Ready to review: 21 accepted files.
3. Needs a person: 24 parked, 11 not reached.
4. Cost: $0.0000 estimated, $0.0000 covered by the plan, $0.0000 paid, cap $40.0000.
5. The night ran clean (0 kills, 0 resumes, 0s waiting); shift status: unfinished.

## Ready to review

### typedawn/2027-01-02/dir-client__modules__IDE (not every file accepted: no PR branch)

- `client/modules/IDE/actions/console.ts` (rename only): types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/hooks/useHandleMessageEvent.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/hooks/useIsMobile.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/reducers/collectionsListProjects.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/reducers/editorAccessibility.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/actions/editorAccessibility.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/reducers/loading.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/selectors/files.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/selectors/project.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/utils/loopProtection.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)

### typedawn/2027-01-02/dir-client__modules__IDE__components-1 (not every file accepted: no PR branch)

- `client/modules/IDE/components/ConsoleInput.tsx`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/components/Stars.tsx`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/components/TextArea.tsx`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/components/UnsavedChangesIndicator.tsx`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/modules/IDE/components/FloatingActionButton.tsx`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)

### typedawn/2027-01-02/dir-client__modules__IDE__components-2 (not every file accepted: no PR branch)

- `client/modules/IDE/components/QuickAddList/index.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)

### typedawn/2027-01-02/dir-client__utils (not every file accepted: no PR branch)

- `client/utils/ScreenReaderHelper.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/utils/jump-to-def-helper.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/utils/contextAwareHinter.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)
- `client/utils/jump-to-definition.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)

### typedawn/2027-01-02/dir-server__utils (not every file accepted: no PR branch)

- `server/utils/createApplicationErrorClass.ts`: types-only, compile, tsc, lint, tests passed on every file; sonar skipped (no-sonar-token)

## Needs a person

### `client/modules/IDE/components/Editor/utils/fileState.js`

- Why: Tirion kept trying a shell command the night rules don't allow (`unknown, ; this permission needs an explicit non-interactive choice; --prompt-permission-mode allow-and-record allows this request once and records it, --prompt-permission-mode auto-approve-ask allows each request once without saving rules, and a matching PermissionRequest hook can...`) (`permission-refused`).
- Attempts: 3, rejects: 0.
- Last error: `permission: unknown, ; this permission needs an explicit non-interactive choice; --prompt-permission-mode allow-and-record allows this request once and records it, --prompt-permission-mode auto-approve-ask allows each request once without saving rules, and a matching PermissionRequest hook can...`
- Next step: rerun the night; if it keeps happening, add a named deny for that command in the night rules (`READ_SHELL_DENIES` in `src/converter/night-rules.ts`).

### `client/modules/IDE/components/ErrorModal.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/components/PreviewFrame.jsx`

- Why: Tirion kept trying a shell command the night rules don't allow (`unknown, ; this permission needs an explicit non-interactive choice; --prompt-permission-mode allow-and-record allows this request once and records it, --prompt-permission-mode auto-approve-ask allows each request once without saving rules, and a matching PermissionRequest hook can...`) (`permission-refused`).
- Attempts: 3, rejects: 0.
- Last error: `permission: unknown, ; this permission needs an explicit non-interactive choice; --prompt-permission-mode allow-and-record allows this request once and records it, --prompt-permission-mode auto-approve-ask allows each request once without saving rules, and a matching PermissionRequest hook can...`
- Next step: rerun the night; if it keeps happening, add a named deny for that command in the night rules (`READ_SHELL_DENIES` in `src/converter/night-rules.ts`).

### `client/modules/IDE/components/QuickAddList/QuickAddList.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/components/Searchbar/Collection.jsx`

- Why: Tirion kept trying a shell command the night rules don't allow (`edit, ; rerun with --prompt-permission-mode auto-approve-ask to answer every Ask in this run with Allow/Once, or settle this call durably by adding its rule to your User or Local settings: `[permissions]` `allow = ["Edit(client/modules/IDE/components/Searchbar/**)"]``) (`permission-refused`).
- Attempts: 3, rejects: 2.
- Last error: `permission: edit, ; rerun with --prompt-permission-mode auto-approve-ask to answer every Ask in this run with Allow/Once, or settle this call durably by adding its rule to your User or Local settings: `[permissions]` `allow = ["Edit(client/modules/IDE/components/Searchbar/**)"]``
- Next step: rerun the night; if it keeps happening, add a named deny for that command in the night rules (`READ_SHELL_DENIES` in `src/converter/night-rules.ts`).

### `client/modules/IDE/components/Searchbar/Sketch.jsx`

- Why: Tirion kept trying a shell command the night rules don't allow (`shell, ; rerun with --prompt-permission-mode auto-approve-ask to answer every Ask in this run with Allow/Once, or settle this call durably by adding its rule to your User or Local settings: `[permissions]` `allow = ["Bash(mv *)"]``) (`permission-refused`).
- Attempts: 3, rejects: 2.
- Last error: `permission: shell, ; rerun with --prompt-permission-mode auto-approve-ask to answer every Ask in this run with Allow/Once, or settle this call durably by adding its rule to your User or Local settings: `[permissions]` `allow = ["Bash(mv *)"]``
- Next step: rerun the night; if it keeps happening, add a named deny for that command in the night rules (`READ_SHELL_DENIES` in `src/converter/night-rules.ts`).

### `client/modules/IDE/hooks/useInterval.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/utils/consoleStyles.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/utils/localBackup.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 1.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/protected-route.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/testData/testServerResponses.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/theme.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/components/VersionIndicator.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/modules/IDE/components/VersionPicker.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/test-utils.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/getContext.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/p5-hinter-v1.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/p5CodeAstAnalyzer.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/renameVariableHelper.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 1.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/rename-variable.js`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 2.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `client/utils/showRenameDialog.jsx`

- Why: still failing the checks after the retries (`retry-cap`).
- Attempts: 3, rejects: 3.
- Last error: `rejected 3 times; last rejection by types-only`
- Next step: Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.

### `server/jest.setup.js`

- Why: needs a person (`needs-human`).
- Attempts: 1, rejects: 0.
- Last error: `jest produced no JSON report (exit 1): ● Validation Error:`
- Next step: the checks cannot decide this one; a person has to review it.

### `server/controllers/project.controller/deleteProject.js`

- Why: Tirion failed (`tirion-failed`).
- Attempts: 3, rejects: 2.
- Last error: `exit 1: error: provider request failed: vLLM 503 Service Unavailable: No free backends available; gave up after 0 reconnect attempts over 0s; try again`
- Next step: Tirion failed before finishing; check its session, then rerun the night.

### `server/utils/createId.js`

- Why: Tirion failed (`tirion-failed`).
- Attempts: 1, rejects: 0.
- Last error: `exit 1: error: provider request failed: vLLM 503 Service Unavailable: No free backends available; gave up after 0 reconnect attempts over 0s; try again`
- Next step: Tirion failed before finishing; check its session, then rerun the night.

11 files not reached: `server/utils/filePath.js`, `server/utils/fileUtils.js`, `client/modules/Preview/filesReducer.js`, `server/utils/pendingAssets.js`, `server/controllers/project.controller/createProject.js`, `server/utils/requestsOfType.js`, `server/utils/resolveUtils.js`, `server/utils/previewGeneration.js`, `server/utils/safeProjectFileFetch.js`, `server/utils/s3ProjectAssets.js`, `server/controllers/project.controller.js`.

## What happened overnight

- Start: 09:58 GMT+1 (08:58 UTC).
- 12:11 GMT+1 (11:11 UTC): the host slept from 12:00 GMT+1 (11:00 UTC) to 12:08 GMT+1 (11:08 UTC) (7m 43s suspended, during tirion).
- 14:32 GMT+1 (13:32 UTC): the host slept from 13:10 GMT+1 (12:10 UTC) to 14:30 GMT+1 (13:30 UTC) (1h 19m suspended, during tirion).
- 16:33 GMT+1 (15:33 UTC): the host slept from 14:40 GMT+1 (13:40 UTC) to 16:29 GMT+1 (15:29 UTC) (1h 49m suspended, during tirion).
- Finish: 17:26 GMT+1 (16:26 UTC) (unfinished).
- Wall time 7h 27m: working 4h 10m, waiting 0s (quota 0s, provider 0s, provider retries 0s), sleeping 3h 16m.

## Numbers

| | Before | After |
| --- | --- | --- |
| JS files | 181 | 160 |
| TS files | 119 | 140 |
| typed file share | 39.7% | 46.7% |
| `any` | 17 | 17 |
| suppressions | 0 | 0 |

21 accepted files not measured; their `any` and suppressions are not in the After column.

| Files | Count |
| --- | --- |
| planned | 56 |
| accepted | 21 |
| parked | 24 |
| not reached | 11 |
| attempts | 107 |
| rejected attempts | 56 |
| retries | 61 |
| kills | 0 |
| resumes | 0 |

Parked by reason:
- needs-human: 1
- permission-refused: 4
- retry-cap: 17
- tirion-failed: 2

Rejects by check:
- tests: 2
- types-only: 54

Spend: $0.0000 estimated, $0.0000 plan-covered, $0.0000 paid, against a nightly cap of $40.0000; 23954141 input and 334672 output tokens.
- `client/modules/IDE/actions/console.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/ConsoleInput.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/Editor/utils/fileState.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/ErrorModal.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/PreviewFrame.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/QuickAddList/QuickAddList.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/QuickAddList/index.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/Searchbar/Collection.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/Searchbar/Sketch.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/Stars.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/TextArea.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/UnsavedChangesIndicator.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/hooks/useHandleMessageEvent.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/hooks/useInterval.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/hooks/useIsMobile.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/reducers/collectionsListProjects.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/reducers/editorAccessibility.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/actions/editorAccessibility.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/reducers/loading.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/selectors/files.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/selectors/project.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/utils/consoleStyles.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/utils/localBackup.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/utils/loopProtection.ts`: $0.0000 estimated, $0.0000 paid
- `client/protected-route.tsx`: $0.0000 estimated, $0.0000 paid
- `client/testData/testServerResponses.ts`: $0.0000 estimated, $0.0000 paid
- `client/theme.ts`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/FloatingActionButton.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/VersionIndicator.tsx`: $0.0000 estimated, $0.0000 paid
- `client/modules/IDE/components/VersionPicker.tsx`: $0.0000 estimated, $0.0000 paid
- `client/test-utils.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/ScreenReaderHelper.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/getContext.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/jump-to-def-helper.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/p5-hinter-v1.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/p5CodeAstAnalyzer.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/contextAwareHinter.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/renameVariableHelper.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/jump-to-definition.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/rename-variable.ts`: $0.0000 estimated, $0.0000 paid
- `client/utils/showRenameDialog.tsx`: $0.0000 estimated, $0.0000 paid
- `server/jest.setup.ts`: $0.0000 estimated, $0.0000 paid
- `server/utils/createApplicationErrorClass.ts`: $0.0000 estimated, $0.0000 paid
- `server/controllers/project.controller/deleteProject.ts`: $0.0000 estimated, $0.0000 paid
- `server/utils/createId.ts`: $0.0000 estimated, $0.0000 paid

Sonar check skipped 21 times: no-sonar-token. There was no Sonar loop.

## How to check it

- Read the ledger: `less runs/2027-01-02/ledger.jsonl` (`report.json` lists the `seq` numbers behind each number).
- One file's audit: `runs/2027-01-02/files/<slug>.json`.
- Rerun one file's proof: check out its branch `typedawn/2027-01-02/<group>` in the target, then run the target's typecheck and the file's tests.
- Regenerate this report: `node src/cli.ts report --night 2027-01-02`.
