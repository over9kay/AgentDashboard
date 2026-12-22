# Nexus 3.7 foundations

This document describes how AgentDashboard currently builds, type checks and tests. It also proposes a folder layout for a later bulk move run by the operator. Everything here is derived from files in the repository. Items marked **to confirm by operator** are inferences that nobody has run or checked yet.

This change adds `tsconfig.strict.json`, `.github/workflows/ci.yml` and `.editorconfig`. The author could not run any command, so **no check, test, build or CI run has been executed for this change**.

## 1. Entry points

### Scripts (`package.json`)

| Script | Command | What it does |
| --- | --- | --- |
| `check` | `tsc --noEmit` | Type checks with `tsconfig.json`. |
| `test` | `node --test *.test.ts monitor/*.test.mjs backup/*.test.mjs` | Unit tests. See discovery below. |
| `build` | `vite build` | Local UI build into `dist/`, which `server.mjs` serves. |
| `start` | `node server.mjs` | Engine and local UI server on `127.0.0.1:4782`. |
| `test:backups` | `node studio-build.mjs --worker && node backup-smoke.mjs` | Browser smoke test with a disposable database. |
| `test:ui` | `node ui-smoke.mjs` | Browser smoke test against a temporary copy of the engine. |
| `test:chat` | `node studio-build.mjs --worker && node chat-smoke.mjs` | Chat smoke test. |
| `test:visualizers` | `node visualizer-smoke.mjs` | Visualizer smoke test. |
| `test:live` / `test:workflow` | `node integration.mjs [--workflow]` | Live agent tests. These spend account quota. |
| `remote` | `node remote.mjs` | SSH tunnel helper for a second machine. |

### Type checking

- `tsconfig.json` sets `target: ES2024`, `module: ESNext`, `moduleResolution: bundler`, `jsx: react-jsx`, `strict: false`, `allowJs: true`, `checkJs: false`, `allowImportingTsExtensions: true`, `noEmit: true`, `skipLibCheck: true` and `types: ["node", "vite/client"]`.
- `include` is `["*.ts", "*.tsx"]`, which covers root files only. `monitor/` and `backup/` are not type checked. Root `.mjs` and `.js` files are loaded only when a TypeScript file imports them. Because `checkJs` is false, they are never reported.
- The compiler is `typescript` 7.1.2. Its executable comes from a platform package such as `@typescript/typescript-win32-x64`.
- New in this change: `tsconfig.strict.json` (see section 5).

### Tests and how they are discovered

- The runner is `node --test`. The arguments are glob patterns that Node expands itself, because `cmd.exe` does not expand globs when npm runs a script on Windows. Each matching file runs in its own child process.
- `*.test.ts` matches only test files at the root. It does not look in subfolders. TypeScript tests run directly in Node with no loader flag and no build step. The test runner therefore depends on Node's built-in type stripping.
- `monitor/*.test.mjs` (guard, probes, watch) and `backup/*.test.mjs` (backup, launcher, restore) are plain ES modules.
- `*-smoke.mjs`, `integration.mjs`, `sandbox-test.mjs` and `desktop-proof.mjs` do not match any test glob. They run only through their own scripts or directly.
- Some suites are skipped unless `process.platform === 'win32'`:
  - Whole files: `git2.test.ts`, `import-github.test.ts`, `dependencies-npm.test.ts`, `npm-recovery.test.ts`, `backup/launcher.test.mjs`.
  - Individual tests: `verification-advice.test.ts`, `verification-gate.test.ts`, and the Python 3.12 test in `dependencies-python.test.ts`. That Python test also needs Python at `%LOCALAPPDATA%\Programs\Python\Python312`.
  - In `file-stats.test.ts`, the symlink test skips itself when the account cannot create links.

### Build

- `vite build` runs with no `vite.config.*`. Vite uses its defaults with the root `index.html` as the entry. That file loads `<script type="module" src="/main.tsx">`. Output goes to `dist/`.
- `studio-build.mjs` runs Vite programmatically with `root: import.meta.dirname`, `mode: 'studio'`, `base: '/orbit/'`, `publicDir: false` and no source maps. It writes gzip+base64 assets to `orbit-bundle.js`. The output goes to `../liquidbrain-start` by default, or to `.state-cloud/` with `--worker`. With `--worker` it then imports `./orbit-worker.mjs` to check the bundle.
- `wrangler.jsonc` deploys `orbit-worker.mjs`. `monitor/wrangler.jsonc` deploys `monitor/worker.mjs`.

