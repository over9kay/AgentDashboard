# Nexus 3.6 handoff

Updated 22 December 2026. Start here after closing a chat. [README.md](README.md) covers the controls and operating procedures. The current task list and conversations live in Nexus.

## Start here

1. Open [Studio → Nexus](https://stats.liquidbrain.games/nexus) as the owner. Select **This PC** on the paired Windows PC for full control. **Remote** on another device has fewer controls. Click the Nexus logo to show the Studio navigation again.
2. Select the intended project. Check **Agents → Active Runs** and **Review → Attention** before starting or resuming anything. Look at **Project → Memory** for conventions and **Timeline → Roadmap** for proposed work. **Timeline → History** has archived tasks and conversations. A proposal or milestone alone gives no authority to implement it.
3. For this dashboard, use the **AgentDashboard** project. The installed engine runs from the working checkout. Check its branch, working files, worktrees and health before switching branches, rebuilding or restarting it. Read the optional local file `.state-nexus-local.md` in the installation directory for the machine snapshot. That file stays outside Git.
4. Open **Mission Control → Chat** beside **Map** and **Task Board** for coordinator settings, plan cards, task details and history. Chat text alone never starts a plan. Review all planned and retrying tasks, then choose **Map → Run parallel** or **Run in order**. To start a new proposal automatically, enable **Start proposed tasks automatically** before sending the request and confirm the prompt. The project’s merge and publishing settings apply.
5. Chat stays available when workers fill the slots. Ask “Tell the frontend agent to keep the menu visible” or select one or all active workers. Check individual delivery receipts. Codex App Server supports live guidance. Claude and Codex CLI get queued guidance on the same assignment’s next turn before integration.

## Where the last work ended

- The product name is **Nexus**. The private repository and the project selector still say **AgentDashboard**. Existing ORBIT paths, branch names, data files, device registration and Worker bindings support current installations. Keep them compatible.
- The latest recorded Studio build for the dashboard was `825e2f8`. It brought connected visualizer nodes to the mission map. Right-click a thread, the coordinator or empty space and choose **Add visualizer**. Drag its header to move it. **Thread flow** shows recorded relationships, **Run timeline** shows overlapping phases, and **File activity** shows where writes occur. Relationships do not imply that agents exchanged messages. Remote omits private file details.
- Each task shows recent event activity. A quiet worker may still be thinking or waiting. Check its phase and last event before intervening. The coordinator globe responds to activity. The live visualizer exercise used multiple Opus workers and its test tasks and chat were archived.
- The next change fixed a false npm cache rejection in the **Windows engine**. ESLint 10.16.0 includes a `workspaces` field in its published metadata. Nexus now ignores that field on registry packages while continuing to reject project workspaces, links, local references and invalid tarball URLs or digests. The fix covers committed locks and temporary resolution. No dependency or lockfile edit was necessary. The supervised engine was restarted and reconnected to Studio. This change does not require a new Studio bundle.
- A second false alarm affected the coordinator's Node test check. A header comment saying the tests used no subprocess triggered the same refusal as a real import. `verification-detect.ts` now skips only leading JavaScript comments before checking the source. Tests still reject process and browser imports, unterminated headers and comment-only suites. If a candidate is retained after a setup failure, **Retry merge** reruns verification and review on it.
- The final check included seven npm cache tests, the new header regression, a successful type check and **339 passing tests out of 340** in the full suite. Windows could not create a symlink for the one skipped test. Nirodha's 82 packages installed, all seven new tests passed, and Nexus completed independent review, merge and push. The four proposed milestones remain planned. See the local snapshot for details.

## Operating the PC

Run the following in PowerShell from the paired installation folder, `C:\AIProjects\AgentDashboard`. A development clone elsewhere will not automatically connect to Studio.

```powershell
git status --short --branch
git log -5 --oneline
git worktree list
Invoke-RestMethod http://127.0.0.1:4782/health
```

- **If the engine is offline**, use **Start Nexus on this PC** or double-click `Start Dashboard.cmd`. To start it quietly, run `& '.\Start Dashboard.cmd' --no-browser`. Use `--local` for the [loopback dashboard](http://127.0.0.1:4782/). The launcher builds only when `dist/index.html` is missing.
- **If Studio cannot connect**, check the owner's sign-in, the browser's local connection permission, the engine health response and `.state-server.log`. Health `version: 3` denotes the protocol. `remote: true` confirms relay connectivity. It does not confirm the browser's This PC grant. The relay connects from the fixed installation path on port 4782. Keep the port local.
- **Before maintenance**, check that `active`, `imports` and `verifications` are zero and that nothing is queued. The Windows sign-in entry and `orbit-desktop` launch link run `Start Engine.vbs`, which starts `supervisor.mjs` and its `server.mjs` child. The supervisor restarts a stopped child. Avoid launching a second controller or stopping unrelated Node processes.
- **If a run failed**, inspect the latest attempt, its setup log and retained worktree. Fix the cause and resume the existing assignment when possible. A failure during setup can occur before any model sees the task. Recheck the combined tests, independent review, Git result and publish status separately. Archive old exercises instead of erasing evidence.

## What survives a deleted chat

**Automatic backups are configured on the paired Windows PC.** See the [backup and recovery guide](backup/README.md). The scheduled task saves encrypted snapshots to a separate disk and private Cloudflare storage. The portable key and cloud configuration must be kept somewhere safe outside the PC. Git contains only the backup program and instructions. Check the latest successful backup before any recovery work.

**Settings → Backups** shows all restore points and failures. Remote receives read-only metadata. This PC can verify, create and restore snapshots. The supervised engine checks for idle projects and saves a verified safety copy on both destinations before a transactional restore. Windows alerts use the installed `run-hidden.vbs`. Keep that file and the installed `nexus-backup.mjs` in sync with `backup/` when updating. To test on Windows, run `npm test`, `npm run build` and `npm run test:backups`. The browser test uses a disposable database and simulated cloud storage.

Deleting an external chat leaves the checkout and Nexus database in place. A fresh chat should read this file before acting. Within Nexus, use **New conversation** to archive the previous thread. Treat permanent deletion as irreversible.

| Data | Location and recovery |
| --- | --- |
| Source, tests and documentation | Git. Check the actual branch and remote before relying on a revision. |
| Boards, tasks, team settings, memory, history and events | `.state-orbit.sqlite` in the engine working directory. It uses SQLite WAL. Use a SQLite-aware backup while live or fully stop the engine and supervisor before an offline copy. A Git clone alone cannot restore these records. |
| Running or unfinished changes | Git worktrees, normally under `%LOCALAPPDATA%\Orbit\worktrees`. Inspect with `git worktree list` and the run detail before cleanup. A retained tree can contain the only copy of a change. |
| Other local state | `.state-orbit-owner.sqlite` is the single-owner lock. `.state.json` is legacy import data. `.state-sync.json` holds local sync pairs. Browser layout and pins may be specific to the device. |
| Access | Windows protects the paired device credential. Keep `.state*`, credentials, provider sessions, private logs, screenshots and secrets out of commits. Use the existing pairing instructions if the PC or Windows account changes. |

## Development map

| Change | Start with |
| --- | --- |
| Mission control, navigation and visualizers | `main.tsx`, `client.tsx`, `sections.ts`, `Map.tsx`, `MapMenu.tsx`, `NodeActivity.tsx`, `VisualizerDock.tsx`, `VisualizerCharts.tsx`, `activity.ts` |
| Task graph, roadmap, files and history | `graph.ts`, `roadmap.ts`, `ProjectRoadmap.tsx`, `project-files.ts`, `archive.ts`, `store.ts` |
| Chat, plan cards and worker guidance | `main.tsx`, `MissionChat.tsx`, `ConversationFeed.tsx`, `guidance.ts`, `control.ts` |
| Teams, queue, steering and review | `team-presets.ts`, `core.ts`, `control.ts`, `runtime.ts`, `claude.ts`, `Review.tsx` |
| Imports, worktrees, verification and synchronization | `local-project.ts`, `import-github.ts`, `git2.ts`, `verification-detect.ts`, `verification.ts`, `dependencies.ts`, `dependencies-npm.ts`, `dependencies-python.ts`, `sync.ts` |
| Local access, remote relay and assistant connections | `server.mjs`, `desktop.ts`, `remote-bridge.mjs`, `studio.ts`, `Connections.tsx`, `nexus-mcp.ts`, `nexus-stdio.mjs` |
| Releases and health monitoring | `publishing.ts`, `cloud.ts`, `studio-build.mjs`, `orbit-worker.mjs`, `monitor/watch.mjs` |

Coordinator and worker choices are per project. Pinned profiles take priority. A resumed run keeps the team it started with. Claude workers use the signed-in Claude Code installation for file operations. Codex handles command-capable work. Nexus runs configured tests separately. Keep the Windows sandbox enabled.

**Settings → Connections** on This PC controls per-project assistant access. Web clients need an owner OAuth grant. Local clients use the shared local permission. MCP exposes project discovery, limited status, task proposals, approved starts and guidance. A proposal needs **Approve once** for a start. An assistant cannot add an unknown project through MCP. Register the project first using **+ Add project**. Check current access in the app rather than assuming an old chat or CLI registration still works.

## Verification and release

- For engine work use `npm.cmd run check` and `npm.cmd test`. For cache changes also run `node --test dependencies-npm.test.ts`. Work in an isolated checkout when rebuilding might disrupt the owner.
- For the local UI run `npm.cmd run build` then `npm.cmd run test:ui`. For visualizers build both editions with the local build and `node studio-build.mjs --worker`, then run `npm.cmd run test:visualizers`. The desktop integration test `node desktop-smoke.mjs` also uses the adjacent website checkout. Live agent tests spend account quota.
- Verified merging tests the combined candidate and requires independent review. Automatic publishing checks that the configured GitHub branch is still at the merge parent. A local merge can succeed while the push pauses. Inspect branch tips and reconcile without force pushing.
- Local engine changes take effect after a supervised restart. Local UI changes need a new `dist` build. Remote UI changes use the separate `orbit-deploy` branch and Cloudflare Builds. Only recognized test and documentation paths skip that branch. For example, `docs/` and `README.md` qualify, while root `HANDOFF.md` and `AGENTS.md` count as release changes under `publishing.ts`. Other workflows may watch `main` directly.
- The private Studio Worker is `orbit-studio-private`. The owner site in the separate `liquidbrain-start` repository serves the bundle via `ORBIT_UI`. The independent monitoring Worker `orbit-watch-private` owns automatic rollback. Check the actual build, health and monitor settings in **Settings → Deployments**. Never submit a second deployment just because the local app is waiting for status. A cloud restore leaves Git and stored data alone.

## Prompt for a new chat

> Read HANDOFF.md, README.md and the local snapshot if present. Check the current branch, active Nexus runs and latest task evidence. Preserve other work and the existing verification and publication settings. Summarize anything that has changed since the handoff, then work only on my new request.
