# Nexus 3.9 development guide

Keep the engine and browser entry points on the same revision. The working folder also contains the live installation on a paired PC. Check the branch, worktrees, health, pending work and local changes before updating it. Use a disposable checkout for browser tests.

## Source layout

| Area | Where to start |
| --- | --- |
| Windows and server | The launchers, `supervisor.mjs`, `server.mjs`, `nexus-stdio.mjs` and Git sync entry point `sync.ts` stay at the root. `engine/root.ts` resolves the installation folder. |
| Web client | `index.html` loads `src/app/main.tsx`. Shared components and global styles live in `src/components` and `src/styles`. Each major view has a folder in `src/features`. |
| Contracts | Shared types and capability checks live in `src/shared`. Keep provider identifiers and effort validation consistent across the engine and both clients. |
| Engine | `engine/coordinator`, `engine/providers`, `engine/workspace`, `engine/git`, `engine/system` and `engine/verification` own local behavior. |
| Integrations | `integrations/remote`, `integrations/github` and `integrations/cloudflare` own external protocols. The private Studio build and Worker entry points stay at the root. |
| Separate tools | `backup/` and `monitor/` have independent installation or deployment procedures. A dashboard release does not install or deploy them. |
| Verification | Unit tests live in `tests/` and alongside the standalone tooling in `backup/`, `monitor/` and `scripts/`. `scripts/checks.mjs` discovers and runs them. `control.test.ts`, `github.test.ts` and `runtime.test.ts` stay at the root for installed verification policies, as do the browser smokes (`*-smoke.mjs`), `integration.mjs`, `sandbox-test.mjs`, `sandbox-browser-test.mjs` and `runtime-live.ts`. `tests/copy-engine.mjs` builds temporary engine fixtures without copying state. |
| Docs and tooling | `docs/` holds this guide and the historical [foundations review](FOUNDATIONS.md). `tsconfig.json`, `tsconfig.strict.json`, `tsconfig.declarations.json`, `biome.json` and `.editorconfig` hold the type-check, lint and formatting settings. `.github/workflows/ci.yml` checks pull requests, `.github/workflows/windows.yml` is the release check on Windows, and `.github/dependabot.yml` opens weekly npm and GitHub Actions update pull requests. |

**Checked folders.** `tsconfig.json` and `biome.json` both include every `.ts`, `.tsx`, `.mjs` and `.js` file at the root and under `src/`, `engine/`, `integrations/`, `tests/`, `scripts/`, `backup/` and `monitor/`, so all of these are type-checked and linted. Both leave out `node_modules`, `dist`, `build`, `.wrangler`, `.state*`, `worktrees` and `generated`. Biome also skips `.git`, `.env*` files and paths ignored by Git. `docs/` and `.github/` hold no checked source. A new top-level source folder needs entries in both files, and in `SOURCE_ROOTS` in `scripts/checks.mjs` if it holds tests.

## Checks

Use Node 26.13.1 or later in the 26.x series on Windows. The lockfile uses npm 11.20.0. Run `npm ci` in a clean checkout, then `npm run verify`, which runs `npm run check`, `npm run lint`, `npm run format:check`, `npm test` and `npm run build` in that order. Use `npm run test:list` to audit discovery when moving files. Run `node studio-build.mjs --worker` for the private bundle and asset boundaries.

Run the browser checks from the same directory after building, with Edge installed. Use `node ui-smoke.mjs`, `node chat-smoke.mjs`, `node visualizer-smoke.mjs`, `node backup-smoke.mjs`, `node deployments-smoke.mjs`, `node remote-smoke.mjs` and `node lazy-smoke.mjs`. Use `npm run test:scale` for the large map, bounded conversation, task removal and deferred Help recovery checks, and `npm run test:pictures` for the pictures of pages. `node sandbox-test.mjs` and `node sandbox-browser-test.mjs` check the Windows sandbox and Edge inside it. Run them in a normal terminal, because the sandbox does not start inside another one. For the full This PC and Remote integration, keep a matching `liquidbrain-start` checkout alongside the dashboard and run `node desktop-smoke.mjs`. The Git-only integration test is `node integration.mjs --git-only`. Live agent tests use provider accounts and require an intentional run.

Run `npm run bench:delivery` after changing the integration train, the evidence gate, the limits or the start policy. It compares the 3.7 single-candidate procedure with the 3.8 train on an invented workload and exits with an error when a safety rule is broken. It uses a virtual clock and no provider, network or Git, so its times are simulated and say nothing about real builds. The report is printed and saved to `.state-benchmark/delivery.json`, a folder ignored by Git. Pass `-- --out <file>` to save it elsewhere. It is not part of `npm run verify` or CI.

See [HANDOFF.md](../HANDOFF.md) for deployment and recovery. Keep private state, credentials, recovery material, screenshots and logs out of commits.

### Type checking and lint