### Runtime entry points

- `Start Engine.vbs` starts `supervisor.mjs`.
- `supervisor.mjs` spawns `server.mjs` with `cwd` set to its own folder.
- `server.mjs` imports `store.ts`, `control.ts`, `remote-bridge.mjs`, `desktop-proof.mjs`, `sync.ts` and `nexus-mcp.ts`. On the installed PC it also loads `backup/dashboard.mjs`.
- `store.ts` publishes `import.meta.dirname + '/nexus-stdio.mjs'` as the local MCP command path.
- `backup/restore.mjs` imports `../store.ts`. `monitor/studio-smoke.mjs` imports `../orbit-worker.mjs`.

## 2. Root test entry files that must stay

`control.test.ts`, `github.test.ts` and `runtime.test.ts` must stay root entry files. Nexus verified checks call them by these root paths. That configuration lives in Nexus, not in this repository. Keep all three at the root. Only change their imports to point at the moved modules.

If one of them must move anyway, leave a thin shim at the root, for example `import './src/features/engine/control.test.ts'`. Also keep the moved copy out of the `src/**` test glob, so the suite does not run twice.

## 3. Proposed layout

### Layering

- **`src/`** is the composition root. It holds `main.tsx`, `client.tsx` and the global styles.
  - `client.tsx` is both the API client and the app shell: it lazily imports History, Files, ProjectRoadmap, Resources and Deployments. Nearly every UI file imports it.
  - Until a follow-up splits the API hooks into `src/shared/`, `src/client.tsx` stays the one module that features import upward.
- **`src/shared/`** holds modules used by more than one feature, or by both the browser and the engine: `chat-request.ts`, `guidance.ts`, `cloud-types.ts`, `mapGraph.ts` and `task-ink.ts`. It also holds the navigation shell. Nothing in shared imports a feature.
- **`src/features/engine/`** holds every Node-side module reachable from `control.ts` and `store.ts`. `control.ts` imports almost all of them. If they were split by UI feature instead, folder-level cycles would appear, for example `core.ts`↔`team-presets.ts` and `control.ts`↔`graph.ts`.
- **`src/features/remote/`** depends on engine. Engine does not import remote.
- **UI features** (`map`, `visualizers`, `chat`, `review`, `settings`, `backup`) import `src/client.tsx`, `src/shared/` and their own files. `Map.tsx` also imports from `visualizers`.
- **Stays at root:** process entry points, files whose paths are configured outside the code, the three Nexus test entry files, and smoke or integration scripts that `package.json` calls by name.
- **Unchanged:** `backup/` and `monitor/` keep their paths. The installed backup and monitor files are provisioned from those folders.

### Move table: every root source file exactly once

There are 153 files: 30 `.tsx`, 82 `.ts`, 17 `.mjs`, 1 `.js` and 23 `.css`. A new path equal to the old path means the file stays.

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
| **chat** | |
| `MissionChat.tsx` | `src/features/chat/MissionChat.tsx` |
| `mission-chat.css` | `src/features/chat/mission-chat.css` |
| `ConversationFeed.tsx` | `src/features/chat/ConversationFeed.tsx` |
| `conversation-feed.css` | `src/features/chat/conversation-feed.css` |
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

Other root files are not source and stay where they are: `index.html`, `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.strict.json`, `wrangler.jsonc`, `Start Dashboard.cmd`, `Start Engine.vbs`, `desktop-setup.ps1`, `pair-stats.ps1`, `README.md`, `HANDOFF.md`, `AGENTS.md` and `.gitignore`.

### Import graph summary (current root imports)

UI files import the API client as `./client`, without an extension. That client is `client.tsx`.

- **App shell:**
  - `main.tsx` → `client`, `studio`, `desktop`, `MonitorStrip`, `AddProject`, `Map`, `Navigation`, `Appearance`, `Tools`, `MissionChat`, `BackupWarning`.
  - `client.tsx` → `Review`, `Tutorial`, `Appearance`, `ActiveRuns`, `Settings`, `studio`, `desktop`, `CloudHealth`, `Connections`, `Backups`. It also lazily imports `History`, `Files`, `ProjectRoadmap`, `Resources` and `Deployments`.
