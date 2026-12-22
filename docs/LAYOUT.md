# Nexus 3.7 development guide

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
| Verification | Unit tests live in `tests/` and alongside standalone tooling. `control.test.ts`, `github.test.ts` and `runtime.test.ts` stay at the root for installed verification policies. `tests/copy-engine.mjs` builds temporary engine fixtures without copying state. |

## Checks

Use Node 26.13.1 or later in the 26.x series on Windows. The lockfile uses npm 11.20.0. Run `npm ci` in a clean checkout, then `npm run verify` for both TypeScript checks, lint, formatting, unit tests and the local build. The strict check covers the modules listed in `tsconfig.strict.json`. Use `npm run test:list` to audit discovery when moving files. Run `node studio-build.mjs --worker` for the private bundle and asset boundaries. CI runs these steps on Windows and skips deployment branches.

Run the browser checks from the same directory after building, with Edge installed. Use `node ui-smoke.mjs`, `node chat-smoke.mjs`, `node visualizer-smoke.mjs`, `node backup-smoke.mjs` and `node deployments-smoke.mjs`. Use `npm run test:scale` for the large map, bounded conversation, task removal and deferred Help recovery checks. For the full This PC and Remote integration, keep a matching `liquidbrain-start` checkout alongside the dashboard and run `node desktop-smoke.mjs`. The Git-only integration test is `node integration.mjs --git-only`. Live agent tests use provider accounts and require an intentional run.

See [HANDOFF.md](../HANDOFF.md) for deployment and recovery. Keep private state, credentials, recovery material, screenshots and logs out of commits.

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