- **One strict project.** `tsconfig.json` sets `strict`, `allowJs` and `checkJs` for every project TS, TSX, JS and MJS file in the [checked folders](#source-layout). That includes the root entry points and scripts, tests and test harnesses, the smokes, `backup/`, `monitor/` and both Worker entry points, `orbit-worker.mjs` and `monitor/worker.mjs`. `tsconfig.strict.json` only extends `tsconfig.json`, so `npm run check` and `npm run check:strict` check the same files with the same options. Change compiler options, `include` and `exclude` in `tsconfig.json` only.
- **Lint.** `npm run lint` runs `biome lint --error-on-warnings`. A warning fails it like an error, including warnings from the rules that `biome.json` sets to `warn`, so the standard is zero errors and zero warnings. `npm run format:check` reports formatting differences and `npm run format` writes the fixes.
- **No way around a diagnostic.** Fix the cause. The following are not accepted as a way to pass: suppression comments (`@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `biome-ignore`), `as any` or a new explicit `any`, broad assertions such as `as unknown as T`, new `exclude` entries, disabled rules and relaxed compiler options.
- **Existing `any`.** `biome.json` sets `noExplicitAny` to `off`, and strict mode does not reject an explicit `any`. Older TypeScript in the engine, UI and tests still contains explicit `any` annotations and `as any` casts. Do not add more. Replace them when a task's scope covers that code.
- **Declaration files.** `tsconfig.declarations.json` extends `tsconfig.json` with only `skipLibCheck: false` and `include: ["**/*.d.ts"]`, so errors inside the project's own `.d.ts` files, and in the other declaration files that project loads such as `@types/node`, are reported. `npm run check` and `npm run check:strict` each run it after the main project. `tsconfig.json` keeps `skipLibCheck: true` for third-party declarations, because `false` there reports TS2536 inside `node_modules/elkjs/lib/elk-api.d.ts`. Keep each project `.d.ts` file minimal and in line with the code it describes.
- **Generated bundle.** `exclude` does not apply to imported files. After `node studio-build.mjs --worker`, the generated `.state-cloud/orbit-bundle.js` is type-checked through `orbit-worker.mjs`, `backup-smoke.mjs` and `chat-smoke.mjs`. Before that build, `src/shared/studio-assets.d.ts` types those imports. CI runs `npm run check` both before and after the build, so it checks both cases.

### Before handing work over

Contributors and agents run these from the repository root and report which ones they ran. A check that was not run is reported as not run, never as passed.

1. `npm run check` and `npm run check:strict` must report no errors.
2. `npm run lint` must report no errors and no warnings.
3. `npm run format:check` must report no formatting differences.
4. `npm test`: every discovered suite must pass. Some suites run only on Windows.
5. `npm run build` and `node studio-build.mjs --worker` must complete. A following `npm run check` must also report no errors, because CI repeats the type check with the generated bundle present.
6. For UI work, the browser checks above that cover the change: `npm run test:ui` for the local UI and the help lessons, `npm run test:chat` for chat, the view switcher and the Activity drawer, `npm run test:visualizers` or `npm run test:scale` for visualizers and large maps, `npm run test:backups` for backups, `npm run test:pictures` for the camera and its page server, `node deployments-smoke.mjs` for deployments, `node remote-smoke.mjs` for decisions on the website and the phone screens, and `node desktop-smoke.mjs` for This PC and Remote.

What must hold in the code:

- **JS and MJS stay JS and MJS.** Keep the file extension and type the code with precise JSDoc: `@param`, `@returns`, `@typedef`, `@type` and type guards. Do not use `{any}`, `{*}`, `{Object}` or `{Function}`. Imports keep their `.ts`, `.mjs` or `.js` extension so Node can run them directly.
- **Untrusted input is `unknown` until validated.** Parsed JSON, requests, messages from other processes, dynamically imported modules and caught errors start as `unknown`. Narrow them with checks or type guards before use, as `validateDescriptor` in `src/shared/contract.ts` and `isReportModule` in `desktop-smoke.mjs` do.
- **Ambient declarations cover only what the type check cannot compile, and only the parts the code uses.**
  - `tests/website-fixtures.d.ts` declares the two `liquidbrain-start` modules that `desktop-smoke.mjs` loads by file URL at run time, with only the exports the smoke uses. The smoke holds the loaded modules as `unknown` and checks them with type guards. The type check therefore never compiles the website checkout, and a clone without it still type-checks.
  - `monitor/cloudflare.d.ts` maps the `cloudflare:workers` import in `monitor/worker.mjs` to `DurableObject` from `@cloudflare/workers-types` without adding Workers globals. Other Worker types are JSDoc imports from `@cloudflare/workers-types`. The `types` list in `tsconfig.json` stays `node` and `vite/client`.
  - `src/shared/studio-assets.d.ts` types the generated Studio bundle, and `studio-build.mjs` writes the same JSDoc types into it.
- **Blockers are reported, not hidden.** A diagnostic that cannot be fixed soundly within the task's scope is reported as a blocker with its file, line and message. It is not suppressed, cast away, excluded or removed by a configuration change.

### Continuous integration

Actions minutes cost money, so GitHub checks each change once and on Linux. `npm test` on the PC is the complete check.

| Workflow | Starts | Machine | Covers |
| --- | --- | --- | --- |
| `.github/workflows/ci.yml` (**CI**) | When a pull request is opened, gets a new push, is reopened or leaves draft. By hand for any branch. | Linux | Everything below except the tests that need Windows |
| `.github/workflows/windows.yml` (**Windows release check**) | By hand only, once before a release: **Actions → Windows release check → Run workflow** | Windows | Everything below |

- **What starts nothing.** A push without a pull request, `main` included, a draft, and a pull request that only changes Markdown files. A newer push cancels the run of the older one. `npm ci` uses a cache in both workflows.
- **Steps.** Both have read-only repository access and no secrets. They run `npm ci`, `npm run check`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`, `node studio-build.mjs --worker` and then `npm run check` again with the generated bundle present. They do not repeat `npm run check:strict`, which is the same check. The Windows workflow prepares the Windows sandbox before `npm test`.
- **What Linux skips.** About 160 of 1366 tests: the Windows sandbox, verified merging and publishing with the reviewer, comparing attempts of several models, and the npm and Python package caches. A skipped test is not a passed one. `npm test` on the PC runs them. A test that needs Windows gets `skip: process.platform !== 'win32'`, and every other test has to pass on both.
- **Markdown only.** `tests/app-version.test.ts` reads the title of `README.md`. Run `npm test` on the PC after changing that title.

Browser smokes, integration tests and live agent tests stay out of CI. Section 8 of [FOUNDATIONS.md](FOUNDATIONS.md) records the earlier workflows.

### History: the staged strict subset (superseded)

The staged snapshot recorded in [FOUNDATIONS.md](FOUNDATIONS.md) left `tsconfig.json` at `strict: false` and `checkJs: false`, so JS and MJS files were not type-checked. It ran a second strict check only over the modules listed in `tsconfig.strict.json`, and lint and formatting were not yet part of CI. This guide used to say that the strict check covered the modules listed in `tsconfig.strict.json`. Repository-wide enforcement has superseded all of this. The current rules are under [Type checking and lint](#type-checking-and-lint), and section 5 of FOUNDATIONS.md keeps the full record.

## Modules added after 3.9

[HANDOFF.md](../HANDOFF.md#after-39-planet-plain-lines-and-talking) describes how these files are used.

| File | Role | Test |
| --- | --- | --- |
| [`src/components/planet.ts`](../src/components/planet.ts) | Geometry of the coordinator's planet, its moons, orbits and satellites | [`tests/planet.test.ts`](../tests/planet.test.ts) |
| [`src/components/globe-canvas.ts`](../src/components/globe-canvas.ts) | Draws the planet on a canvas, with its sharpness and its pace | [`tests/planet.test.ts`](../tests/planet.test.ts) |
| [`src/components/Traveler.tsx`](../src/components/Traveler.tsx) | The light that travels along a line of the map | `npm run test:visualizers` |
| [`engine/workspace/save-pace.ts`](../engine/workspace/save-pace.ts) | When the workspace is written and when the screens hear of a change | [`tests/save-pace.test.ts`](../tests/save-pace.test.ts), [`tests/store-open.test.ts`](../tests/store-open.test.ts) |
| [`src/shared/task-line.ts`](../src/shared/task-line.ts) | One plain sentence about what a task is doing | [`tests/task-line.test.ts`](../tests/task-line.test.ts) |
| [`engine/coordinator/talk.ts`](../engine/coordinator/talk.ts) | What the owner can start, stop or change by talking, and the question before it | `control.test.ts`, [`tests/spoken.test.ts`](../tests/spoken.test.ts) and `chat-smoke.mjs` |
| [`src/shared/needs.ts`](../src/shared/needs.ts) | What needs the owner right now, in the order in which it is asked | [`tests/needs.test.ts`](../tests/needs.test.ts), [`tests/remote-bridge.test.ts`](../tests/remote-bridge.test.ts) |
| [`engine/coordinator/outbox.ts`](../engine/coordinator/outbox.ts) | Messages that wait until the coordinator has answered | `control.test.ts` |
| [`src/features/chat/composer.ts`](../src/features/chat/composer.ts) | The text box of a chat: draft, height, sending, and what the owner had read when they wrote | `chat-smoke.mjs`, `lazy-smoke.mjs` |
| [`src/features/chat/Waiting.tsx`](../src/features/chat/Waiting.tsx) | Shows those waiting messages below a chat | `lazy-smoke.mjs` |
| [`src/features/mission-map/PlainMap.tsx`](../src/features/mission-map/PlainMap.tsx) | The cards and the planet of the map in lazy mode | `lazy-smoke.mjs` |

### Lazy mode: `src/features/lazy/`

| File | Role | Test |
| --- | --- | --- |
| [`LazyShell.tsx`](../src/features/lazy/LazyShell.tsx), [`lazy.css`](../src/features/lazy/lazy.css) | The screen and what its parts share | `lazy-smoke.mjs` |
| [`LazyBar.tsx`](../src/features/lazy/LazyBar.tsx), [`LazyList.tsx`](../src/features/lazy/LazyList.tsx), [`TaskSheet.tsx`](../src/features/lazy/TaskSheet.tsx), [`looks.ts`](../src/features/lazy/looks.ts) | The top bar with the project menu, the list of tasks, one opened task, and the icon of each state | `lazy-smoke.mjs` |
| [`overview.ts`](../src/features/lazy/overview.ts) | One line for each task, one sentence about all of them and one word for each project | [`tests/needs.test.ts`](../tests/needs.test.ts) |
| [`LazyTalk.tsx`](../src/features/lazy/LazyTalk.tsx), [`refusal.ts`](../src/features/lazy/refusal.ts), [`keyboard.ts`](../src/features/lazy/keyboard.ts) | The chat, plain words for a refusal, and the room above a phone's keyboard | `lazy-smoke.mjs` |
| [`NeedCard.tsx`](../src/features/lazy/NeedCard.tsx), [`allowed.ts`](../src/features/lazy/allowed.ts) | The card that asks the owner, and what they may decide on this device | `lazy-smoke.mjs` |
| [`card-text.ts`](../src/features/lazy/card-text.ts), [`turn.ts`](../src/features/lazy/turn.ts), [`again.ts`](../src/features/lazy/again.ts) | The words of the card, whose turn it is, and where a new try is possible | [`tests/lazy-card.test.ts`](../tests/lazy-card.test.ts) |

## Modules added in 3.9

[HANDOFF.md](../HANDOFF.md#39-architecture-additions) describes how these files are used.

### First release: a calmer daily screen

| File | Role | Test |
| --- | --- | --- |
| [`src/features/mission-map/zoom.ts`](../src/features/mission-map/zoom.ts) | Zoom limits, level of detail, and the size of the globe, lines and titles at each zoom | [`tests/map-zoom.test.ts`](../tests/map-zoom.test.ts) |
| [`src/shared/start-project.ts`](../src/shared/start-project.ts) | Chooses the project a freshly loaded screen opens | [`tests/start-project.test.ts`](../tests/start-project.test.ts) |
| [`src/shared/chat-style.ts`](../src/shared/chat-style.ts) | The two answer styles and their default | [`tests/core.test.ts`](../tests/core.test.ts), `control.test.ts` and [`tests/remote-bridge.test.ts`](../tests/remote-bridge.test.ts) |
| [`src/components/Fold.tsx`](../src/components/Fold.tsx) | One part of a page behind a button with a count | `ui-smoke.mjs` and `chat-smoke.mjs` |
| [`src/components/fold.css`](../src/components/fold.css) | Styles of that part | None |

### Second release: workers that test their own work

| File | Role | Test |
| --- | --- | --- |
| [`engine/verification/commands.ts`](../engine/verification/commands.ts) | The approved checks of a project: strict parser, suggestions and what a worker may call | [`tests/commands.test.ts`](../tests/commands.test.ts) |
| [`engine/coordinator/worker-checks.ts`](../engine/coordinator/worker-checks.ts) | Reads the `CHECK <name>` lines of a Claude worker and hands back the results | [`tests/worker-checks.test.ts`](../tests/worker-checks.test.ts) |
| [`engine/git/job.mjs`](../engine/git/job.mjs) | Ends everything a sandboxed command started | [`tests/git2.test.ts`](../tests/git2.test.ts) |
| [`engine/git/start-gate.ts`](../engine/git/start-gate.ts) | Lets starts through one after another | [`tests/start-gate.test.ts`](../tests/start-gate.test.ts) |
| [`engine/verification/browser-tests.ts`](../engine/verification/browser-tests.ts) | Finds and runs a project's own browser tests | [`tests/browser-tests.test.ts`](../tests/browser-tests.test.ts) and [`tests/verification-gate.test.ts`](../tests/verification-gate.test.ts) |
| [`engine/verification/static-server.ts`](../engine/verification/static-server.ts) | Serves the finished pages to the camera | [`tests/static-server.test.ts`](../tests/static-server.test.ts) |
| [`engine/verification/pictures.ts`](../engine/verification/pictures.ts) | Picture settings, suggestions and the camera | [`tests/pictures.test.ts`](../tests/pictures.test.ts) and `pictures-smoke.mjs` |
| [`engine/verification/picture-store.ts`](../engine/verification/picture-store.ts) | Compares, keeps and removes pictures | [`tests/picture-store.test.ts`](../tests/picture-store.test.ts) and [`tests/picture-gate.test.ts`](../tests/picture-gate.test.ts) |
| [`src/features/review/Pictures.tsx`](../src/features/review/Pictures.tsx) | The Pictures tab, the full-size view and the camera on a task card | `ui-smoke.mjs` |
| [`src/features/review/picture-view.ts`](../src/features/review/picture-view.ts) | Order, marks, captions and address of the pictures | [`tests/picture-view.test.ts`](../tests/picture-view.test.ts) |
| [`src/features/review/pictures.css`](../src/features/review/pictures.css) | Styles of the pictures | None |
| [`src/features/settings/Commands.tsx`](../src/features/settings/Commands.tsx) | The panel **Checks workers may run** | `ui-smoke.mjs` |
| [`src/features/settings/BrowserTests.tsx`](../src/features/settings/BrowserTests.tsx) | The question about browser tests and its switch | `ui-smoke.mjs` |
| [`src/features/settings/browser-hint.ts`](../src/features/settings/browser-hint.ts) | Says why browser tests that are on cannot run | [`tests/browser-hint.test.ts`](../tests/browser-hint.test.ts) |
| [`src/features/settings/PicturePanel.tsx`](../src/features/settings/PicturePanel.tsx) | The panel **Pictures of changes** | `ui-smoke.mjs` |
| [`src/features/settings/commands.css`](../src/features/settings/commands.css), [`src/features/settings/picture-panel.css`](../src/features/settings/picture-panel.css) | Styles of the two panels | None |
| [`sandbox-browser-test.mjs`](../sandbox-browser-test.mjs) | Tells whether Edge can run inside the Windows sandbox, and with which arguments | It is a test itself |
| [`pictures-smoke.mjs`](../pictures-smoke.mjs) | Takes real pictures of a small site and tries to break out of it (`npm run test:pictures`) | It is a test itself |

`tests/wiring.ts` holds the workspace that `tests/delivery-wiring.test.ts` and the tests of this release share.

### Third release: Nexus from anywhere

| File | Role | Test |
| --- | --- | --- |
| [`integrations/remote/remote-control.ts`](../integrations/remote/remote-control.ts) | What the website may do with this PC, the paired devices and the text of a permission request | [`tests/remote-control.test.ts`](../tests/remote-control.test.ts) |
| [`integrations/remote/remote-evidence.ts`](../integrations/remote/remote-evidence.ts) | The facts and the text of a change for the website, without private files | [`tests/remote-evidence.test.ts`](../tests/remote-evidence.test.ts) and [`tests/remote-review.test.ts`](../tests/remote-review.test.ts) |
| [`integrations/remote/remote-answers.ts`](../integrations/remote/remote-answers.ts) | Who may say yes to a permission request, and how it is confirmed | [`tests/remote-answers.test.ts`](../tests/remote-answers.test.ts) |
| [`integrations/remote/passkey.ts`](../integrations/remote/passkey.ts) | Challenges, and the check of what a phone signed | [`tests/passkey.test.ts`](../tests/passkey.test.ts) |
| [`engine/git/names.ts`](../engine/git/names.ts) | File names as Git prints them | [`tests/git-names.test.ts`](../tests/git-names.test.ts) |
| [`src/features/review/remote-review.ts`](../src/features/review/remote-review.ts) | What the owner may decide about a run on the website, and how its change reads there | [`tests/phone-review.test.ts`](../tests/phone-review.test.ts) |
| [`src/features/review/picture-queue.ts`](../src/features/review/picture-queue.ts) | Asks the PC for pictures one after another and keeps those that arrived | [`tests/picture-queue.test.ts`](../tests/picture-queue.test.ts) |
| [`src/features/review/RemoteReview.tsx`](../src/features/review/RemoteReview.tsx), [`src/features/review/Requests.tsx`](../src/features/review/Requests.tsx), [`src/features/review/remote-review.css`](../src/features/review/remote-review.css) | A run and its decisions, and the permission requests, on the website | `remote-smoke.mjs` |
| [`src/features/settings/device-key.ts`](../src/features/settings/device-key.ts) | The number both screens show, the name of a device and what its key can do | [`tests/device-key.test.ts`](../tests/device-key.test.ts) |
| [`src/features/settings/pairing.ts`](../src/features/settings/pairing.ts), [`src/features/settings/Devices.tsx`](../src/features/settings/Devices.tsx), [`src/features/settings/devices.css`](../src/features/settings/devices.css) | Pairing on the phone, and the devices this PC knows | `remote-smoke.mjs` |
| [`src/features/settings/RemoteControl.tsx`](../src/features/settings/RemoteControl.tsx), [`src/features/settings/remote-control.css`](../src/features/settings/remote-control.css) | The owner's switches in **Settings → Connections** | `remote-smoke.mjs` |

[`remote-smoke.mjs`](../remote-smoke.mjs) builds on [`tests/website.ts`](../tests/website.ts), [`tests/asking.ts`](../tests/asking.ts), [`tests/phone.ts`](../tests/phone.ts) and [`tests/wiring.ts`](../tests/wiring.ts), as [`tests/remote-decisions.test.ts`](../tests/remote-decisions.test.ts) and other unit tests do.

### Fourth release: scheduled jobs and several models

| File | Role | Test |
| --- | --- | --- |
| [`engine/coordinator/schedule.ts`](../engine/coordinator/schedule.ts) | The stored shape of a job, its strict parser and its run times | [`tests/schedule.test.ts`](../tests/schedule.test.ts) |
| [`engine/coordinator/jobs.ts`](../engine/coordinator/jobs.ts) | Starts jobs, skips them with a reason and keeps their history | [`tests/jobs.test.ts`](../tests/jobs.test.ts) and `control.test.ts` |
| [`src/shared/schedule-text.ts`](../src/shared/schedule-text.ts) | A schedule in words | [`tests/schedule-text.test.ts`](../tests/schedule-text.test.ts) |
| [`src/features/schedule/Scheduled.tsx`](../src/features/schedule/Scheduled.tsx), [`src/features/schedule/scheduled.css`](../src/features/schedule/scheduled.css) | The tab **Timeline → Scheduled** | `ui-smoke.mjs` and `chat-smoke.mjs` |
| [`src/features/schedule/schedule-form.ts`](../src/features/schedule/schedule-form.ts) | What the form of a job holds and how it becomes a schedule | [`tests/schedule-form.test.ts`](../tests/schedule-form.test.ts) |
| [`engine/coordinator/contest.ts`](../engine/coordinator/contest.ts) | The rules of several models on one task, the view from outside and the question to the reviewer | [`tests/contest.test.ts`](../tests/contest.test.ts) |
| [`engine/coordinator/attempts.ts`](../engine/coordinator/attempts.ts) | Runs the attempts, has them compared and hands over the owner's pick | [`tests/attempts.test.ts`](../tests/attempts.test.ts) and [`tests/contest-wiring.test.ts`](../tests/contest-wiring.test.ts) |
| [`src/shared/contest.ts`](../src/shared/contest.ts) | Records, states and wording that the engine and the screens share | [`tests/contest-view.test.ts`](../tests/contest-view.test.ts) and [`tests/contest.test.ts`](../tests/contest.test.ts) |
| [`src/features/review/Contest.tsx`](../src/features/review/Contest.tsx), [`src/features/review/contest.css`](../src/features/review/contest.css) | The window that shows the attempts side by side | `chat-smoke.mjs` and `remote-smoke.mjs` |
| [`src/features/mission-map/SeveralModels.tsx`](../src/features/mission-map/SeveralModels.tsx), [`src/features/mission-map/several-models.css`](../src/features/mission-map/several-models.css) | **Try with several models** in the task form | `ui-smoke.mjs` |

## Modules added in 3.8

These files hold the delivery features. [HANDOFF.md](../HANDOFF.md#38-architecture-additions) describes how they work together.

| File | Role | Test |
| --- | --- | --- |
| [`src/shared/delivery.ts`](../src/shared/delivery.ts) | Settings shape with its strict and lenient readers, stage timings, waiting reasons, phase labels and record types | [`tests/delivery.test.ts`](../tests/delivery.test.ts) |
| [`src/shared/effort-route.ts`](../src/shared/effort-route.ts) | Adaptive effort: the default table, sensitive areas, minimum review effort and the route text | [`tests/effort-route.test.ts`](../tests/effort-route.test.ts) |
| [`src/shared/estimate.ts`](../src/shared/estimate.ts) | Estimates and next actions from recorded stage durations | [`tests/estimate.test.ts`](../tests/estimate.test.ts) |
| [`engine/coordinator/integration-train.ts`](../engine/coordinator/integration-train.ts) | Drives parallel candidates and batches through injected ports, one train per repository | [`tests/integration-train.test.ts`](../tests/integration-train.test.ts) |
| [`engine/coordinator/integration-queue.ts`](../engine/coordinator/integration-queue.ts) | Queue order, batch grouping, overlap and manifest rules, and splitting a failed batch | [`tests/integration-queue.test.ts`](../tests/integration-queue.test.ts) |
| [`engine/coordinator/evidence.ts`](../engine/coordinator/evidence.ts) | The evidence gate that decides whether the branch may advance | [`tests/evidence.test.ts`](../tests/evidence.test.ts) |
| [`engine/coordinator/run-limits.ts`](../engine/coordinator/run-limits.ts) | Runtime, stall, queue wait and review limits | [`tests/run-limits.test.ts`](../tests/run-limits.test.ts) |
| [`engine/coordinator/start-policy.ts`](../engine/coordinator/start-policy.ts) | Order of ready tasks and the hold on new builders | [`tests/start-policy.test.ts`](../tests/start-policy.test.ts) |
| [`engine/coordinator/reconcile.ts`](../engine/coordinator/reconcile.ts) | Decides what to do with an interrupted run from its record and Git | [`tests/reconcile.test.ts`](../tests/reconcile.test.ts) |
| [`engine/verification/dependency-store.ts`](../engine/verification/dependency-store.ts) | Copy-only store of verified npm installs | [`tests/dependency-store.test.ts`](../tests/dependency-store.test.ts) |
| [`src/features/settings/DeliverySettings.tsx`](../src/features/settings/DeliverySettings.tsx) | The Delivery panel in **Settings → General** | [`tests/delivery-settings.test.ts`](../tests/delivery-settings.test.ts) covers its logic |
| [`src/features/settings/delivery-settings.ts`](../src/features/settings/delivery-settings.ts) | Form values, validation and summary of the panel | [`tests/delivery-settings.test.ts`](../tests/delivery-settings.test.ts) |
| [`src/features/settings/delivery-settings.css`](../src/features/settings/delivery-settings.css) | Styles of the panel | None |
| [`src/features/mission-map/DeliveryStatus.tsx`](../src/features/mission-map/DeliveryStatus.tsx) | The delivery line above the mission map | [`tests/delivery-status.test.ts`](../tests/delivery-status.test.ts) covers its logic |
| [`src/features/mission-map/delivery-status.ts`](../src/features/mission-map/delivery-status.ts) | Counts, estimate and hold text for that line | [`tests/delivery-status.test.ts`](../tests/delivery-status.test.ts) |
| [`src/features/mission-map/delivery-status.css`](../src/features/mission-map/delivery-status.css) | Styles of that line | None |
| [`scripts/delivery-benchmark.mjs`](../scripts/delivery-benchmark.mjs) | The simulated comparison behind `npm run bench:delivery` | [`scripts/delivery-benchmark.test.mjs`](../scripts/delivery-benchmark.test.mjs) |

[`tests/delivery-wiring.test.ts`](../tests/delivery-wiring.test.ts) covers the engine wiring with real Git repositories. `control.test.ts`, [`tests/git2.test.ts`](../tests/git2.test.ts), [`tests/publishing.test.ts`](../tests/publishing.test.ts) and [`tests/npm-recovery.test.ts`](../tests/npm-recovery.test.ts) cover the additions to existing modules.

## File moves in 3.7

| Previous path | Current path |
| --- | --- |
| `control.ts` | [`engine/coordinator/control.ts`](../engine/coordinator/control.ts) |
| `core.ts` | [`engine/coordinator/core.ts`](../engine/coordinator/core.ts) |
| `failure-class.ts` | [`engine/coordinator/failure-class.ts`](../engine/coordinator/failure-class.ts) |
| `guidance.ts` | [`engine/coordinator/guidance.ts`](../engine/coordinator/guidance.ts) |
| `team-presets.ts` | [`engine/coordinator/team-presets.ts`](../engine/coordinator/team-presets.ts) |
| `git2.ts` | [`engine/git/git2.ts`](../engine/git/git2.ts) |
| `publishing.ts` | [`engine/git/publishing.ts`](../engine/git/publishing.ts) |
| `claude.ts` | [`engine/providers/claude.ts`](../engine/providers/claude.ts) |
| `codex.mjs` | [`engine/providers/codex.mjs`](../engine/providers/codex.mjs) |
| `runtime.ts` | [`engine/providers/runtime.ts`](../engine/providers/runtime.ts) |
| `desktop-proof.mjs` | [`engine/system/desktop-proof.mjs`](../engine/system/desktop-proof.mjs) |
| `performance.ts` | [`engine/system/performance.ts`](../engine/system/performance.ts) |
| `dependencies-npm.ts` | [`engine/verification/dependencies-npm.ts`](../engine/verification/dependencies-npm.ts) |
| `dependencies-python.ts` | [`engine/verification/dependencies-python.ts`](../engine/verification/dependencies-python.ts) |
| `dependencies.ts` | [`engine/verification/dependencies.ts`](../engine/verification/dependencies.ts) |
| `verification-detect.ts` | [`engine/verification/verification-detect.ts`](../engine/verification/verification-detect.ts) |
| `verification.ts` | [`engine/verification/verification.ts`](../engine/verification/verification.ts) |
| `archive.ts` | [`engine/workspace/archive.ts`](../engine/workspace/archive.ts) |
| `file-stats.ts` | [`engine/workspace/file-stats.ts`](../engine/workspace/file-stats.ts) |
| `graph.ts` | [`engine/workspace/graph.ts`](../engine/workspace/graph.ts) |
| `local-project.ts` | [`engine/workspace/local-project.ts`](../engine/workspace/local-project.ts) |
| `project-files.ts` | [`engine/workspace/project-files.ts`](../engine/workspace/project-files.ts) |
| `projects.ts` | [`engine/workspace/projects.ts`](../engine/workspace/projects.ts) |
| `roadmap.ts` | [`engine/workspace/roadmap.ts`](../engine/workspace/roadmap.ts) |
| `store.ts` | [`engine/workspace/store.ts`](../engine/workspace/store.ts) |
| `cf-cli-ops.ts` | [`integrations/cloudflare/cf-cli-ops.ts`](../integrations/cloudflare/cf-cli-ops.ts) |
| `cf-cli-setup.ts` | [`integrations/cloudflare/cf-cli-setup.ts`](../integrations/cloudflare/cf-cli-setup.ts) |
| `cf-ops.ts` | [`integrations/cloudflare/cf-ops.ts`](../integrations/cloudflare/cf-ops.ts) |
| `cf-setup.ts` | [`integrations/cloudflare/cf-setup.ts`](../integrations/cloudflare/cf-setup.ts) |
| `cloud-client.ts` | [`integrations/cloudflare/cloud-client.ts`](../integrations/cloudflare/cloud-client.ts) |
| `cloud-detect.ts` | [`integrations/cloudflare/cloud-detect.ts`](../integrations/cloudflare/cloud-detect.ts) |
| `cloud-types.ts` | [`integrations/cloudflare/cloud-types.ts`](../integrations/cloudflare/cloud-types.ts) |
| `cloud.ts` | [`integrations/cloudflare/cloud.ts`](../integrations/cloudflare/cloud.ts) |
| `github.ts` | [`integrations/github/github.ts`](../integrations/github/github.ts) |
| `import-github.ts` | [`integrations/github/import-github.ts`](../integrations/github/import-github.ts) |
| `desktop.ts` | [`integrations/remote/desktop.ts`](../integrations/remote/desktop.ts) |
| `nexus-mcp.ts` | [`integrations/remote/nexus-mcp.ts`](../integrations/remote/nexus-mcp.ts) |
| `remote-bridge.mjs` | [`integrations/remote/remote-bridge.mjs`](../integrations/remote/remote-bridge.mjs) |
| `studio.ts` | [`integrations/remote/studio.ts`](../integrations/remote/studio.ts) |
| `client.tsx` | [`src/app/client.tsx`](../src/app/client.tsx) |
| `main.tsx` | [`src/app/main.tsx`](../src/app/main.tsx) |
| `Navigation.tsx` | [`src/app/Navigation.tsx`](../src/app/Navigation.tsx) |
| `sections.ts` | [`src/app/sections.ts`](../src/app/sections.ts) |
| `Globe.tsx` | [`src/components/Globe.tsx`](../src/components/Globe.tsx) |
| `MonitorStrip.tsx` | [`src/components/MonitorStrip.tsx`](../src/components/MonitorStrip.tsx) |
| `ui-kit.tsx` | [`src/components/ui-kit.tsx`](../src/components/ui-kit.tsx) |
| `activeRuns.css` | [`src/features/agents/activeRuns.css`](../src/features/agents/activeRuns.css) |
| `ActiveRuns.tsx` | [`src/features/agents/ActiveRuns.tsx`](../src/features/agents/ActiveRuns.tsx) |
| `team-presets.css` | [`src/features/agents/team-presets.css`](../src/features/agents/team-presets.css) |
| `TeamPresets.tsx` | [`src/features/agents/TeamPresets.tsx`](../src/features/agents/TeamPresets.tsx) |
| `conversation-feed.css` | [`src/features/chat/conversation-feed.css`](../src/features/chat/conversation-feed.css) |
| `ConversationFeed.tsx` | [`src/features/chat/ConversationFeed.tsx`](../src/features/chat/ConversationFeed.tsx) |
| `mission-chat.css` | [`src/features/chat/mission-chat.css`](../src/features/chat/mission-chat.css) |
| `MissionChat.tsx` | [`src/features/chat/MissionChat.tsx`](../src/features/chat/MissionChat.tsx) |
| `cloudHealth.css` | [`src/features/deployment/cloudHealth.css`](../src/features/deployment/cloudHealth.css) |
| `CloudHealth.tsx` | [`src/features/deployment/CloudHealth.tsx`](../src/features/deployment/CloudHealth.tsx) |
| `deployments.css` | [`src/features/deployment/deployments.css`](../src/features/deployment/deployments.css) |
| `Deployments.tsx` | [`src/features/deployment/Deployments.tsx`](../src/features/deployment/Deployments.tsx) |
| `activity-drawer.css` | [`src/features/mission-map/activity-drawer.css`](../src/features/mission-map/activity-drawer.css) |
| `activity-drawer.ts` | [`src/features/mission-map/activity-drawer.ts`](../src/features/mission-map/activity-drawer.ts) |
| `ActivityDrawer.tsx` | [`src/features/mission-map/ActivityDrawer.tsx`](../src/features/mission-map/ActivityDrawer.tsx) |
| `map.css` | [`src/features/mission-map/map.css`](../src/features/mission-map/map.css) |
| `Map.tsx` | [`src/features/mission-map/Map.tsx`](../src/features/mission-map/Map.tsx) |
| `mapGraph.ts` | [`src/features/mission-map/mapGraph.ts`](../src/features/mission-map/mapGraph.ts) |
| `MapMenu.tsx` | [`src/features/mission-map/MapMenu.tsx`](../src/features/mission-map/MapMenu.tsx) |
| `node-activity.css` | [`src/features/mission-map/node-activity.css`](../src/features/mission-map/node-activity.css) |
| `node-activity.ts` | [`src/features/mission-map/node-activity.ts`](../src/features/mission-map/node-activity.ts) |
| `NodeActivity.tsx` | [`src/features/mission-map/NodeActivity.tsx`](../src/features/mission-map/NodeActivity.tsx) |
| `planning-status.css` | [`src/features/mission-map/planning-status.css`](../src/features/mission-map/planning-status.css) |
| `planning-status.ts` | [`src/features/mission-map/planning-status.ts`](../src/features/mission-map/planning-status.ts) |
| `PlanningStatus.tsx` | [`src/features/mission-map/PlanningStatus.tsx`](../src/features/mission-map/PlanningStatus.tsx) |
| `task-card.css` | [`src/features/mission-map/task-card.css`](../src/features/mission-map/task-card.css) |
| `AddProject.tsx` | [`src/features/projects/AddProject.tsx`](../src/features/projects/AddProject.tsx) |
| `files.css` | [`src/features/projects/files.css`](../src/features/projects/files.css) |
| `Files.tsx` | [`src/features/projects/Files.tsx`](../src/features/projects/Files.tsx) |
| `GitHub.tsx` | [`src/features/projects/GitHub.tsx`](../src/features/projects/GitHub.tsx) |
| `Resources.tsx` | [`src/features/projects/Resources.tsx`](../src/features/projects/Resources.tsx) |
| `review.css` | [`src/features/review/review.css`](../src/features/review/review.css) |
| `Review.tsx` | [`src/features/review/Review.tsx`](../src/features/review/Review.tsx) |
| `appearance.css` | [`src/features/settings/appearance.css`](../src/features/settings/appearance.css) |
| `Appearance.tsx` | [`src/features/settings/Appearance.tsx`](../src/features/settings/Appearance.tsx) |
| `backups.css` | [`src/features/settings/backups.css`](../src/features/settings/backups.css) |
| `Backups.tsx` | [`src/features/settings/Backups.tsx`](../src/features/settings/Backups.tsx) |
| `BackupWarning.tsx` | [`src/features/settings/BackupWarning.tsx`](../src/features/settings/BackupWarning.tsx) |
| `connections.css` | [`src/features/settings/connections.css`](../src/features/settings/connections.css) |
| `Connections.tsx` | [`src/features/settings/Connections.tsx`](../src/features/settings/Connections.tsx) |
| `Settings.tsx` | [`src/features/settings/Settings.tsx`](../src/features/settings/Settings.tsx) |
| `Tools.tsx` | [`src/features/settings/Tools.tsx`](../src/features/settings/Tools.tsx) |
| `tutorial.css` | [`src/features/settings/tutorial.css`](../src/features/settings/tutorial.css) |
| `Tutorial.tsx` | [`src/features/settings/Tutorial.tsx`](../src/features/settings/Tutorial.tsx) |
| `history.css` | [`src/features/timeline/history.css`](../src/features/timeline/history.css) |
| `History.tsx` | [`src/features/timeline/History.tsx`](../src/features/timeline/History.tsx) |
| `ProjectRoadmap.tsx` | [`src/features/timeline/ProjectRoadmap.tsx`](../src/features/timeline/ProjectRoadmap.tsx) |
| `roadmap.css` | [`src/features/timeline/roadmap.css`](../src/features/timeline/roadmap.css) |
| `roadmapViewport.ts` | [`src/features/timeline/roadmapViewport.ts`](../src/features/timeline/roadmapViewport.ts) |
| `activity.ts` | [`src/features/visualizers/activity.ts`](../src/features/visualizers/activity.ts) |
| `visualizer-charts.css` | [`src/features/visualizers/visualizer-charts.css`](../src/features/visualizers/visualizer-charts.css) |
| `visualizer-dock.css` | [`src/features/visualizers/visualizer-dock.css`](../src/features/visualizers/visualizer-dock.css) |
| `visualizer-scope.ts` | [`src/features/visualizers/visualizer-scope.ts`](../src/features/visualizers/visualizer-scope.ts) |
| `VisualizerCharts.tsx` | [`src/features/visualizers/VisualizerCharts.tsx`](../src/features/visualizers/VisualizerCharts.tsx) |
| `VisualizerDock.tsx` | [`src/features/visualizers/VisualizerDock.tsx`](../src/features/visualizers/VisualizerDock.tsx) |
| `chat-request.ts` | [`src/shared/chat-request.ts`](../src/shared/chat-request.ts) |
| `contract.ts` | [`src/shared/contract.ts`](../src/shared/contract.ts) |
| `orbit-actions.js` | [`src/shared/orbit-actions.js`](../src/shared/orbit-actions.js) |
| `task-ink.ts` | [`src/shared/task-ink.ts`](../src/shared/task-ink.ts) |
| `ui-prefs.ts` | [`src/shared/ui-prefs.ts`](../src/shared/ui-prefs.ts) |
| `design-system.css` | [`src/styles/design-system.css`](../src/styles/design-system.css) |
| `extras.css` | [`src/styles/extras.css`](../src/styles/extras.css) |
| `navigation.css` | [`src/styles/navigation.css`](../src/styles/navigation.css) |
| `ui.css` | [`src/styles/ui.css`](../src/styles/ui.css) |
| `workspace.css` | [`src/styles/workspace.css`](../src/styles/workspace.css) |
| `activity-drawer.test.ts` | [`tests/activity-drawer.test.ts`](../tests/activity-drawer.test.ts) |
| `activity.test.ts` | [`tests/activity.test.ts`](../tests/activity.test.ts) |
| `archive.test.ts` | [`tests/archive.test.ts`](../tests/archive.test.ts) |
| `cf-ops.test.ts` | [`tests/cf-ops.test.ts`](../tests/cf-ops.test.ts) |
| `cf-setup.test.ts` | [`tests/cf-setup.test.ts`](../tests/cf-setup.test.ts) |
| `claude.test.ts` | [`tests/claude.test.ts`](../tests/claude.test.ts) |
| `cloud.test.ts` | [`tests/cloud.test.ts`](../tests/cloud.test.ts) |
| `contract.test.ts` | [`tests/contract.test.ts`](../tests/contract.test.ts) |
| `core.test.ts` | [`tests/core.test.ts`](../tests/core.test.ts) |
| `dependencies-npm.test.ts` | [`tests/dependencies-npm.test.ts`](../tests/dependencies-npm.test.ts) |
| `dependencies-python.test.ts` | [`tests/dependencies-python.test.ts`](../tests/dependencies-python.test.ts) |
| `desktop-proof.test.ts` | [`tests/desktop-proof.test.ts`](../tests/desktop-proof.test.ts) |
| `failure-class.test.ts` | [`tests/failure-class.test.ts`](../tests/failure-class.test.ts) |
| `file-stats.test.ts` | [`tests/file-stats.test.ts`](../tests/file-stats.test.ts) |
| `git2.test.ts` | [`tests/git2.test.ts`](../tests/git2.test.ts) |
| `graph.test.ts` | [`tests/graph.test.ts`](../tests/graph.test.ts) |
| `guidance.test.ts` | [`tests/guidance.test.ts`](../tests/guidance.test.ts) |
| `import-github.test.ts` | [`tests/import-github.test.ts`](../tests/import-github.test.ts) |
| `local-project.test.ts` | [`tests/local-project.test.ts`](../tests/local-project.test.ts) |
| `map-scale.test.ts` | [`tests/map-scale.test.ts`](../tests/map-scale.test.ts) |
| `mapGraph.test.ts` | [`tests/mapGraph.test.ts`](../tests/mapGraph.test.ts) |
| `navigation.test.ts` | [`tests/navigation.test.ts`](../tests/navigation.test.ts) |
| `nexus-mcp.test.ts` | [`tests/nexus-mcp.test.ts`](../tests/nexus-mcp.test.ts) |
| `node-activity.test.ts` | [`tests/node-activity.test.ts`](../tests/node-activity.test.ts) |
| `npm-recovery.test.ts` | [`tests/npm-recovery.test.ts`](../tests/npm-recovery.test.ts) |
| `performance.test.ts` | [`tests/performance.test.ts`](../tests/performance.test.ts) |
| `planning-status.test.ts` | [`tests/planning-status.test.ts`](../tests/planning-status.test.ts) |
| `project-files.test.ts` | [`tests/project-files.test.ts`](../tests/project-files.test.ts) |
| `projects.test.ts` | [`tests/projects.test.ts`](../tests/projects.test.ts) |
| `publishing.test.ts` | [`tests/publishing.test.ts`](../tests/publishing.test.ts) |
| `recovery.test.ts` | [`tests/recovery.test.ts`](../tests/recovery.test.ts) |
| `remote-bridge.test.ts` | [`tests/remote-bridge.test.ts`](../tests/remote-bridge.test.ts) |
| `roadmap.test.ts` | [`tests/roadmap.test.ts`](../tests/roadmap.test.ts) |
| `store.test.ts` | [`tests/store.test.ts`](../tests/store.test.ts) |
| `sync.test.ts` | [`tests/sync.test.ts`](../tests/sync.test.ts) |
| `team-presets.test.ts` | [`tests/team-presets.test.ts`](../tests/team-presets.test.ts) |
| `ui-prefs.test.ts` | [`tests/ui-prefs.test.ts`](../tests/ui-prefs.test.ts) |
| `verification-advice.test.ts` | [`tests/verification-advice.test.ts`](../tests/verification-advice.test.ts) |
| `verification-api.test.ts` | [`tests/verification-api.test.ts`](../tests/verification-api.test.ts) |
| `verification-detect.test.ts` | [`tests/verification-detect.test.ts`](../tests/verification-detect.test.ts) |
| `verification-gate.test.ts` | [`tests/verification-gate.test.ts`](../tests/verification-gate.test.ts) |
| `visualizer-scope.test.ts` | [`tests/visualizer-scope.test.ts`](../tests/visualizer-scope.test.ts) |