- **map:** `Map.tsx` → `Globe`, `Appearance`, `VisualizerDock`, `VisualizerCharts`, `NodeActivity`, `node-activity`, `client`, `MapMenu`, `mapGraph`, `task-ink`.
- **visualizers:**
  - `VisualizerCharts.tsx` → `NodeActivity`, `task-ink`, `studio`, `activity.ts`.
  - `VisualizerDock.tsx` → `mapGraph`, `task-ink`.
  - `NodeActivity.tsx` → `node-activity`, `mapGraph`.
- **chat:**
  - `MissionChat.tsx` → `client`, `studio`, `ConversationFeed`, `chat-request`, `Globe`, `Appearance`.
  - `ConversationFeed.tsx` → `guidance`.
- **review:**
  - `ActiveRuns.tsx` → `client`, `Review`, `studio`.
  - `ProjectRoadmap.tsx` → `client`, `roadmapViewport`.
  - `History`, `Files` and `Review` → `client` (and `studio`).
- **settings:**
  - `Settings.tsx` → `client`, `GitHub.tsx`, `TeamPresets`.
  - `Deployments.tsx` → `client`, `Settings`, `cloud-types`, `CloudHealth`, `studio`.
  - `CloudHealth.tsx` → `desktop`.
  - `AddProject.tsx` → `client`, `studio`, `GitHub.tsx`.
- **remote:**
  - `remote-bridge.mjs` → `import-github`, `projects`, `graph`, `orbit-actions.js`, `verification`, `team-presets`, `nexus-mcp`.
  - `Connections.tsx` → `client`, `studio`.
- **backup:** `Backups.tsx` and `BackupWarning.tsx` → `client`, `studio`.
- **engine:**
  - `control.ts` → `publishing`, `cloud`, `dependencies`, `core`, `team-presets`, `git2`, `projects`, `local-project`, `verification`, `github`, `runtime`, `archive`, `graph`, `orbit-actions.js`, `roadmap`, `project-files`, `file-stats`, `guidance`, `chat-request`, plus `import-github` (dynamic).
  - `core.ts` → `claude`, `team-presets`.
  - `team-presets.ts` → `core`.
  - `store.ts` → `graph`, `core`, `performance`.
  - `runtime.ts` → `codex.mjs`, `claude`.
  - `claude.ts` → `runtime`.
  - `verification.ts` → `core`, `dependencies`, `verification-detect`, `git2`.
  - `dependencies.ts` → `verification-detect`, `dependencies-npm`, `dependencies-python`, `git2`.
  - `cloud.ts` → `publishing`, `cloud-client`, `cf-setup`, `cf-cli-setup`, `cf-ops`, `cloud-detect`, `cloud-types`, `orbit-actions.js`.
  - `projects.ts`, `publishing.ts` and `cf-setup.ts` → `import-github`.
  - `local-project.ts` → `core`, `projects`, `import-github`.
  - `graph.ts` → `core`, `orbit-actions.js`.
  - `roadmap.ts` → `core`, `archive`, `orbit-actions.js`.
  - `archive.ts` → `core`.
  - `git2.ts` → `codex.mjs`.
  - `github.ts` → `git2`.
- **Shared:**
  - `studio.ts` → `desktop`.
  - `Globe.tsx` → `Appearance`.
  - `Navigation.tsx` and `Tools.tsx` → `client`, `sections` (plus `studio` for Tools).
  - `chat-request.ts`, `task-ink.ts`, `mapGraph.ts`, `guidance.ts` and `cloud-types.ts` have no local imports.
- **Module cycles that already exist** (not caused by the move): `core.ts`↔`team-presets.ts` and `runtime.ts`↔`claude.ts`. Both stay inside engine.

## 4. What must change with the move

The bulk move is not only a rename. Apply all of the following in the same commit.

1. **`package.json` test glob.** Add the quoted glob `"src/**/*.test.ts"` and keep `*.test.ts` for the three root entry files:

   ```
   node --test *.test.ts "src/**/*.test.ts" monitor/*.test.mjs backup/*.test.mjs
   ```

   With the quotes, Node expands `**` itself, so the glob also works under a POSIX shell that lacks globstar.
