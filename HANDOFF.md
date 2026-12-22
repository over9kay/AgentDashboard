# Nexus 3.7 handoff

Updated 22 December 2026. Start here after closing a chat. [README.md](README.md) covers the controls and operating procedures. [docs/FOUNDATIONS.md](docs/FOUNDATIONS.md) covers build, tests, CI, supported runtimes and the proposed folder layout. The current task list and conversations live in Nexus.

## Start here

1. Open [Studio → Nexus](https://stats.liquidbrain.games/nexus) as the owner. Select **This PC** on the paired Windows PC for full control. **Remote** on another device has fewer controls. Click the Nexus logo to show the Studio navigation again.
2. Select the intended project. Check **Agents → Active Runs**, the **Activity** drawer below the map and **Review → Attention** before starting or resuming anything. Look at **Project → Memory** for conventions and **Timeline → Roadmap** for proposed work. **Timeline → History** has archived tasks and conversations. A proposal or milestone alone gives no authority to implement it.
3. For this dashboard, use the **AgentDashboard** project. The installed engine runs from the working checkout. Check its branch, working files, worktrees and health before switching branches, rebuilding or restarting it. Read the optional local file `.state-nexus-local.md` in the installation directory for the machine snapshot. That file stays outside Git.
4. Mission Control has no separate tab row. Use the **Map / Task Board / Chat** switcher in each page's header. **Chat** holds coordinator settings, plan cards, task details and history. Chat text alone never starts a plan, and a message never starts tasks that are already planned. Review all planned and retrying tasks, then choose **Run parallel** or **Run in order** on the map. To start a new proposal automatically, enable **Start proposed tasks automatically** before sending the request and confirm **Send and start**. The project’s merge and publishing settings apply.
5. Chat stays available when workers fill the slots. Ask “Tell the frontend agent to keep the menu visible” or select one or all active workers. Check individual delivery receipts: **Sent**, **Queued**, **Unsupported** or **Failed** with a reason. Codex App Server supports live guidance. Claude and Codex CLI get queued guidance on the same assignment’s next turn before integration.
6. If **Settings → General → Version and compatibility** or a **Version mismatch** notice reports a problem, follow its advice before relying on Remote or local sync features.

## 3.7 architecture additions

- **Header switcher.** `sections.ts` `headerSwitcher()` marks Mission Control as the section without a tab row. `Navigation.tsx` renders `ViewSwitcher` in the map toolbar (`main.tsx` `MapBar`) and the Chat header (`MissionChat.tsx`). `HeadingSwitcher` portals it into the Task Board heading rendered by `client.tsx`. `SectionTabs` still renders the tab row for every other section.
- **Activity drawer.** `ActivityDrawer.tsx` is mounted by `main.tsx` `Workspace`, below `MissionMap` and outside the React Flow viewport. Pure data shaping (summary, rows, filters, row windows, quick actions and stored state) lives in `activity-drawer.ts`. Its **Agents** tab replaces the former map role shelf. Role clicks, the drawer's **Assign** button and role drops on task cards all go through the same `assign` handler, which opens the **Assign agent** dialog. Drawer state is stored per project under `orbit.activity.<project name>` in browser storage.
- **Coordinator All threads node.** `Map.tsx` adds the coordinator's **Add visualizer** item (hint **All threads**). It calls `allThreads()`, which reveals the existing follow-all node or creates one through `VisualizerDock.tsx` `openAll()`. Follow-all nodes have `mode:'all'` and an optional status filter. They are presentation-only and never reach the board or scheduler. `visualizer-scope.ts` resolves which threads are shown or hidden. The map's **Reveal** clears map filters, and the node's **Reveal** clears its own status filter. There is no persistent Add visualizer button. Visualizers open from menus only, and `visualizer-smoke.mjs` asserts that.
- **Density.** `Appearance.tsx` adds **Density** (`compact`, `comfortable`, `spacious`, default `comfortable`). It drives `html[data-density]` and the spacing tokens in `design-system.css`, which `main.tsx` loads before the app styles. Comfortable matches the earlier spacing.
- **UI kit and preferences.** `ui-kit.tsx` provides `Button`, `StatusChip`, `Tooltip`, `StateBlock`, `ConfirmDialog` and `useUndoToast`. `main.tsx` and `MissionChat.tsx` use it. `ui-prefs.ts` reads and writes small browser preferences for `MissionChat.tsx`.
- **Failure classification and bounded recovery.** `failure-class.ts` is pure and classifies a stopped run as `stall`, `provider`, `permission`, `verification`, `interrupted` or `unknown`. It attaches recovery options and a summary redacted by `redactSummary`. `control.ts` records `r.failure` and allows automatic retry or resume only for failed or stalled main runs, within the project's retries and `RECOVERY_LIMIT` (3). Verification and permission failures are never automatic. The owner's auto-repair opt-in is the documented exception, limited by **Maximum retries**. `ActiveRuns.tsx` `FailureNote` shows the kind, summary and options. Only **Inspect the run output** and an available **Resume the preserved attempt** are buttons. Remote receives only the kind and a summary that went through `redactSummary` and `clean`.
- **Model and effort used.** `runtime.ts` (Codex) and `claude.ts` reject a reported model that does not match the request, so the run fails as `provider` with no fallback. A differing effort is logged as a notice, and `control.ts` keeps the requested effort. `ActiveRuns.tsx` `RunModel` and the drawer's run rows show the recorded values and source.
- **Guidance delivery.** `guidance.ts` `deliverGuidance` returns `sent`, `queued`, `unsupported` or `failed` receipts with reasons. `control.ts` marks a queued receipt sent only when the next turn launches, or failed if the run ends first. `ConversationFeed.tsx` renders them under **Guidance**.
- **Capability contract.** `contract.ts` defines a versioned descriptor (contract number, model and effort IDs, feature names) with strict validation that rejects anything able to carry paths or secrets. `store.ts` publishes the engine's descriptor. `remote-bridge.mjs` and `sync.ts` check peers with `peerStatus`. `client.tsx` derives `useCompatibility()`, and `Settings.tsx` `VersionCompatibility` shows it in **Settings → General** on This PC and Remote. Only an incompatible engine shows the hideable `CompatibilityNotice`. An engine without a descriptor is treated as legacy and keeps working.
- **Planning status.** `PlanningStatus.tsx` with `planning-status.ts` shows coordinator planning progress above the map in `main.tsx`. It is empty while idle.
- **Tooling.** `tsconfig.strict.json`, `.github/workflows/ci.yml`, `.editorconfig`, `biome.json`, `.github/dependabot.yml` and `scripts/checks.mjs` are described in [docs/FOUNDATIONS.md](docs/FOUNDATIONS.md). Biome scripts exist in `package.json`, but Biome is not yet a dependency.

## New modules and their owners

Ownership follows the feature area each module belongs to in the proposed layout. Tests sit beside their module and move with it.

| Module | Owner (feature area) | Used by |
| --- | --- | --- |
| `ActivityDrawer.tsx`, `activity-drawer.ts`, `activity-drawer.css`, `activity-drawer.test.ts` | visualizers (map activity) | `main.tsx` mounts the drawer and reuses `boardProfiles`, `buildAgentRows` and `quickAction` |
| `visualizer-scope.ts`, `visualizer-scope.test.ts` | visualizers | `VisualizerDock.tsx`, `Map.tsx` |
| `PlanningStatus.tsx`, `planning-status.ts`, `planning-status.css`, `planning-status.test.ts` | chat | `main.tsx` |
| `ui-kit.tsx`, `design-system.css` | shared | `main.tsx`, `MissionChat.tsx` |
| `ui-prefs.ts`, `ui-prefs.test.ts` | shared | `MissionChat.tsx` |
| `failure-class.ts`, `failure-class.test.ts` | engine | `control.ts`, `remote-bridge.mjs` (`redactSummary`), `claude.test.ts`, `runtime.test.ts` |
| `contract.ts`, `contract.test.ts` | shared (browser and engine) | `client.tsx`, `store.ts`, `remote-bridge.mjs`, `sync.ts` and their tests |

`contract.ts` and `contract.test.ts` were added after snapshot `0e3fda4`, so they are not in the FOUNDATIONS move table. By the layering rule there (modules used by both the browser and the engine go to `src/shared/`), they belong in `src/shared/`. `sync.ts` loads `./contract.ts` with a dynamic import and checks its own file name, so update that import when moving.

## File-ownership conventions

- One task edits only the files in its declared scope. Parallel builders get separate tasks and file scopes. Shared files such as `main.tsx`, `client.tsx` and `control.ts` should change in one task at a time.
- Pure logic lives in a `.ts` module with no React, Node or browser side effects, next to its `.test.ts`. The `.tsx` component that renders it, and its CSS side-effect import, sit beside it (`activity-drawer.ts` and `ActivityDrawer.tsx`, `planning-status.ts` and `PlanningStatus.tsx`).
- A module used by one feature stays with that feature. A module used by more than one feature, or by both the browser and the engine, belongs in shared. Shared code never imports a feature.
- Engine imports keep their `.ts`, `.mjs` or `.js` extension so Node can run them directly. UI imports of `./client` stay without an extension.
- Engine code never returns raw provider diagnostics, paths or secrets to Remote. Use `redactSummary` and the existing remote cleaning.
- `control.test.ts`, `github.test.ts` and `runtime.test.ts` are Nexus check entry points and must stay at the root.

## Pending bulk move to `src/features`

The move into `src/`, `src/shared/` and `src/features/<area>/` is planned but **not done**. The operator runs it as one commit. Follow [docs/FOUNDATIONS.md](docs/FOUNDATIONS.md) sections 2 to 4, which list every file, the new path and everything that must change in the same commit: `tsconfig.strict.json` includes, the `index.html` script path, `ui-smoke.mjs` copy paths, relative imports, `import.meta.dirname` paths and documentation.

- Keep `control.test.ts`, `github.test.ts` and `runtime.test.ts` as real test files at the root, and change only their imports. If one must move, leave a thin root shim and give the moved file a name that does not end in `.test.ts`, or `scripts/checks.mjs` will run it twice.
- Add files created after snapshot `0e3fda4`, including `contract.ts` and `contract.test.ts`, to the operator's final mapping.
- Compare `npm run test:list` before and after the move.
- Until the move lands, all modules stay at the repository root and new files follow the same flat layout.

## Open follow-ups

- **Codex model check.** `runtime.ts` requires the reported model ID to equal the requested one exactly. A server that reports an alias or dated ID would fail every Codex run as `provider`. This has not been checked against a real server.
- **Feed window reset.** In `ConversationFeed.tsx`, the expanded window size can come back after a search is typed and cleared, because the stored scope is compared rather than reset. Reset it whenever the scope changes.
- **Drawer fit padding.** `mapGraph.ts` `fitPadding` adds the drawer height to a plain number (`55+extra`). Confirm how React Flow 13.1 reads plain numbers, or write pixel strings.
- **Map callback cache.** The per-node callback cache in `Map.tsx` keeps entries for deleted tasks. Prune it to current task IDs.
- **Coordinator workload animation.** Its timer lives in `client.tsx` and still needs the hidden-tab treatment the map and node activity received.
- **Missing tests.** Nothing tests the chat **Send and start** confirmation, the milestone-suggestion undo toast, the feed window or the Tools retry boundary. A stall that retries and then stops at the limit is also untested.
- **Previous-attempt note.** On a live run, a failure note from an earlier attempt shows under **Previous attempt**, and its **Inspect the run output** button stays active.
- **Strict type checking.** Make `core.ts`, `performance.ts`, `graph.ts`, `archive.ts`, `claude.ts` and `team-presets.ts` strict-clean, then add `roadmap.ts`, `store.ts` and `projects.ts` to `tsconfig.strict.json`.
- **Biome and CI.** Pin `@biomejs/biome`, then add `npm run lint` and `npm run format:check` to CI once both commands pass on the main branch. The first hosted CI runs, including the Windows-only suites, still need to be confirmed by the operator.

## Where earlier work ended

- The product name is **Nexus**. The private repository and the project selector still say **AgentDashboard**. Existing ORBIT paths, branch names, data files, device registration and Worker bindings support current installations. Keep them compatible.
- Studio build `825e2f8` brought connected visualizer nodes to the mission map. 3.7 keeps them and opens them from menus only.
- A 3.6 fix stopped false npm cache rejections caused by a `workspaces` field in published registry metadata. Nexus still rejects project workspaces, links, local references and invalid tarball URLs or digests. A related fix makes `verification-detect.ts` skip only leading JavaScript comments before checking test sources.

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

| Change | Start with |
| --- | --- |
| Navigation and header switcher | `sections.ts`, `Navigation.tsx`, `main.tsx`, `MissionChat.tsx`, `client.tsx` |
| Mission map, Activity drawer and visualizers | `main.tsx`, `Map.tsx`, `MapMenu.tsx`, `ActivityDrawer.tsx`, `activity-drawer.ts`, `NodeActivity.tsx`, `VisualizerDock.tsx`, `visualizer-scope.ts`, `VisualizerCharts.tsx`, `activity.ts`, `mapGraph.ts` |
| Appearance, density and UI kit | `Appearance.tsx`, `design-system.css`, `ui-kit.tsx`, `ui-prefs.ts` |
| Task graph, roadmap, files and history | `graph.ts`, `roadmap.ts`, `ProjectRoadmap.tsx`, `project-files.ts`, `archive.ts`, `store.ts` |
| Chat, plan cards, planning status and worker guidance | `main.tsx`, `MissionChat.tsx`, `ConversationFeed.tsx`, `PlanningStatus.tsx`, `planning-status.ts`, `guidance.ts`, `control.ts` |
| Teams, queue, steering, failures and review | `team-presets.ts`, `core.ts`, `control.ts`, `failure-class.ts`, `runtime.ts`, `claude.ts`, `ActiveRuns.tsx`, `Review.tsx` |
| Imports, worktrees, verification and synchronization | `local-project.ts`, `import-github.ts`, `git2.ts`, `verification-detect.ts`, `verification.ts`, `dependencies.ts`, `dependencies-npm.ts`, `dependencies-python.ts`, `sync.ts` |
| Local access, remote relay, compatibility and assistant connections | `server.mjs`, `desktop.ts`, `remote-bridge.mjs`, `contract.ts`, `studio.ts`, `Settings.tsx`, `Connections.tsx`, `nexus-mcp.ts`, `nexus-stdio.mjs` |
| Releases and health monitoring | `publishing.ts`, `cloud.ts`, `studio-build.mjs`, `orbit-worker.mjs`, `monitor/watch.mjs` |
| Build, tests and CI | `package.json`, `scripts/checks.mjs`, `tsconfig.json`, `tsconfig.strict.json`, `.github/workflows/ci.yml`, `biome.json`, `docs/FOUNDATIONS.md` |

Coordinator and worker choices are per project. Pinned profiles take priority. A resumed run keeps the team it started with. Claude workers use the signed-in Claude Code installation for file operations. Codex handles command-capable work. Nexus runs configured tests separately. Keep the Windows sandbox enabled.

**Settings → Connections** on This PC controls per-project assistant access. Web clients need an owner OAuth grant. Local clients use the shared local permission. MCP exposes project discovery, limited status, task proposals, approved starts and guidance. A proposal needs **Approve once** for a start. An assistant cannot add an unknown project through MCP. Register the project first using **+ Add project**. Check current access in the app rather than assuming an old chat or CLI registration still works.

## Verification and release

- The configured checks are `npm run check`, `npm test` and `npm run build`. CI runs the same plus the strict subset. See [docs/FOUNDATIONS.md](docs/FOUNDATIONS.md) for discovery, Windows-only suites and runtimes. For cache changes also run `node --test dependencies-npm.test.ts`. Work in an isolated checkout when rebuilding might disrupt the owner.
- For the local UI run `npm run build` then `npm run test:ui`. For chat, the header switcher and the Activity drawer run `npm run test:chat`. For visualizers build both editions with the local build and `node studio-build.mjs --worker`, then run `npm run test:visualizers`. The desktop integration test `node desktop-smoke.mjs` also uses the adjacent website checkout. Live agent tests spend account quota.
- Verified merging tests the combined candidate and requires independent review. Automatic publishing checks that the configured GitHub branch is still at the merge parent. A local merge can succeed while the push pauses. Inspect branch tips and reconcile without force pushing.
- Local engine changes take effect after a supervised restart. Local UI changes need a new `dist` build. Remote UI changes use the separate `orbit-deploy` branch and Cloudflare Builds. Only recognized test and documentation paths skip that branch. For example, `docs/` and `README.md` qualify, while root `HANDOFF.md` and `AGENTS.md` count as release changes under `publishing.ts`. Other workflows may watch `main` directly.
- The private Studio Worker is `orbit-studio-private`. The owner site in the separate `liquidbrain-start` repository serves the bundle via `ORBIT_UI`. The independent monitoring Worker `orbit-watch-private` owns automatic rollback. Check the actual build, health and monitor settings in **Settings → Deployments**. Never submit a second deployment just because the local app is waiting for status. A cloud restore leaves Git and stored data alone.

## Prompt for a new chat

> Read HANDOFF.md, README.md, docs/FOUNDATIONS.md and the local snapshot if present. Check the current branch, active Nexus runs and latest task evidence. Preserve other work and the existing verification and publication settings. Summarize anything that has changed since the handoff, then work only on my new request.
