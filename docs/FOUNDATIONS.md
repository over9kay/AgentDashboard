# Nexus 3.7 foundations, pre-migration snapshot

> Historical review. For the shipped folder layout, runtime, commands and complete move list, use [LAYOUT.md](LAYOUT.md). Paths and proposed checks below refer only to the staged snapshot, except the blocks marked **Current configuration** or **Current workflow**.
>
> **Superseded: the staged type-check and lint setup.** This review records a strict subset in `tsconfig.strict.json`, `strict: false`, JS and MJS files that were not type-checked, and lint and formatting outside CI. All of that is historical. Repository-wide enforcement replaced it: strict TypeScript with `checkJs` covers every project TS, TSX, JS and MJS file, `npm run check` and `npm run check:strict` cover that same set, and lint fails on any warning. Sections 1, 5, 7 and 8 open with the current configuration. The current rules and the checks to run are in [LAYOUT.md](LAYOUT.md#type-checking-and-lint).

This document describes how AgentDashboard builds, type checks and tests. It also proposes a folder layout for a later bulk move run by the operator. Items marked **to confirm by operator** are inferences that nobody has run or checked yet.

This change adds `tsconfig.strict.json`, `.github/workflows/ci.yml` and `.editorconfig`. The author could not run any command, so **no check, test, build or CI run has been executed for this change**.

### Sources

Everything in this document, except the blocks marked **Current configuration** or **Current workflow**, describes **staged snapshot `0e3fda4` on `codex/nexus-3.7`**, recorded 2026-12-22. It combines two sources:

- **Read by the author:** files read directly from the retained worktree, which predates 3.7 (baseline `f6e7ce2`). The 153 baseline rows of the move table, the baseline import graph and the code-level findings come from this.
- **Confirmed by the operator for `0e3fda4`:** facts from the independent review of that snapshot, which the operator confirmed. They cover `scripts/checks.mjs`, `package.json` (scripts, `engines`), `tsconfig.json` (`include`, `exclude`), `biome.json` (file includes, indent width, line width), `.github/dependabot.yml`, the 16 root files added since the baseline, and their import edges. These files are not present in the retained worktree, so the author did not re-read them; they are marked **confirmed by the operator** below. Where the two sources disagree, the operator-confirmed snapshot wins.

Paths added after `0e3fda4` are not in this document. The operator adds them in a separate final mapping.

## 1. Entry points (snapshot 0e3fda4)

### Scripts (`package.json`)

| Script | Command | What it does |
| --- | --- | --- |
| `check` | `tsc --noEmit` | Type checks with `tsconfig.json`. |
| `test` | `node scripts/checks.mjs` | Unit tests. See discovery below. |
| `test:list` | `node scripts/checks.mjs --list` | Lists the discovered test files without running them. |
| `build` | `vite build` (`package.json:6`) | Local UI build into `dist/`, which `server.mjs` serves. |
| `verify` | see `package.json:18` | Project verify script. Not used by `ci.yml`. |
| `lint` | Biome | Lint. |
| `format` / `format:check` | Biome | Formats the code, or checks formatting without writing. |
| `start` | `node server.mjs` | Engine and local UI server on `127.0.0.1:4782`. |
| `test:backups`, `test:ui`, `test:chat`, `test:visualizers` | `*-smoke.mjs` (some after `studio-build.mjs --worker`) | Browser smoke tests. These are not part of `npm test`. |
| `test:live` / `test:workflow` | `node integration.mjs [--workflow]` | Live agent tests. These spend account quota. |
| `remote` | `node remote.mjs` | SSH tunnel helper for a second machine. |

All script rows are **confirmed by the operator**. `package.json:23-25` declares `engines.node: ^26.13.1`. The operator will pin `@biomejs/biome` at `2.6.11`. The exact Biome and `verify` arguments are in `package.json`.

**Current configuration.** The current `package.json` also has `check:strict` (`tsc --noEmit -p tsconfig.strict.json`), which checks the same project as `check`, and its `lint` script is `biome lint --error-on-warnings`. See sections 5 and 7.

### Type checking

**Current configuration.** `tsconfig.json` sets `strict: true`, `allowJs: true` and `checkJs: true`. Its `include` covers `.ts`, `.tsx`, `.mjs` and `.js` files at the root and under `src/`, `engine/`, `integrations/`, `tests/`, `scripts/`, `backup/` and `monitor/`. `tsconfig.strict.json` only extends `tsconfig.json`, so `npm run check` and `npm run check:strict` check the same files with the same options. See section 5.

**Snapshot `0e3fda4` (historical, superseded by the configuration above):**

- In the baseline, `tsconfig.json` sets `target: ES2024`, `module: ESNext`, `moduleResolution: bundler`, `jsx: react-jsx`, `strict: false`, `allowJs: true`, `checkJs: false`, `allowImportingTsExtensions: true`, `noEmit: true`, `skipLibCheck: true`, `esModuleInterop: true` and `types: ["node", "vite/client"]`.
- In snapshot `0e3fda4`, `include` covers (**confirmed by the operator**, `tsconfig.json:8-11`):
  - root `*.ts` and `*.tsx` files
  - every `.ts` and `.tsx` file under `src/`, `engine/`, `integrations/` and `tests/`
  - `.ts` files under `scripts/`

  The `exclude` list (`tsconfig.json:11`) does not match `src/features/*` or `src/shared` (**confirmed by the operator**).
- `monitor/` and `backup/` contain only `.mjs` files. Because `checkJs` is `false`, type errors in them are not reported. *Superseded: `checkJs` is now `true`, and both folders are in the type check.*
- The compiler is `typescript` 7.1.2. Its executable comes from a platform package such as `@typescript/typescript-win32-x64`.
- New in this change: `tsconfig.strict.json` (see section 5).

### Test discovery

- `npm test` runs `node scripts/checks.mjs` (**confirmed by the operator**, `scripts/checks.mjs:27`). The script collects `*.test.ts` and `*.test.mjs` files from:
  - the repository root
  - recursively, from `backup/`, `monitor/`, `scripts/`, `src/`, `engine/`, `integrations/` and `tests/`

  It then runs them with Node's test runner. `npm run test:list` (`--list`) prints the discovered set, which makes it a cheap way to check discovery before and after the move.
- TypeScript tests run directly in Node with no loader flag and no build step. The test runner therefore depends on Node's built-in type stripping.
- `*-smoke.mjs`, `integration.mjs`, `sandbox-test.mjs` and `desktop-proof.mjs` do not match `*.test.*`, so they are never discovered.
- Some suites are skipped unless `process.platform === 'win32'` (baseline):
  - Whole files: `git2.test.ts`, `import-github.test.ts`, `dependencies-npm.test.ts`, `npm-recovery.test.ts` and `backup/launcher.test.mjs`.
  - Individual tests in `verification-advice.test.ts` and `verification-gate.test.ts`.
  - The Python 3.12 test in `dependencies-python.test.ts`. It also needs Python at `%LOCALAPPDATA%\Programs\Python\Python312`.
  - The symlink test in `file-stats.test.ts` skips itself when the account cannot create links.

### Build

- `vite build` has no `vite.config.*`. Vite therefore uses the root `index.html` as its entry. That file loads `<script type="module" src="/main.tsx">`. Output goes to `dist/`.
- `studio-build.mjs` runs Vite programmatically with these settings:
  - `root: import.meta.dirname`
  - `mode: 'studio'`
  - `base: '/orbit/'`
  - `publicDir: false`
  - no source maps

  It writes gzip+base64 assets to `orbit-bundle.js`. Output goes to `../liquidbrain-start` by default, or to `.state-cloud/` with `--worker`. With `--worker` it then imports `./orbit-worker.mjs` to check the bundle.
- `wrangler.jsonc` deploys `orbit-worker.mjs`. `monitor/wrangler.jsonc` deploys `monitor/worker.mjs`.

### Runtime entry points

- `Start Engine.vbs` starts `supervisor.mjs`.
- `supervisor.mjs` spawns `server.mjs` with `cwd` set to its own folder.
- `server.mjs` imports `store.ts`, `control.ts`, `remote-bridge.mjs`, `desktop-proof.mjs`, `sync.ts` and `nexus-mcp.ts`. On the installed PC it also loads `backup/dashboard.mjs`.
- `store.ts` publishes `import.meta.dirname + '/nexus-stdio.mjs'` as the local MCP command path.
- `backup/restore.mjs` imports `../store.ts`. `monitor/studio-smoke.mjs` imports `../orbit-worker.mjs`.

## 2. Root test entry files that must stay

`control.test.ts`, `github.test.ts` and `runtime.test.ts` must stay root entry files. Nexus verified checks call them by these root paths. That configuration lives in Nexus, not in this repository. The checks run inside the sandbox, which rules out some tests. [HANDOFF.md](../HANDOFF.md#file-ownership-conventions) says which.

**Recommended:** keep all three as real test files at the root, and change only their imports so they point at the moved modules.

If one of them must move anyway, leave a thin shim at the root, for example `import './src/features/engine/control.suite.ts'`. Give the moved file a name that does **not** end in `.test.ts` or `.test.mjs`. `scripts/checks.mjs` scans `src/` recursively, so a moved `*.test.ts` would run once through the shim and again on its own.

## 3. Proposed layout

### Layering

- **`src/`** is the composition root. It holds `main.tsx`, `client.tsx` and the global styles.
  - `client.tsx` is both the API client and the app shell. Nearly every UI file imports it.
  - Until a follow-up splits the API hooks into `src/shared/`, `src/client.tsx` stays the one module that features import upward.
- **`src/shared/`** holds modules used by more than one feature, or by both the browser and the engine:
  - `chat-request.ts`, `guidance.ts`, `cloud-types.ts`, `mapGraph.ts` and `task-ink.ts`
  - the navigation shell
  - the new UI kit and preferences

  Nothing in shared imports a feature.
- **`src/features/engine/`** holds every Node-side module reachable from `control.ts` and `store.ts`. `control.ts` imports almost all of them. Splitting them by UI feature instead would create folder-level cycles, for example `core.ts`↔`team-presets.ts` and `control.ts`↔`graph.ts`.
  - Snapshot `0e3fda4` already has a top-level `engine/` folder. It is a separate location, and this proposal does not change it. The operator decides whether to merge `src/features/engine/` into `engine/` at migration time. Both are already covered by the test and type-check discovery.
- **`src/features/remote/`** depends on engine. Engine does not import remote.
- **UI features** (`map`, `visualizers`, `chat`, `review`, `settings`, `backup`) import `src/client.tsx`, `src/shared/` and their own files. `Map.tsx` also imports from `visualizers`.
- **Stays at root:**
  - process entry points
  - files whose paths are configured outside the code
  - the three Nexus test entry files
  - smoke and integration scripts that `package.json` calls by name
- **Unchanged directories:** `backup/`, `monitor/`, `scripts/`, `engine/`, `integrations/` and `tests/` keep their paths. Installed backup and monitor files are provisioned from `backup/` and `monitor/`.

### Move table: Staged snapshot 0e3fda4 on codex/nexus-3.7

Inventory of every root source file (`*.ts`, `*.tsx`, `*.mjs`, `*.js`, `*.css`) in staged snapshot `0e3fda4` on `codex/nexus-3.7`, recorded 2026-12-22. Each file appears exactly once. If the new path equals the old path, the file stays.

Counts: **169 files**: 33 `.tsx`, 92 `.ts`, 17 `.mjs`, 1 `.js` and 26 `.css`.

- **153 baseline files** (30 `.tsx`, 82 `.ts`, 17 `.mjs`, 1 `.js`, 23 `.css`), read in the retained worktree.
- **16 files added since the baseline**, marked †, **confirmed by the operator** for `0e3fda4`: 3 `.tsx`, 10 `.ts` (5 modules and their 5 tests) and 3 `.css`. Every † file exists in the snapshot; none is assumed.

To reproduce the inventory, list the snapshot root non-recursively and filter by extension, for example `git ls-tree --name-only 0e3fda4 | Select-String '\.(tsx?|mjs|js|css)$'`. The author could not run this command. Files added after `0e3fda4` are not listed; the operator adds them in the separate final mapping and compares `npm run test:list` before and after the move.

| Old path | New path |
| --- | --- |
| **Stays at root** | |
| `server.mjs` | `server.mjs` |
| `supervisor.mjs` | `supervisor.mjs` |
| `nexus-stdio.mjs` | `nexus-stdio.mjs` |
| `orbit-worker.mjs` | `orbit-worker.mjs` |
| `studio-build.mjs` | `studio-build.mjs` |
| `remote.mjs` | `remote.mjs` |
| `control.test.ts` | `control.test.ts` |
| `github.test.ts` | `github.test.ts` |
| `runtime.test.ts` | `runtime.test.ts` |
| `backup-smoke.mjs` | `backup-smoke.mjs` |
| `chat-smoke.mjs` | `chat-smoke.mjs` |
| `deployments-smoke.mjs` | `deployments-smoke.mjs` |
| `desktop-smoke.mjs` | `desktop-smoke.mjs` |
| `ui-smoke.mjs` | `ui-smoke.mjs` |
| `visualizer-smoke.mjs` | `visualizer-smoke.mjs` |
| `integration.mjs` | `integration.mjs` |
| `sandbox-test.mjs` | `sandbox-test.mjs` |
| **Composition root** | |
| `main.tsx` | `src/main.tsx` |
| `client.tsx` | `src/client.tsx` |
| `ui.css` | `src/ui.css` |
| `workspace.css` | `src/workspace.css` |
| `extras.css` | `src/extras.css` |
| **Shared** | |
| `Appearance.tsx` | `src/shared/Appearance.tsx` |
| `appearance.css` | `src/shared/appearance.css` |
| `Globe.tsx` | `src/shared/Globe.tsx` |
| `Navigation.tsx` | `src/shared/Navigation.tsx` |
| `navigation.css` | `src/shared/navigation.css` |
| `navigation.test.ts` | `src/shared/navigation.test.ts` |
| `sections.ts` | `src/shared/sections.ts` |
| `Tools.tsx` | `src/shared/Tools.tsx` |
| `Tutorial.tsx` | `src/shared/Tutorial.tsx` |
| `tutorial.css` | `src/shared/tutorial.css` |
| `MonitorStrip.tsx` | `src/shared/MonitorStrip.tsx` |
| `studio.ts` | `src/shared/studio.ts` |
| `desktop.ts` | `src/shared/desktop.ts` |
| `task-ink.ts` | `src/shared/task-ink.ts` |
| `mapGraph.ts` | `src/shared/mapGraph.ts` |
| `mapGraph.test.ts` | `src/shared/mapGraph.test.ts` |
| `chat-request.ts` | `src/shared/chat-request.ts` |
| `guidance.ts` | `src/shared/guidance.ts` |
| `guidance.test.ts` | `src/shared/guidance.test.ts` |
| `cloud-types.ts` | `src/shared/cloud-types.ts` |
| `ui-kit.tsx` † | `src/shared/ui-kit.tsx` |
| `design-system.css` † | `src/shared/design-system.css` |
| `ui-prefs.ts` † | `src/shared/ui-prefs.ts` |
| `ui-prefs.test.ts` † | `src/shared/ui-prefs.test.ts` |
| **map** | |
| `Map.tsx` | `src/features/map/Map.tsx` |
| `MapMenu.tsx` | `src/features/map/MapMenu.tsx` |
| `map.css` | `src/features/map/map.css` |
| `task-card.css` | `src/features/map/task-card.css` |
| **visualizers** | |
| `VisualizerDock.tsx` | `src/features/visualizers/VisualizerDock.tsx` |
| `visualizer-dock.css` | `src/features/visualizers/visualizer-dock.css` |
| `VisualizerCharts.tsx` | `src/features/visualizers/VisualizerCharts.tsx` |
| `visualizer-charts.css` | `src/features/visualizers/visualizer-charts.css` |
| `NodeActivity.tsx` | `src/features/visualizers/NodeActivity.tsx` |
| `node-activity.css` | `src/features/visualizers/node-activity.css` |
| `node-activity.ts` | `src/features/visualizers/node-activity.ts` |
| `node-activity.test.ts` | `src/features/visualizers/node-activity.test.ts` |
| `activity.ts` | `src/features/visualizers/activity.ts` |
| `activity.test.ts` | `src/features/visualizers/activity.test.ts` |
| `visualizer-scope.ts` † | `src/features/visualizers/visualizer-scope.ts` |
| `visualizer-scope.test.ts` † | `src/features/visualizers/visualizer-scope.test.ts` |
| `ActivityDrawer.tsx` † | `src/features/visualizers/ActivityDrawer.tsx` |
| `activity-drawer.ts` † | `src/features/visualizers/activity-drawer.ts` |
| `activity-drawer.test.ts` † | `src/features/visualizers/activity-drawer.test.ts` |
| `activity-drawer.css` † | `src/features/visualizers/activity-drawer.css` |
| **chat** | |
| `MissionChat.tsx` | `src/features/chat/MissionChat.tsx` |
| `mission-chat.css` | `src/features/chat/mission-chat.css` |
| `ConversationFeed.tsx` | `src/features/chat/ConversationFeed.tsx` |
| `conversation-feed.css` | `src/features/chat/conversation-feed.css` |
| `PlanningStatus.tsx` † | `src/features/chat/PlanningStatus.tsx` |
| `planning-status.ts` † | `src/features/chat/planning-status.ts` |
| `planning-status.test.ts` † | `src/features/chat/planning-status.test.ts` |
| `planning-status.css` † | `src/features/chat/planning-status.css` |
| **review** | |
| `Review.tsx` | `src/features/review/Review.tsx` |
| `review.css` | `src/features/review/review.css` |
| `ActiveRuns.tsx` | `src/features/review/ActiveRuns.tsx` |
| `activeRuns.css` | `src/features/review/activeRuns.css` |
| `History.tsx` | `src/features/review/History.tsx` |
| `history.css` | `src/features/review/history.css` |
| `ProjectRoadmap.tsx` | `src/features/review/ProjectRoadmap.tsx` |
| `roadmap.css` | `src/features/review/roadmap.css` |
| `roadmapViewport.ts` | `src/features/review/roadmapViewport.ts` |
| `Files.tsx` | `src/features/review/Files.tsx` |
| `files.css` | `src/features/review/files.css` |
| **settings** | |
| `Settings.tsx` | `src/features/settings/Settings.tsx` |
| `TeamPresets.tsx` | `src/features/settings/TeamPresets.tsx` |
| `team-presets.css` | `src/features/settings/team-presets.css` |
| `GitHub.tsx` | `src/features/settings/GitHub.tsx` |
| `AddProject.tsx` | `src/features/settings/AddProject.tsx` |
| `Deployments.tsx` | `src/features/settings/Deployments.tsx` |
| `deployments.css` | `src/features/settings/deployments.css` |
| `CloudHealth.tsx` | `src/features/settings/CloudHealth.tsx` |
| `cloudHealth.css` | `src/features/settings/cloudHealth.css` |
| `Resources.tsx` | `src/features/settings/Resources.tsx` |
| **remote** | |
| `remote-bridge.mjs` | `src/features/remote/remote-bridge.mjs` |
| `remote-bridge.test.ts` | `src/features/remote/remote-bridge.test.ts` |
| `nexus-mcp.ts` | `src/features/remote/nexus-mcp.ts` |
| `nexus-mcp.test.ts` | `src/features/remote/nexus-mcp.test.ts` |
| `desktop-proof.mjs` | `src/features/remote/desktop-proof.mjs` |
| `desktop-proof.test.ts` | `src/features/remote/desktop-proof.test.ts` |
| `Connections.tsx` | `src/features/remote/Connections.tsx` |
| `connections.css` | `src/features/remote/connections.css` |
| **backup** | |
| `Backups.tsx` | `src/features/backup/Backups.tsx` |
| `backups.css` | `src/features/backup/backups.css` |
| `BackupWarning.tsx` | `src/features/backup/BackupWarning.tsx` |
| **engine** | |
| `control.ts` | `src/features/engine/control.ts` |
| `core.ts` | `src/features/engine/core.ts` |
| `core.test.ts` | `src/features/engine/core.test.ts` |
| `runtime.ts` | `src/features/engine/runtime.ts` |
| `runtime-live.ts` | `src/features/engine/runtime-live.ts` |
| `claude.ts` | `src/features/engine/claude.ts` |
| `claude.test.ts` | `src/features/engine/claude.test.ts` |
| `codex.mjs` | `src/features/engine/codex.mjs` |
| `store.ts` | `src/features/engine/store.ts` |
| `store.test.ts` | `src/features/engine/store.test.ts` |
| `recovery.test.ts` | `src/features/engine/recovery.test.ts` |
| `team-presets.ts` | `src/features/engine/team-presets.ts` |
| `team-presets.test.ts` | `src/features/engine/team-presets.test.ts` |
| `graph.ts` | `src/features/engine/graph.ts` |
| `graph.test.ts` | `src/features/engine/graph.test.ts` |
| `archive.ts` | `src/features/engine/archive.ts` |
| `archive.test.ts` | `src/features/engine/archive.test.ts` |
| `roadmap.ts` | `src/features/engine/roadmap.ts` |
| `roadmap.test.ts` | `src/features/engine/roadmap.test.ts` |
| `project-files.ts` | `src/features/engine/project-files.ts` |
| `project-files.test.ts` | `src/features/engine/project-files.test.ts` |
| `file-stats.ts` | `src/features/engine/file-stats.ts` |
| `file-stats.test.ts` | `src/features/engine/file-stats.test.ts` |
| `projects.ts` | `src/features/engine/projects.ts` |
| `projects.test.ts` | `src/features/engine/projects.test.ts` |
| `local-project.ts` | `src/features/engine/local-project.ts` |
| `local-project.test.ts` | `src/features/engine/local-project.test.ts` |
| `import-github.ts` | `src/features/engine/import-github.ts` |
| `import-github.test.ts` | `src/features/engine/import-github.test.ts` |
| `git2.ts` | `src/features/engine/git2.ts` |
| `git2.test.ts` | `src/features/engine/git2.test.ts` |
| `github.ts` | `src/features/engine/github.ts` |
| `verification.ts` | `src/features/engine/verification.ts` |
| `verification-detect.ts` | `src/features/engine/verification-detect.ts` |
| `verification-detect.test.ts` | `src/features/engine/verification-detect.test.ts` |
| `verification-advice.test.ts` | `src/features/engine/verification-advice.test.ts` |
| `verification-api.test.ts` | `src/features/engine/verification-api.test.ts` |
| `verification-gate.test.ts` | `src/features/engine/verification-gate.test.ts` |
| `dependencies.ts` | `src/features/engine/dependencies.ts` |
| `dependencies-npm.ts` | `src/features/engine/dependencies-npm.ts` |
| `dependencies-npm.test.ts` | `src/features/engine/dependencies-npm.test.ts` |
| `dependencies-python.ts` | `src/features/engine/dependencies-python.ts` |
| `dependencies-python.test.ts` | `src/features/engine/dependencies-python.test.ts` |
| `npm-recovery.test.ts` | `src/features/engine/npm-recovery.test.ts` |
| `sync.ts` | `src/features/engine/sync.ts` |
| `sync.test.ts` | `src/features/engine/sync.test.ts` |
| `performance.ts` | `src/features/engine/performance.ts` |
| `performance.test.ts` | `src/features/engine/performance.test.ts` |
| `publishing.ts` | `src/features/engine/publishing.ts` |
| `publishing.test.ts` | `src/features/engine/publishing.test.ts` |
| `cloud.ts` | `src/features/engine/cloud.ts` |
| `cloud.test.ts` | `src/features/engine/cloud.test.ts` |
| `cloud-client.ts` | `src/features/engine/cloud-client.ts` |
| `cloud-detect.ts` | `src/features/engine/cloud-detect.ts` |
| `cf-setup.ts` | `src/features/engine/cf-setup.ts` |
| `cf-setup.test.ts` | `src/features/engine/cf-setup.test.ts` |
| `cf-cli-setup.ts` | `src/features/engine/cf-cli-setup.ts` |
| `cf-ops.ts` | `src/features/engine/cf-ops.ts` |
| `cf-ops.test.ts` | `src/features/engine/cf-ops.test.ts` |
| `cf-cli-ops.ts` | `src/features/engine/cf-cli-ops.ts` |
| `orbit-actions.js` | `src/features/engine/orbit-actions.js` |
| `failure-class.ts` † | `src/features/engine/failure-class.ts` |
| `failure-class.test.ts` † | `src/features/engine/failure-class.test.ts` |

Placement of the † files, settled from the import edges **confirmed by the operator** (section 3, import graph):

- `visualizer-scope.*` → visualizers, because its only importer is `VisualizerDock.tsx`.
- `ActivityDrawer.tsx` and `activity-drawer.*` → visualizers, beside `activity.ts`. They import only each other, and no root module mounts the drawer yet.
- `PlanningStatus.tsx` and `planning-status.*` → chat. They import only each other, and no root module mounts the component yet.
- `ui-kit.tsx` → shared. No root module imports it yet. `design-system.css` moves with it into `src/shared/`, because `ui-kit.tsx` is its importer and CSS side-effect imports move with their component.
- `ui-prefs.*` → shared, with the other UI foundations. Its import edges are not part of the confirmed findings; the operator records them in the final mapping.
- `failure-class.*` → engine. Only its own test imports `failure-class.ts`.

When a future module starts importing one of these, keep the module beside its feature importer, or move it to `src/shared/` if more than one feature uses it.

The following root files are not source files and stay where they are:

- `index.html`
- `package.json` and `package-lock.json`
- `tsconfig.json` and `tsconfig.strict.json`
- `biome.json`
- `wrangler.jsonc`
- `Start Dashboard.cmd` and `Start Engine.vbs`
- `desktop-setup.ps1` and `pair-stats.ps1`
- `README.md`, `HANDOFF.md` and `AGENTS.md`
- `.gitignore` and `.editorconfig`

### Import graph summary

This graph comes from the baseline at `f6e7ce2`. UI files import the API client as `./client`, with no extension. That module is `client.tsx`.

- **App shell:**
  - `main.tsx` imports `client`, `studio`, `desktop`, `MonitorStrip`, `AddProject`, `Map`, `Navigation`, `Appearance`, `Tools`, `MissionChat` and `BackupWarning`.
  - `client.tsx` imports `Review`, `Tutorial`, `Appearance`, `ActiveRuns`, `Settings`, `studio`, `desktop`, `CloudHealth`, `Connections` and `Backups`. It lazy-imports `History`, `Files`, `ProjectRoadmap`, `Resources` and `Deployments`.
- **map:** `Map.tsx` imports `Globe`, `Appearance`, `VisualizerDock`, `VisualizerCharts`, `NodeActivity`, `node-activity`, `client`, `MapMenu`, `mapGraph` and `task-ink`.
- **visualizers:**
  - `VisualizerCharts.tsx` imports `NodeActivity`, `task-ink`, `studio` and `activity.ts`.
  - `VisualizerDock.tsx` imports `mapGraph` and `task-ink`.
  - `NodeActivity.tsx` imports `node-activity` and `mapGraph`.
- **chat:**
  - `MissionChat.tsx` imports `client`, `studio`, `ConversationFeed`, `chat-request`, `Globe` and `Appearance`.
  - `ConversationFeed.tsx` imports `guidance`.
- **review:**
  - `ActiveRuns.tsx` imports `client`, `Review` and `studio`.
  - `ProjectRoadmap.tsx` imports `client` and `roadmapViewport`.
  - `History`, `Files` and `Review` import `client`, and some of them also import `studio`.
- **settings:**
  - `Settings.tsx` imports `client`, `GitHub.tsx` and `TeamPresets`.
  - `Deployments.tsx` imports `client`, `Settings`, `cloud-types`, `CloudHealth` and `studio`.
  - `CloudHealth.tsx` imports `desktop`.
  - `AddProject.tsx` imports `client`, `studio` and `GitHub.tsx`.
- **remote:**
  - `remote-bridge.mjs` imports `import-github`, `projects`, `graph`, `orbit-actions.js`, `verification`, `team-presets` and `nexus-mcp`.
  - `Connections.tsx` imports `client` and `studio`.
- **backup:** `Backups.tsx` and `BackupWarning.tsx` import `client` and `studio`.
- **engine:**
  - `control.ts` imports `publishing`, `cloud`, `dependencies`, `core`, `team-presets`, `git2`, `projects`, `local-project`, `verification`, `github`, `runtime`, `archive`, `graph`, `orbit-actions.js`, `roadmap`, `project-files`, `file-stats`, `guidance` and `chat-request`, plus `import-github` dynamically.
  - `core.ts` imports `claude` and `team-presets`.
  - `team-presets.ts` imports `core`.
  - `store.ts` imports `graph`, `core` and `performance`.
  - `runtime.ts` imports `codex.mjs` and `claude`.
  - `claude.ts` imports `runtime`.
  - `verification.ts` imports `core`, `dependencies`, `verification-detect` and `git2`.
  - `dependencies.ts` imports `verification-detect`, `dependencies-npm`, `dependencies-python` and `git2`.
  - `cloud.ts` imports `publishing`, `cloud-client`, `cf-setup`, `cf-cli-setup`, `cf-ops`, `cloud-detect`, `cloud-types` and `orbit-actions.js`.
  - `projects.ts`, `publishing.ts` and `cf-setup.ts` import `import-github`.
  - `local-project.ts` imports `core`, `projects` and `import-github`.
  - `graph.ts` imports `core` and `orbit-actions.js`.
  - `roadmap.ts` imports `core`, `archive` and `orbit-actions.js`.
  - `archive.ts` imports `core`.
  - `git2.ts` imports `codex.mjs`.
  - `github.ts` imports `git2`.
- **Shared:**
  - `studio.ts` imports `desktop`.
  - `Globe.tsx` imports `Appearance`.
  - `Navigation.tsx` imports `client` and `sections`. `Tools.tsx` imports the same two, plus `studio`.
  - `chat-request.ts`, `task-ink.ts`, `mapGraph.ts`, `guidance.ts` and `cloud-types.ts` have no local imports.
- **Added since the baseline (†), confirmed by the operator for `0e3fda4`:**
  - `VisualizerDock.tsx:12` imports `./visualizer-scope`.
  - `PlanningStatus.tsx:3` imports `./planning-status`.
  - `ActivityDrawer.tsx:11-12` imports `./activity-drawer.ts` and `./activity-drawer.css`.
  - `ui-kit.tsx:7` imports `./design-system.css`.
  - `failure-class.ts` is imported only by `failure-class.test.ts`.
  - `ActivityDrawer`, `PlanningStatus` and `ui-kit` are not imported by any root module yet.
- **Module cycles that already exist:** `core.ts`↔`team-presets.ts` and `runtime.ts`↔`claude.ts`. The move does not create them, and both stay inside engine.

## 4. What must change with the move

The bulk move is not just a rename. Apply all of the following in the same commit.

1. **Test discovery: no change.** `scripts/checks.mjs` already scans the root and recurses into `src/`, so tests moved under `src/` are discovered automatically.
   - `scripts/` stays at the root, and `scripts/checks.mjs` needs no edit.
   - Do **not** edit the `package.json` `test` script.
   - Compare `npm run test:list` before and after the move. The output should list the same tests under their new paths, with no file listed twice. Read section 2 before adding any shim.
2. **`tsconfig.json`: no change.** `include` already covers `src/**/*.ts` and `src/**/*.tsx`, and the `exclude` list (`tsconfig.json:11`) does not match `src/features/*` or `src/shared`. **Confirmed by the operator.**
3. **`tsconfig.strict.json` include.** *Historical, superseded: `tsconfig.strict.json` now only extends `tsconfig.json` and has no `include` list (section 5).* This is the only TypeScript config that lists root paths. Change it to `src/shared/task-ink.ts`, `src/shared/chat-request.ts` and `src/features/engine/publishing.ts`.
4. **`index.html` entry.** Change `src="/main.tsx"` to `src="/src/main.tsx"`. `index.html` stays at the root, because Vite and `studio-build.mjs` both use the repository root as the Vite root.
5. **`studio-build.mjs`: no change**, as long as `index.html` and `orbit-worker.mjs` stay at the root. `root: import.meta.dirname` and `import('./orbit-worker.mjs')` keep working. Recheck the `assets/` filename assertion after the first build.
6. **`ui-smoke.mjs` copy list.** In the baseline, lines 29–33 copy a flat list of engine files into a temporary app folder and start `server.mjs` from it. Line 929 loads `control.ts`, `core.ts`, `team-presets.ts` and `claude.ts` from that copy. After the move:
   - Copy `server.mjs` and each listed module to its new relative path, creating directories as needed. Alternatively, copy `src/` recursively.
   - Update the `load()` paths to match.
7. **Relative imports.**
   - **Root scripts:**
     - In `server.mjs`, import `store`, `control`, `sync` and `nexus-mcp` from `./src/features/engine/`, and `remote-bridge` and `desktop-proof` from `./src/features/remote/`.
     - Also update every import in `backup-smoke.mjs`, `chat-smoke.mjs`, `deployments-smoke.mjs`, `desktop-smoke.mjs`, `visualizer-smoke.mjs`, `integration.mjs`, `sandbox-test.mjs` and the three root tests.
   - **Other folders:**
     - In `backup/restore.mjs`, change `../store.ts` to `../src/features/engine/store.ts`.
     - `monitor/studio-smoke.mjs` keeps `../orbit-worker.mjs`.
     - Grep `scripts/`, `engine/`, `integrations/` and `tests/` for `../<root module>` imports and update them.
   - **Moved modules:** each `./x` import becomes `../<feature>/x`, `../../shared/x` or `../../client`.
     - UI imports that have no extension must stay without one.
     - Engine imports must keep their `.ts`, `.mjs` or `.js` extensions. Node needs them to run the files directly.
   - **CSS:** CSS side-effect imports move with their component, so they do not change.
8. **Module-relative paths (`import.meta.dirname`).** In engine files, these paths currently resolve to the repository root. After the move they would point inside `src/features/engine/`.

   Replace each one with a single root constant, for example `export const appRoot = path.resolve(import.meta.dirname, '../../..')` in the engine. Affected files:
   - **`projects.ts`:** `path.resolve(import.meta.dirname, '..', 'GitHub')` is the default GitHub import folder. Without the fix, imports would silently clone to a different folder.
   - **`store.ts`:** `import.meta.dirname + '/nexus-stdio.mjs'` is the MCP command path shown to assistant clients. It must keep pointing at the root `nexus-stdio.mjs`.
   - **`cloud-client.ts`:** `node_modules/cf/bin/cf`, `node_modules/wrangler/bin/wrangler.js` and its `cwd`.
   - **`codex.mjs`:** `node_modules/@openai/codex-win32-x64/.../codex.exe`.
   - **`cf-setup.ts` and `github.ts`:** the `cwd` for child processes.
   - **`sync.ts`:** the `base` default and `orbit-local-sync.json`, which it reads from the module folder. `sync.ts` also copies `import.meta.filename` into a pair. That use still works after the move.
   - **`dependencies-npm.ts`:** probably needs no change. `createRequire(import.meta.url)` walks up to the root `node_modules`, and `import.meta.filename` re-runs the file itself. **To confirm by operator.**
   - **Files added since the baseline (†):** grep them for `import.meta.dirname`, `import.meta.filename` and `import.meta.url` as well.
9. **`biome.json`: no change.** Its file includes (`biome.json:12-41`) already cover `src/**`, so moved files stay linted and formatted. **Confirmed by the operator.**
10. **Outside the code.** These depend only on root files that do not move:
    - `wrangler.jsonc` (`main: orbit-worker.mjs`)
    - `supervisor.mjs` (`server.mjs`)
    - `Start Engine.vbs` and `Start Dashboard.cmd`
    - the installed backup task
    - existing MCP registrations of `nexus-stdio.mjs`

    Recheck them after the move.
11. **Documentation and release rules.**
    - Update the development map in `HANDOFF.md` and the file references in `README.md`.
    - In `publishing.ts`, `needsRelease` treats `docs/`, tests and the README as non-release paths. Moving files into `src/` counts as a release change, and it updates `orbit-deploy` when deployment is enabled.
12. **CI.** `.github/workflows/ci.yml` calls only npm scripts and `tsconfig.strict.json`, so it needs no change. *Historical: the current workflow has no separate strict step (section 8).*

## 5. Strict type checking

**Current configuration.** Strict TypeScript with `checkJs` applies to every project TS, TSX, JS and MJS file, including scripts, tests, test harnesses, smokes, `backup/`, `monitor/` and the Worker files. `tsconfig.strict.json` contains only comments and `"extends": "./tsconfig.json"`. As a result, `npm run check` (`tsc --noEmit`) and `npm run check:strict` (`tsc --noEmit -p tsconfig.strict.json`) check the same set. Options, `include` and `exclude` change in `tsconfig.json` only. Suppressions, `as any`, broad assertions and relaxed settings are not accepted as a way to pass. A diagnostic that cannot be fixed soundly within a task's scope is reported as a blocker. [LAYOUT.md](LAYOUT.md#type-checking-and-lint) has the full rules and the checks to run.

### Historical: the staged strict subset (superseded)

> Superseded by the repository-wide enforcement above and kept only as the record of snapshot `0e3fda4`. `tsconfig.strict.json` no longer has an `include` list. Do not add one, do not follow the next step below, and run `npm run check:strict` instead of the command at the end.

`tsconfig.strict.json` extends `tsconfig.json` with `strict: true`. It has its own explicit `include`: `task-ink.ts`, `chat-request.ts` and `publishing.ts`. TypeScript also checks every file those three import, which brings in `import-github.ts` through `publishing.ts`. Reading `import-github.ts`, the author found no strict-only errors. The strict project overrides `include` but inherits the base `exclude`.

`roadmap.ts`, `store.ts` and `projects.ts` were tightened too, but they are **not yet in the strict project**. Strict mode would also check their imports, which are outside this change's scope and fail strict mode today. Examples found by reading the code:

- **`core.ts`** (imported by all three):
  - `createPlan` declares `added=[]` and reads it inside the `ref` closure. With `noImplicitAny`, that is TS7034 and TS7005.
  - It also imports `claude.ts` and `team-presets.ts`, which have not been reviewed for strict mode.
- **`performance.ts`** (imported by `store.ts`): `sample.at<=history.at(-1)?.at` compares against a value that may be `undefined` under `strictNullChecks`.
- **`graph.ts` and `archive.ts`** (imported by `store.ts` and `roadmap.ts`) have not been reviewed for strict mode.

Next step: make `core.ts`, `performance.ts`, `graph.ts`, `archive.ts`, `claude.ts` and `team-presets.ts` strict-clean. Then add `roadmap.ts`, `store.ts` and `projects.ts` to the include list.

Type changes in this change. None of them changes runtime behavior, adds an `any` or changes an exported signature.

- **`task-ink.ts`:** typed `Map<string,string>`, a `readonly string[]` fallback and a `string` return type.
- **`chat-request.ts`:** a new `ParsedChat` return type replaces two `as Recipient[]` assertions. Also added `string` and `boolean` return types.
- **`publishing.ts`:** a new `GitRunner` type for `git` and the `run` parameters. It is identical to the previous `typeof git`. Also added explicit return types: `Promise<{url,branch}>`, `boolean` and `Promise<string|undefined>`.
- **`roadmap.ts`:** `sha` is now a type guard, `(v:unknown):v is string`, instead of `(v:any)`.
- **`store.ts`:** the debounce timer is `NodeJS.Timeout|null` instead of `any`, which matches `control.ts`. Also added `string` return types on `serialize` and `ownerPayload`.
- **`projects.ts`:** a new `ImportJob` type with a `'cloning'|'failed'|'ready'` status union. Also added a `string` return type on `displayName`.

To check locally, run `npx tsc -p tsconfig.strict.json --noEmit`. **It was not run for this change. To confirm by operator.**

## 6. Supported runtimes (to confirm by operator)

- **Node.js:** `package.json` declares `engines.node: ^26.13.1`. That range is the source of truth. The operator reports Node 26.13.1 installed. The code requires:
  - built-in type stripping, because tests run `.ts` files directly
  - `node:sqlite` (`DatabaseSync`), used by `store.ts`
  - `import.meta.dirname` and `import.meta.filename`

  Dependency `engines` ranges read from `node_modules/*/package.json` all allow 26.13.1:
  - `cf`: `^22.23.0 || ^24.22.0 || ^26.12.0`
  - `wrangler`: `>=22.19.0`
  - `vite`: `^20.19.0 || >=22.12.0`

  None of them is narrower than the project's own range.
- **npm:** the operator reports npm 11.20.0 installed. `package-lock.json` is `lockfileVersion: 3`, which needs npm 7 or later. Dependencies are pinned to exact versions.
- **Operating system:** Windows x64. The evidence:
  - Git is hard-coded at `C:/Program Files/Git/cmd/git.exe` in `roadmap.ts`, `publishing.ts`, `import-github.ts` and `verification-detect.ts`.
  - `codex.mjs` loads `@openai/codex-win32-x64`.
  - The launchers are `.vbs`, `.cmd` and `.ps1` files.
  - The installed compiler package is `@typescript/typescript-win32-x64`.
  - Several tests run only on Windows (section 1).

  Other platforms are not supported targets.
- **TypeScript:** 7.1.2. The compiler targets `ES2024`, with `module: ESNext`, `moduleResolution: bundler` and `jsx: react-jsx`.
- **Browser:** Vite 8 builds with its default browser targets, because there is no `vite.config.*`. The bundle runs as the local UI and inside Studio.

## 7. Lint, format and dependency review

**Current configuration.** `package.json` pins `@biomejs/biome` at `2.6.11`. `npm run lint` runs `biome lint --error-on-warnings`, so a warning fails it like an error and the standard is zero errors and zero warnings. `biome.json` lints and formats `.ts`, `.tsx`, `.mjs` and `.js` files at the root and under `src/`, `engine/`, `integrations/`, `tests/`, `scripts/`, `backup/` and `monitor/`. It enables the recommended `correctness` and `suspicious` rules and sets several of them to `warn`, which the flag turns into failures. It sets `noExplicitAny` to `off`. `npm run format:check` runs `biome format` and `npm run format` writes the changes. CI runs lint and the formatting check (section 8). Suppression comments and disabled rules are not accepted as a way to pass. See [LAYOUT.md](LAYOUT.md#type-checking-and-lint).

The rest of this section records snapshot `0e3fda4`.

These tools already exist in snapshot `0e3fda4` (**confirmed by the operator**):

- **Biome** is configured in `biome.json` and runs through the `lint`, `format` and `format:check` scripts. The operator is pinning `@biomejs/biome` at `2.6.11`.
- **Dependabot** is configured in `.github/dependabot.yml` and opens grouped weekly pull requests for `npm` and `github-actions`.

Do not add ESLint or Prettier. They would duplicate Biome.

The following were the snapshot's recommendations. The operator decides whether to apply them. The italic notes give their status in the current files.

- **Lint and format in CI:** *Historical, superseded: `ci.yml` now runs `npm run lint` and `npm run format:check`, and lint fails on any warning.* add `npm run lint` and `npm run format:check` steps after `npm run check`. Wait until the Biome pin has landed in `package-lock.json` and both commands pass on the main branch. They are left out of `ci.yml` for now, because this retained worktree's `package.json` does not have those scripts yet.
- **`.editorconfig` and Biome (done in this change):** *The values are still current. The `biome.json` line numbers and the note about two-space files describe the snapshot.* `biome.json:47-51` sets `indentWidth: 1` and `lineWidth: 160` for every `.ts`, `.tsx`, `.mjs` and `.js` file (**confirmed by the operator**). `.editorconfig` now uses the same values (`indent_size = 1`, `max_line_length = 160`) for those files. Some UI and test files currently nest with two spaces; `npm run format` rewrites them to one space, which is the configured style.
- **Dependency review on pull requests:** *Not in the current `ci.yml`.* add `actions/dependency-review-action` with a pinned major version and `contents: read` permission. It reviews the lockfile diff in Dependabot pull requests and other pull requests. It needs the repository dependency graph, and private repositories may need GitHub Code Security. **To confirm by operator.**
- **Registry signatures:** *Not in the current `ci.yml`.* add `npm audit signatures` after `npm ci` in CI. It verifies registry signatures and provenance for the installed tree.
- **Known vulnerabilities:** *Not in the current `ci.yml`.* run `npm audit --omit=dev` as a non-blocking report until a baseline has been triaged.
- **Action pinning:** *Done: `ci.yml` pins both actions to full commit SHAs, with the major version in a comment.* Dependabot already updates `github-actions`. Consider pinning actions to full commit SHAs, with the major version in a comment.

## 8. Continuous integration

**Current workflows.** `.github/workflows/ci.yml` checks pull requests on Linux and `.github/workflows/windows.yml` is started by hand before a release. See [Continuous integration](LAYOUT.md#continuous-integration).

### Until 26 December 2026: one Windows workflow (superseded)

> Superseded by the two workflows above. The steps are the same. `windows.yml` still has this runner, permissions and setup.

`.github/workflows/ci.yml` ran on `pull_request` and on `push` to every branch except `orbit-deploy` and `orbit-preview`. A newer run for the same ref cancelled one in progress. It had no secrets, no deployment, and no live, integration or smoke jobs.

**Permissions:** `contents: read` only. Checkout uses `persist-credentials: false`.

**Runner:** `windows-latest`, with a 30-minute timeout. Nexus targets Windows. On Linux, the Windows-only suites listed in section 1 would be reported as skipped, not as passed. GitHub's Windows image provides Git for Windows at `C:\Program Files\Git`.

**Setup:** `actions/checkout` and `actions/setup-node`, each pinned to a full commit SHA with a `# v5` comment. Setup uses the npm cache and Node `26`, which resolves to the latest 26.x release and satisfies `package.json` `engines.node: ^26.13.1`.

**Steps:**

1. `npm ci`, using the committed lockfile
2. `npm run check`, which is strict TypeScript with `checkJs` over the whole project. `tsconfig.strict.json` only extends `tsconfig.json`, so `npm run check:strict` is the same check and is not repeated.
3. `npm run lint`, which passes `--error-on-warnings`, so any warning fails the step
4. `npm run format:check`
5. `npm test`. The step first points `TEMP`, `TMP`, `CODEX_HOME`, `GIT_CONFIG_GLOBAL` and `LOCALAPPDATA` at runner folders, configures the elevated Windows sandbox and a fixture Git identity, and runs one sandboxed write as a warm-up.
6. `npm run build`
7. `node studio-build.mjs --worker`

### Historical: snapshot `0e3fda4` workflow (superseded)

> Superseded by the current workflow above and kept as the record of the snapshot. Its separate strict-subset step no longer exists, and lint and formatting now run in CI.

In the snapshot the workflow ran on every `push` and `pull_request` and used `actions/checkout@v5` and `actions/setup-node@v5`. Its steps were:

1. `npm ci`, using the committed lockfile
2. `npm run check`
3. `npx --no -- tsc -p tsconfig.strict.json --noEmit`, which uses only the locally installed compiler
4. `npm test`, which runs `scripts/checks.mjs` in snapshot `0e3fda4`
5. `npm run build`

**Risks.** These are untested and **to confirm by operator** on the first run:

- `git2.test.ts` and `verification-gate.test.ts` exercise the real Codex Windows sandbox and the Git merge path under `%LOCALAPPDATA%`. They may behave differently on a hosted runner than on the paired PC.
- `dependencies-npm.ts` hard-codes `C:\Program Files\nodejs\node.exe` and npm's modules under `C:\Program Files\nodejs\node_modules\npm`. The test's check of the node path uses a mocked `execFile`. However, code that loads npm's internal modules depends on a Node installation at `C:\Program Files\nodejs` on the runner image. That installation is separate from the Node that `setup-node` installs, and its version may differ.

If these suites cannot pass on hosted runners, move them to a separate job that is allowed to fail, or to a self-hosted runner. Do not weaken the tests.