2. **`tsconfig.json` include.** Use `["*.ts", "*.tsx", "src/**/*.ts", "src/**/*.tsx"]`.
3. **`tsconfig.strict.json` include.** Use `src/shared/task-ink.ts`, `src/shared/chat-request.ts` and `src/features/engine/publishing.ts`.
4. **`index.html` entry.** Change `src="/main.tsx"` to `src="/src/main.tsx"`. `index.html` stays at the root because Vite and `studio-build.mjs` both use the repository root as the Vite root.
5. **`studio-build.mjs`.** No change is needed, provided `index.html` and `orbit-worker.mjs` stay at the root. Its `root: import.meta.dirname` and `import('./orbit-worker.mjs')` keep working. Recheck the `assets/` filename assertion after the first build.
6. **`ui-smoke.mjs` copy list.** Lines 29–33 copy a flat list of engine files into a temporary app folder and start `server.mjs` there. Line 929 loads `control.ts`, `core.ts`, `team-presets.ts` and `claude.ts` from that copy. After the move:
   - Copy `server.mjs` plus each listed module to its new relative path, creating directories as needed. Alternatively, copy `src/` recursively.
   - Update the `load()` paths to match.
7. **Relative imports.**
   - **Root scripts:**
     - `server.mjs` imports `store`, `control`, `sync` and `nexus-mcp` from `./src/features/engine/` and `remote-bridge` and `desktop-proof` from `./src/features/remote/`.
     - Also update every import in `backup-smoke.mjs`, `chat-smoke.mjs`, `deployments-smoke.mjs`, `desktop-smoke.mjs`, `visualizer-smoke.mjs`, `integration.mjs`, `sandbox-test.mjs` and the three root tests.
   - **Subfolders:** `backup/restore.mjs` changes `../store.ts` to `../src/features/engine/store.ts`. `monitor/studio-smoke.mjs` keeps `../orbit-worker.mjs`.
   - **Moved modules:** every `./x` import becomes `../<feature>/x`, `../../shared/x` or `../../client`. Extensionless UI imports must stay extensionless, and `.ts`/`.mjs`/`.js` extensions must be kept for engine imports. Node needs those extensions to run the files directly.
   - **CSS:** CSS side-effect imports move with their component and are unchanged.
8. **Module-relative paths (`import.meta.dirname`)** in moved engine files currently resolve to the repository root. After the move they would point inside `src/features/engine/`. Replace each one with a single root constant, for example `export const appRoot = path.resolve(import.meta.dirname, '../../..')` in the engine. Affected files:
   - `projects.ts`: `path.resolve(import.meta.dirname, '..', 'GitHub')`, the default GitHub import folder. Without the fix this would silently change where imports clone.
   - `store.ts`: `import.meta.dirname + '/nexus-stdio.mjs'`, the MCP command path shown to assistant clients. It must keep pointing at the root `nexus-stdio.mjs`.
   - `cloud-client.ts`: `node_modules/cf/bin/cf`, `node_modules/wrangler/bin/wrangler.js` and its `cwd`.
   - `codex.mjs`: `node_modules/@openai/codex-win32-x64/.../codex.exe`.
   - `cf-setup.ts` and `github.ts`: the `cwd` for child processes.
   - `sync.ts`: the `base` default and `orbit-local-sync.json`, which is read from the module folder. `import.meta.filename`, which `sync.ts` copies into a pair, still works.
   - `dependencies-npm.ts`: `createRequire(import.meta.url)` walks up to the root `node_modules`, and `import.meta.filename` re-runs the file itself, so it likely needs no change. **To confirm by operator.**
9. **Outside the code.** These references depend only on root files that do not move: `wrangler.jsonc` (`main: orbit-worker.mjs`), `supervisor.mjs` (`server.mjs`), `Start Engine.vbs`, `Start Dashboard.cmd`, the installed backup task and existing MCP registrations of `nexus-stdio.mjs`. Recheck them after the move.
10. **Documentation and release rules.**
    - Update the development map in `HANDOFF.md` and the file references in `README.md`.
    - `publishing.ts` `needsRelease` treats `docs/`, tests and README as non-release paths. A bulk move of `src/` is a release change and updates `orbit-deploy` when deployment is enabled.
    - `.github/workflows/ci.yml` calls only npm scripts and `tsconfig.strict.json`, so it needs no change.

