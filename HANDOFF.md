# Nexus 3.7 handoff

Updated 23 December 2026. Start here after closing a chat. [README.md](README.md) covers the controls and operating procedures. [docs/LAYOUT.md](docs/LAYOUT.md) covers build, tests, CI, supported runtimes and the folder layout. The current task list and conversations live in Nexus.

## Start here

1. Open [Studio → Nexus](https://stats.liquidbrain.games/nexus) as the owner. Select **This PC** on the paired Windows PC for full control. **Remote** on another device has fewer controls. Click the Nexus logo to show the Studio navigation again.
2. Select the intended project. Check **Agents → Active Runs**, the **Activity** drawer below the map and **Review → Attention** before starting or resuming anything. Look at **Project → Memory** for conventions and **Timeline → Roadmap** for proposed work. **Timeline → History** has archived tasks and conversations. A proposal or milestone alone gives no authority to implement it.
3. For this dashboard, use the **AgentDashboard** project. The installed engine runs from the working checkout. Check its branch, working files, worktrees and health before switching branches, rebuilding or restarting it. Read the optional local file `.state-nexus-local.md` in the installation directory for the machine snapshot. That file stays outside Git.
4. Mission Control has no separate tab row. Use the **Map / Task Board / Chat** switcher in each page's header. **Chat** holds coordinator settings, plan cards, task details and history. Chat text alone never starts a plan, and a message never starts tasks that are already planned. Review all planned and retrying tasks, then choose **Run parallel** or **Run in order** on the map. To start a new proposal automatically, enable **Start proposed tasks automatically** before sending the request and confirm **Send and start**. The project’s merge and publishing settings apply.
5. Chat stays available when workers fill the slots. Ask “Tell the frontend agent to keep the menu visible” or select one or all active workers. Check individual delivery receipts: **Sent**, **Queued**, **Unsupported** or **Failed** with a reason. Codex App Server supports live guidance. Claude and Codex CLI get queued guidance on the same assignment’s next turn before integration.
6. If **Settings → General → Version and compatibility** or a **Version mismatch** notice reports a problem, follow its advice before relying on Remote or local sync features.

## 3.7 architecture additions

- **Header switcher.** `src/app/sections.ts` `headerSwitcher()` marks Mission Control as the section without a tab row. `src/app/Navigation.tsx` renders `ViewSwitcher` in the map toolbar (`src/app/main.tsx` `MapBar`) and the Chat header (`src/features/chat/MissionChat.tsx`). `HeadingSwitcher` portals it into the Task Board heading rendered by `src/app/client.tsx`. `SectionTabs` still renders the tab row for every other section.
- **Activity drawer.** `src/features/mission-map/ActivityDrawer.tsx` is mounted by `src/app/main.tsx` `Workspace`, below `MissionMap` and outside the React Flow viewport. Pure data shaping (summary, rows, filters, row windows, quick actions and stored state) lives in `src/features/mission-map/activity-drawer.ts`. Its **Agents** tab replaces the former map role shelf. Role clicks, the drawer's **Assign** button and role drops on task cards all go through the same `assign` handler, which opens the **Assign agent** dialog. Drawer state is stored per project under `orbit.activity.<project name>` in browser storage.
- **Coordinator All threads node.** `src/features/mission-map/Map.tsx` adds the coordinator's **Add visualizer** item (hint **All threads**). It calls `allThreads()`, which reveals the existing follow-all node or creates one through `src/features/visualizers/VisualizerDock.tsx` `openAll()`. Follow-all nodes have `mode:'all'` and an optional status filter. They are presentation-only and never reach the board or scheduler. `src/features/visualizers/visualizer-scope.ts` resolves which threads are shown or hidden. The map's **Reveal** clears map filters, and the node's **Reveal** clears its own status filter. There is no persistent Add visualizer button. Visualizers open from menus only, and `visualizer-smoke.mjs` asserts that.
- **Density.** `src/features/settings/Appearance.tsx` adds **Density** (`compact`, `comfortable`, `spacious`, default `comfortable`). It drives `html[data-density]` and the spacing tokens in `src/styles/design-system.css`, which `src/app/main.tsx` loads before the app styles. Comfortable matches the earlier spacing.
- **UI kit and preferences.** `src/components/ui-kit.tsx` provides `Button`, `StatusChip`, `Tooltip`, `StateBlock`, `ConfirmDialog` and `useUndoToast`. `src/app/main.tsx` and `src/features/chat/MissionChat.tsx` use it. `src/shared/ui-prefs.ts` reads and writes small browser preferences for `src/features/chat/MissionChat.tsx`.
- **Failure classification and bounded recovery.** `engine/coordinator/failure-class.ts` is pure and classifies a stopped run as `stall`, `provider`, `permission`, `verification`, `interrupted` or `unknown`. It attaches recovery options and a summary redacted by `redactSummary`. `engine/coordinator/control.ts` records `r.failure` and allows automatic retry or resume only for failed or stalled main runs, within the project's retries and `RECOVERY_LIMIT` (3). Verification and permission failures are never automatic. The owner's auto-repair opt-in is the documented exception, limited by **Maximum retries**. `src/features/agents/ActiveRuns.tsx` `FailureNote` shows the kind, summary and options. Only **Inspect the run output** and an available **Resume the preserved attempt** are buttons. Remote receives only the kind and a summary that went through `redactSummary` and `clean`.
- **Model and effort used.** `engine/providers/runtime.ts` (Codex) and `engine/providers/claude.ts` reject a reported model that does not match the request, so the run fails as `provider` with no fallback. A differing effort is logged as a notice, and `engine/coordinator/control.ts` keeps the requested effort. `src/features/agents/ActiveRuns.tsx` `RunModel` and the drawer's run rows show the recorded values and source.
- **Guidance delivery.** `engine/coordinator/guidance.ts` `deliverGuidance` returns `sent`, `queued`, `unsupported` or `failed` receipts with reasons. `engine/coordinator/control.ts` marks a queued receipt sent only when the next turn launches, or failed if the run ends first. `src/features/chat/ConversationFeed.tsx` renders them under **Guidance**.
- **Capability contract.** `src/shared/contract.ts` defines a versioned descriptor (contract number, model and effort IDs, feature names) with strict validation that rejects anything able to carry paths or secrets. `engine/workspace/store.ts` publishes the engine's descriptor. `integrations/remote/remote-bridge.mjs` and `sync.ts` check peers with `peerStatus`. `src/app/client.tsx` derives `useCompatibility()`, and `src/features/settings/Settings.tsx` `VersionCompatibility` shows it in **Settings → General** on This PC and Remote. Only an incompatible engine shows the hideable `CompatibilityNotice`. An engine without a descriptor is treated as legacy and keeps working.
- **Planning status.** `src/features/mission-map/PlanningStatus.tsx` with `src/features/mission-map/planning-status.ts` shows coordinator planning progress above the map in `src/app/main.tsx`. It is empty while idle.
- **Tooling.** `tsconfig.json`, `tsconfig.strict.json`, `.github/workflows/ci.yml`, `.editorconfig`, `biome.json`, `.github/dependabot.yml` and `scripts/checks.mjs` are described in [docs/LAYOUT.md](docs/LAYOUT.md). Biome is pinned in the lockfile. CI runs the strict type check, lint with warnings as errors and the formatting check. See [Strict type checking and lint](#strict-type-checking-and-lint).

## New modules and their owners

Feature code stays with its view. Unit tests for these modules live in `tests/`.

| Module | Owner (feature area) | Used by |
| --- | --- | --- |
| `src/features/mission-map/ActivityDrawer.tsx`, `src/features/mission-map/activity-drawer.ts`, `src/features/mission-map/activity-drawer.css`, `tests/activity-drawer.test.ts` | mission map (activity drawer) | `src/app/main.tsx` mounts the drawer and reuses `boardProfiles`, `buildAgentRows` and `quickAction` |
| `src/features/visualizers/visualizer-scope.ts`, `tests/visualizer-scope.test.ts` | visualizers | `src/features/visualizers/VisualizerDock.tsx`, `src/features/mission-map/Map.tsx` |
| `src/features/mission-map/PlanningStatus.tsx`, `src/features/mission-map/planning-status.ts`, `src/features/mission-map/planning-status.css`, `tests/planning-status.test.ts` | mission map | `src/app/main.tsx` |
| `src/components/ui-kit.tsx`, `src/styles/design-system.css` | shared | `src/app/main.tsx`, `src/features/chat/MissionChat.tsx` |
| `src/shared/ui-prefs.ts`, `tests/ui-prefs.test.ts` | shared | `src/features/chat/MissionChat.tsx` |
| `engine/coordinator/failure-class.ts`, `tests/failure-class.test.ts` | engine | `engine/coordinator/control.ts`, `integrations/remote/remote-bridge.mjs` (`redactSummary`), `tests/claude.test.ts`, `runtime.test.ts` |
| `src/shared/contract.ts`, `tests/contract.test.ts` | shared (browser and engine) | `src/app/client.tsx`, `engine/workspace/store.ts`, `integrations/remote/remote-bridge.mjs`, `sync.ts` and their tests |

Keep the shared descriptor in `src/shared/contract.ts` synchronized with both transports. The standalone `sync.ts` entry point loads this contract dynamically.

## File-ownership conventions

- One task edits only the files in its declared scope. Parallel builders get separate tasks and file scopes. Shared files such as `src/app/main.tsx`, `src/app/client.tsx` and `engine/coordinator/control.ts` should change in one task at a time.
- Pure logic lives in a `.ts` module with no React, Node or browser side effects, with a corresponding test in `tests/`. The `.tsx` component that renders it, and its CSS side-effect import, sit beside it (`src/features/mission-map/activity-drawer.ts` and `src/features/mission-map/ActivityDrawer.tsx`, `src/features/mission-map/planning-status.ts` and `src/features/mission-map/PlanningStatus.tsx`).
- A module used by one feature stays with that feature. A module used by more than one feature, or by both the browser and the engine, belongs in shared. Shared code never imports a feature.
- Engine imports keep their `.ts`, `.mjs` or `.js` extension so Node can run them directly. The bundler resolves extensionless UI imports.
- Engine code never returns raw provider diagnostics, paths or secrets to Remote. Use `redactSummary` and the existing remote cleaning.
- `control.test.ts`, `github.test.ts` and `runtime.test.ts` are Nexus check entry points and must stay at the root.

## Strict type checking and lint

The whole codebase is held to one standard. [docs/LAYOUT.md](docs/LAYOUT.md#type-checking-and-lint) has the rules and the [checks to run before handing work over](docs/LAYOUT.md#before-handing-work-over).

- **Scope.** `tsconfig.json` applies `strict` with `checkJs` to every project TS, TSX, JS and MJS file at the root and under `src/`, `engine/`, `integrations/`, `tests/`, `scripts/`, `backup/` and `monitor/`. That includes scripts, tests, test harnesses, smokes and the Worker files. `tsconfig.strict.json` only extends it, so `npm run check` and `npm run check:strict` cover the same set. Change compiler options, `include` and `exclude` in `tsconfig.json` only.
- **Lint.** `npm run lint` passes `--error-on-warnings` to Biome, so the standard is zero errors and zero warnings. `biome.json` covers the same folders.
- **No suppressions.** Fix each diagnostic at its cause. Suppression comments, `as any`, broad assertions, new excludes and relaxed settings are not accepted as a way to pass. A diagnostic that cannot be fixed soundly within a task's scope is reported as a blocker instead.
- **Conventions.** JS and MJS files keep their extensions and are typed with precise JSDoc. Untrusted input is `unknown` until validated. Ambient declarations cover only what the type check cannot compile: `tests/website-fixtures.d.ts` for the website modules that `desktop-smoke.mjs` loads, `monitor/cloudflare.d.ts` for the `cloudflare:workers` import in `monitor/worker.mjs` and `src/shared/studio-assets.d.ts` for the generated Studio bundle.
- **Existing checkouts.** If the strict check reports TS7053 where `orbit-worker.mjs`, `backup-smoke.mjs` or `chat-smoke.mjs` index `assets` from a previously generated `.state-cloud/orbit-bundle.js`, run `node studio-build.mjs --worker` once to refresh the bundle's generated type annotations, then rerun `npm run check`. Do not edit the generated bundle. Clean checkouts do not need this step.
- **History (superseded).** The earlier staged approach left `tsconfig.json` at `strict: false` without `checkJs` and ran a separate strict check over the modules listed in `tsconfig.strict.json`, adding modules one at a time. Its last recorded step was to make `engine/coordinator/core.ts`, `engine/system/performance.ts`, `engine/workspace/graph.ts`, `engine/workspace/archive.ts`, `engine/providers/claude.ts` and `engine/coordinator/team-presets.ts` strict-clean, then add `engine/workspace/roadmap.ts`, `engine/workspace/store.ts` and `engine/workspace/projects.ts` to `tsconfig.strict.json`. Repository-wide enforcement replaced that plan. Those files are already in the strict project, and `tsconfig.strict.json` has no include list. Section 5 of [docs/FOUNDATIONS.md](docs/FOUNDATIONS.md) keeps the full record.

## Source layout

The [3.7 layout guide](docs/LAYOUT.md) maps each moved file and lists the release checks. Keep smoke-test fixture copies aligned with the actual installation using `tests/copy-engine.mjs`. Compare `npm run test:list` before and after future moves.

## Open follow-ups

- **Codex model check.** `engine/providers/runtime.ts` requires the reported model ID to equal the requested one exactly. A server that reports an alias or dated ID would fail every Codex run as `provider`. This has not been checked against a real server.
- **More browser coverage.** Add a focused test for the milestone-suggestion undo toast and the Tools retry boundary. `npm run test:scale` covers the feed window, large graphs and Help recovery. `node chat-smoke.mjs` covers keyboard confirmation.
- **Previous-attempt note.** On a live run, a failure note from an earlier attempt shows under **Previous attempt**, and its **Inspect the run output** button stays active.
- **Strict project follow-ups.** These were found by reading the configuration, not by running the tools. The earlier subset plan that used to be listed here is superseded and recorded under [Strict type checking and lint](#strict-type-checking-and-lint).
  - **Declaration files are checked.** `npm run check` and `npm run check:strict` each run `tsconfig.declarations.json` after the main project. It extends `tsconfig.json` with only `skipLibCheck: false` and `include: ["**/*.d.ts"]`, so errors inside the project's own `.d.ts` files are reported. `tsconfig.json` keeps `skipLibCheck: true` for third-party declarations, because `false` there reports TS2536 inside `node_modules/elkjs/lib/elk-api.d.ts`.
  - **Worker types are pinned.** `@cloudflare/workers-types`, used by `monitor/cloudflare.d.ts` and the JSDoc types in `monitor/worker.mjs`, is an exact devDependency in `package.json`, so the type check does not depend on `wrangler` or `miniflare` installing it.
  - **CI checks the generated bundle.** CI runs `npm run check` before and again after `node studio-build.mjs --worker`, so the generated `.state-cloud/orbit-bundle.js` is type-checked through its importers in CI too, as in a local checkout that has the bundle.
  - `biome.json` sets `noExplicitAny` to `off`, and older TypeScript still contains explicit `any` annotations and `as any` casts. Examples are in `engine/coordinator/control.ts`, `engine/coordinator/core.ts`, `engine/coordinator/team-presets.ts`, `src/app/client.tsx`, `sync.ts` and several tests. The current settings do not flag them. Replace them, then decide whether to enable the rule.

## Where earlier work ended

- The product name is **Nexus**. The private repository and the project selector still say **AgentDashboard**. Existing ORBIT paths, branch names, data files, device registration and Worker bindings support current installations. Keep them compatible.
- Studio build `825e2f8` brought connected visualizer nodes to the mission map. 3.7 keeps them and opens them from menus only.
- A 3.6 fix stopped false npm cache rejections caused by a `workspaces` field in published registry metadata. Nexus still rejects project workspaces, links, local references and invalid tarball URLs or digests. A related fix makes `engine/verification/verification-detect.ts` skip only leading JavaScript comments before checking test sources.

## Operating the PC

Run the following in PowerShell from the paired installation folder. A development clone elsewhere will not automatically connect to Studio.

```powershell
git status --short --branch
git log -5 --oneline
git worktree list
Invoke-RestMethod http://127.0.0.1:4782/health
```

- **If the engine is offline**, use **Start Nexus on this PC** or double-click `Start Dashboard.cmd`. To start it quietly, run `& '.\Start Dashboard.cmd' --no-browser`. Use `--local` for the [loopback dashboard](http://127.0.0.1:4782/). The launcher builds only when `dist/index.html` is missing.
- **If Studio cannot connect**, check the owner's sign-in, the browser's local connection permission, the engine health response and `.state-server.log`. Health `version: 3` denotes the protocol. `remote: true` confirms relay connectivity. It does not confirm the browser's This PC grant. The relay connects from the fixed installation path on port 4782. Keep the port local.
- **Before maintenance**, check that `active`, `imports` and `verifications` are zero and that nothing is queued. The Windows sign-in entry and `orbit-desktop` launch link run `Start Engine.vbs`, which starts `supervisor.mjs` and its `server.mjs` child. The supervisor restarts a stopped child. Avoid launching a second controller or stopping unrelated Node processes.
- **If a run failed**, read its failure kind and recovery options in **Agents → Active Runs**, then inspect the latest attempt, its setup log and retained worktree. Fix the cause and resume the existing assignment when possible. A failure during setup can occur before any model sees the task. Recheck the combined tests, independent review, Git result and publish status separately. Archive old exercises instead of erasing evidence.

## What survives a deleted chat

**Automatic backups are configured on the paired Windows PC.** See the [backup and recovery guide](backup/README.md). The scheduled task saves encrypted snapshots to a separate disk and private Cloudflare storage. The portable key and cloud configuration must be kept somewhere safe outside the PC. Git contains only the backup program and instructions. Check the latest successful backup before any recovery work.

**Settings → Backups** shows all restore points and failures. Remote receives read-only metadata. This PC can verify, create and restore snapshots. The supervised engine checks for idle projects and saves a verified safety copy on both destinations before a transactional restore. Windows alerts use the installed `run-hidden.vbs`. Keep that file and the installed `nexus-backup.mjs` in sync with `backup/` when updating. To test on Windows, run `npm test`, `npm run build` and `npm run test:backups`. The browser test uses a disposable database and simulated cloud storage.

Deleting an external chat leaves the checkout and Nexus database in place. A fresh chat should read this file before acting. Within Nexus, use **New conversation** to archive the previous thread. Treat permanent deletion as irreversible.

| Data | Location and recovery |
| --- | --- |
| Source, tests and documentation | Git. Check the actual branch and remote before relying on a revision. |
| Boards, tasks, team settings, memory, history and events | `.state-orbit.sqlite` in the engine working directory. It uses SQLite WAL. Use a SQLite-aware backup while live or fully stop the engine and supervisor before an offline copy. A Git clone alone cannot restore these records. |
| Running or unfinished changes | Git worktrees, normally under `%LOCALAPPDATA%\Orbit\worktrees`. Inspect with `git worktree list` and the run detail before cleanup. A retained tree can contain the only copy of a change. |
| Other local state | `.state-orbit-owner.sqlite` is the single-owner lock. `.state.json` is legacy import data. `.state-sync.json` holds local sync pairs. Browser layout, Activity drawer state, density and pins may be specific to the device. |
| Access | Windows protects the paired device credential. Keep `.state*`, credentials, provider sessions, private logs, screenshots and secrets out of commits. Use the existing pairing instructions if the PC or Windows account changes. |

## Development map

See [the 3.7 source layout and release checks](docs/LAYOUT.md) before moving entry points or changing test discovery.

| Change | Start with |
| --- | --- |
| Navigation and header switcher | `src/app/sections.ts`, `src/app/Navigation.tsx`, `src/app/main.tsx`, `src/features/chat/MissionChat.tsx`, `src/app/client.tsx` |
| Mission map, Activity drawer and visualizers | `src/app/main.tsx`, `src/features/mission-map/Map.tsx`, `src/features/mission-map/MapMenu.tsx`, `src/features/mission-map/ActivityDrawer.tsx`, `src/features/mission-map/activity-drawer.ts`, `src/features/mission-map/NodeActivity.tsx`, `src/features/visualizers/VisualizerDock.tsx`, `src/features/visualizers/visualizer-scope.ts`, `src/features/visualizers/VisualizerCharts.tsx`, `src/features/visualizers/activity.ts`, `src/features/mission-map/mapGraph.ts` |
| Appearance, density and UI kit | `src/features/settings/Appearance.tsx`, `src/styles/design-system.css`, `src/components/ui-kit.tsx`, `src/shared/ui-prefs.ts` |
| Task graph, roadmap, files and history | `engine/workspace/graph.ts`, `engine/workspace/roadmap.ts`, `src/features/timeline/ProjectRoadmap.tsx`, `engine/workspace/project-files.ts`, `engine/workspace/archive.ts`, `engine/workspace/store.ts` |
| Chat, plan cards, planning status and worker guidance | `src/app/main.tsx`, `src/features/chat/MissionChat.tsx`, `src/features/chat/ConversationFeed.tsx`, `src/features/mission-map/PlanningStatus.tsx`, `src/features/mission-map/planning-status.ts`, `engine/coordinator/guidance.ts`, `engine/coordinator/control.ts` |
| Teams, queue, steering, failures and review | `engine/coordinator/team-presets.ts`, `engine/coordinator/core.ts`, `engine/coordinator/control.ts`, `engine/coordinator/failure-class.ts`, `engine/providers/runtime.ts`, `engine/providers/claude.ts`, `src/features/agents/ActiveRuns.tsx`, `src/features/review/Review.tsx` |
| Imports, worktrees, verification and synchronization | `engine/workspace/local-project.ts`, `integrations/github/import-github.ts`, `engine/git/git2.ts`, `engine/verification/verification-detect.ts`, `engine/verification/verification.ts`, `engine/verification/dependencies.ts`, `engine/verification/dependencies-npm.ts`, `engine/verification/dependencies-python.ts`, `sync.ts` |
| Local access, remote relay, compatibility and assistant connections | `server.mjs`, `integrations/remote/desktop.ts`, `integrations/remote/remote-bridge.mjs`, `src/shared/contract.ts`, `integrations/remote/studio.ts`, `src/features/settings/Settings.tsx`, `src/features/settings/Connections.tsx`, `integrations/remote/nexus-mcp.ts`, `nexus-stdio.mjs` |
| Releases and health monitoring | `engine/git/publishing.ts`, `integrations/cloudflare/cloud.ts`, `studio-build.mjs`, `orbit-worker.mjs`, `monitor/watch.mjs` |
| Build, tests and CI | `package.json`, `scripts/checks.mjs`, `tsconfig.json`, `tsconfig.strict.json`, `.github/workflows/ci.yml`, `biome.json`, `docs/LAYOUT.md` |

Coordinator and worker choices are per project. Pinned profiles take priority. A resumed run keeps the team it started with. Claude workers use the signed-in Claude Code installation for file operations. Codex handles command-capable work. Nexus runs configured tests separately. Keep the Windows sandbox enabled.

**Settings → Connections** on This PC controls per-project assistant access. Web clients need an owner OAuth grant. Local clients use the shared local permission. MCP exposes project discovery, limited status, task proposals, approved starts and guidance. A proposal needs **Approve once** for a start. An assistant cannot add an unknown project through MCP. Register the project first using **+ Add project**. Check current access in the app rather than assuming an old chat or CLI registration still works.

## Verification and release

- Run `npm ci`, `npm run verify` and `node studio-build.mjs --worker` in a clean checkout. `npm run verify` runs the strict type check, lint with warnings as errors, the formatting check, unit tests and the local build. See [docs/LAYOUT.md](docs/LAYOUT.md) for the strict type check, runtime, discovery and the checks to run before handing work over. Check the browser suites separately. For cache changes run `node --test tests/dependencies-npm.test.ts`.
- For the local UI run `npm run build` then `npm run test:ui`. For chat, the header switcher and the Activity drawer run `npm run test:chat`. For visualizers build both editions with the local build and `node studio-build.mjs --worker`, then run `npm run test:visualizers`. The desktop integration test `node desktop-smoke.mjs` also uses the adjacent website checkout. Live agent tests spend account quota.
- Verified merging tests the combined candidate and requires independent review. Automatic publishing checks that the configured GitHub branch is still at the merge parent. A local merge can succeed while the push pauses. Inspect branch tips and reconcile without force pushing.
- Local engine changes take effect after a supervised restart. Local UI changes need a new `dist` build. Remote UI changes use the separate `orbit-deploy` branch and Cloudflare Builds. Only recognized test and documentation paths skip that branch. For example, `docs/` and `README.md` qualify, while root `HANDOFF.md` and `AGENTS.md` count as release changes under `engine/git/publishing.ts`. Other workflows may watch `main` directly.
- The private Studio Worker is `orbit-studio-private`. The owner site in the separate `liquidbrain-start` repository serves the bundle via `ORBIT_UI`. The independent monitoring Worker `orbit-watch-private` owns automatic rollback. Check the actual build, health and monitor settings in **Settings → Deployments**. Never submit a second deployment just because the local app is waiting for status. A cloud restore leaves Git and stored data alone.

## Prompt for a new chat

> Read HANDOFF.md, README.md, docs/LAYOUT.md and the local snapshot if present. Check the current branch, active Nexus runs and latest task evidence. Preserve other work and the existing verification and publication settings. Summarize anything that has changed since the handoff, then work only on my new request.