## 5. Strict type-check subset

`tsconfig.strict.json` extends `tsconfig.json` with `strict: true` and an explicit `include` list: `task-ink.ts`, `chat-request.ts` and `publishing.ts`. TypeScript also checks every file those three import. That means `import-github.ts`, which `publishing.ts` imports, is checked too. Reading it, the author found no strict-only errors.

`roadmap.ts`, `store.ts` and `projects.ts` were tightened as well. They are **not yet in the strict project** because strict mode would also check their imports. Those imports are outside this change's scope and fail strict mode today. Examples from reading the code:

- `core.ts` (imported by all three): `createPlan` declares `added=[]` and reads it inside the `ref` closure. With `noImplicitAny` that is TS7034/TS7005. `core.ts` also imports `claude.ts` and `team-presets.ts`, which have not been reviewed for strict mode.
- `performance.ts` (imported by `store.ts`): `sample.at<=history.at(-1)?.at` compares with a possibly-undefined value under `strictNullChecks`.
- `graph.ts` and `archive.ts` (imported by `store.ts` and `roadmap.ts`) have not been reviewed for strict mode.

Next step: make `core.ts`, `performance.ts`, `graph.ts`, `archive.ts`, `claude.ts` and `team-presets.ts` strict-clean, then add `roadmap.ts`, `store.ts` and `projects.ts` to the include list.

Type changes in this change. None of them changes runtime behavior, adds an `any` or changes an exported signature.

- **`task-ink.ts`:** typed `Map<string,string>`, a `readonly string[]` fallback and a `string` return.
- **`chat-request.ts`:** added a `ParsedChat` return type, which replaces two `as Recipient[]` assertions. Added `string`/`boolean` return types.
- **`publishing.ts`:** added a `GitRunner` type for `git` and the `run` parameters. It is identical to the former `typeof git`. Added explicit `Promise<{url,branch}>`, `boolean` and `Promise<string|undefined>` return types.
- **`roadmap.ts`:** `sha` is now a type guard, `(v:unknown):v is string`, instead of `(v:any)`.
- **`store.ts`:** the debounce timer is `NodeJS.Timeout|null` instead of `any`, matching `control.ts`. Added `string` return types on `serialize` and `ownerPayload`.
- **`projects.ts`:** added an `ImportJob` type with a `'cloning'|'failed'|'ready'` status union. Added a `string` return type on `displayName`.

Run locally: `npx tsc -p tsconfig.strict.json --noEmit`. **Not run for this change. To confirm by operator.**

## 6. Supported runtimes (to confirm by operator)

These are derived only from repository evidence:

- **Operating system:** Windows x64.
  - Git is hard-coded at `C:/Program Files/Git/cmd/git.exe` in `roadmap.ts`, `publishing.ts`, `import-github.ts` and `verification-detect.ts`.
  - `codex.mjs` loads `@openai/codex-win32-x64`.
  - The launchers are `.vbs`, `.cmd` and `.ps1` files.
  - The installed compiler platform package is `@typescript/typescript-win32-x64`.
  - Several tests are Windows-only (section 1).
  - Other platforms are not supported targets. **To confirm by operator.**
- **Node.js:**
  - Requirements visible in the code: tests run `.ts` files directly through `node --test` with no loader, so the runtime must strip types by default. `store.ts` needs `node:sqlite` (`DatabaseSync`), and `import.meta.dirname`/`import.meta.filename` are used throughout.
  - `engines` fields read from the lockfile and `node_modules/*/package.json`:
    - `cf`: `^22.23.0 || ^24.22.0 || ^26.12.0` (the narrowest)
    - `wrangler` and `@cloudflare/workers-utils`: `>=22.19.0`
    - `@cloudflare/kv-asset-handler`: `>=22.0.0`
    - `vite`: `^20.19.0 || >=22.12.0`
    - `playwright-core`: `>=20`
    - `typescript`: `>=16.20.0`
    - `@openai/codex`: `>=16`
    - `ws`: `>=10.0.0`
  - The intersection is Node `^22.23.0 || ^24.22.0 || ^26.12.0`. `@types/node` is pinned at 26.6.12, so the development machine probably runs Node 26. CI uses Node 26. **To confirm by operator**, and consider recording it in a `.nvmrc` or an `engines` field.
- **TypeScript:** 7.1.2. The compiler targets `ES2024` with `module: ESNext`, `moduleResolution: bundler` and `jsx: react-jsx`.
- **Browser:** Vite 8 produces the bundle with its default browser targets, since there is no `vite.config.*`. It runs as the local UI and inside Studio. **To confirm by operator.**
- **npm:** `package-lock.json` is `lockfileVersion: 3`, which needs npm 7 or later. Dependencies are pinned to exact versions in `package.json`.

## 7. Recommendations (not installed)

**None of the following tools or configuration exist in the repository.** The operator decides whether to add them and installs them. That would update `package.json` and `package-lock.json`.

### Lint

- Add ESLint with a flat `eslint.config.js`, `typescript-eslint` and `eslint-plugin-react-hooks`. Enable correctness rules only: `no-unused-vars`, `react-hooks/rules-of-hooks`, `react-hooks/exhaustive-deps` (as a warning), `no-floating-promises` (typed lint on `src/features/engine` only) and `eqeqeq` (smart).
- Do not enable stylistic rules. The codebase uses a deliberately compact style, and a stylistic rule set would rewrite most lines.
- Add a `lint` script and a CI step only after the first run is clean or has a recorded baseline.

### Format

- Do not adopt a reformatting tool such as Prettier or Biome format across the whole tree. It would produce whole-file diffs, make `git blame` less useful and conflict with retained worktrees.
- Rely on `.editorconfig` for charset, final newline, trailing whitespace and indentation style.
- If a formatter is wanted later, run it only on new files or behind an ignore list.

### Dependency review

- **Pull request review:** on pull requests, add `actions/dependency-review-action` (pinned major, `contents: read`). It needs the repository dependency graph. Private repositories may need GitHub Advanced Security or Code Security. **To confirm by operator.**
- **Registry signatures:** add `npm audit signatures` after `npm ci` in CI. It verifies registry signatures and provenance for the installed tree.
- **Known vulnerabilities:** run `npm audit --omit=dev` as a non-blocking report until a baseline is triaged.
- **Update proposals:** add a Dependabot `version-updates` config for `npm` and `github-actions`, grouped and weekly. Review each lockfile change by hand. Nexus's npm cache checks in `dependencies-npm.ts` still apply to worker installs.
- **Action pinning:** consider pinning actions to full commit SHAs, with the major version in a comment, once Dependabot keeps them current.

## 8. Continuous integration

`.github/workflows/ci.yml` runs on `push` and `pull_request`.

**Permissions:** `contents: read` only, with `persist-credentials: false`. There are no secrets, no deployment, and no live, integration or smoke jobs.

**Runner:** `windows-latest`. Nexus targets Windows, and the Windows-only suites listed in section 1 would only be skipped on Linux. GitHub's Windows image provides Git for Windows at `C:\Program Files\Git`.

**Setup:** Node 26 via `actions/setup-node@v5` with the npm cache, and `actions/checkout@v5`.

**Steps:**

1. `npm ci`, using the committed lockfile
2. `npm run check`
3. `npx --no -- tsc -p tsconfig.strict.json --noEmit`, which uses only the locally installed compiler
4. `npm test`
5. `npm run build`

**Risks.** These are untested and **to confirm by operator** on the first run:

- `git2.test.ts` and `verification-gate.test.ts` exercise the real Codex Windows sandbox and Git merge path under `%LOCALAPPDATA%`. They may behave differently on a hosted runner than on the paired PC.
- `dependencies-npm.ts` hard-codes `C:\Program Files\nodejs\node.exe` and npm's modules under `C:\Program Files\nodejs\node_modules\npm`. The test's check of the node path uses a mocked `execFile`. Code that loads npm's internal modules depends on a Node installation at `C:\Program Files\nodejs` on the runner image. That installation is separate from the Node that `setup-node` installs, and its version may differ.

If these suites cannot pass on hosted runners, split them into a separate job that is allowed to fail, or move them to a self-hosted runner. Do not weaken the tests.
