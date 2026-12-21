# Orbit

Start with Start Dashboard.cmd on Windows x64. Dependencies are Node.js, Git, an authenticated Codex installation and npm ci. The UI listens at http://127.0.0.1:4782/ on loopback. Keep the service on a trusted local machine.

## Builders

Start from a clean Git branch with a commit. Run in order for dependent steps or Run parallel for independent tasks. Four total slots include coordinator and readers. A builder sees committed files only. Generated assets, secrets and node_modules are not copied. Use a single builder per task. Pausing stops new assignments, while active work continues.

Successful builder edits are committed locally and merged into the starting branch after whitespace and Git conflict checks. No remote push occurs. These checks do not prove application compatibility. Check the combined project after parallel runs. Restart Orbit after changing server code.

A blocked, failed or conflicting run retains its branch and worktree. Open its report for the path. Inspect with git worktree list, git status in the worktree and git log --all --oneline. Review any uncommitted changes there before manual integration. Do not remove a worktree containing unreviewed changes. A failed queue stops scheduling further steps. Other active runs may still merge.

## Windows CLI

Orbit starts the project-local npm Codex CLI. Its child environment omits the desktop app’s two MSIX registration flags, `CODEX_WINDOWS_REGISTERED_CORE` and `CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY`. This lets the CLI use its own Windows sandbox when Orbit starts from a desktop Codex session. The parent environment stays unchanged. Builders run with `workspace-write` in their worktree. Other roles use `read-only`.

## Tests

- `node sandbox-test.mjs` checks that the standalone Windows sandbox permits a workspace edit and rejects both a sibling edit and a read-only edit in a disposable directory.
- `node integration.mjs --git-only` exercises isolated edits, two merges and a conflict.
- `node integration.mjs` uses headless Microsoft Edge to create two tasks in an isolated dashboard and click **Run parallel**. This starts two real Astra Lite builders and consumes account quota. Each waits 15 seconds after saving so the test can observe both edits before the first merge. It checks final file contents, merge parents, task completion, cleanup and conflict handling. Screenshots are saved locally as `.state-parallel.png` and `.state-merged.png`.

The integration tests use a temporary Git repository, port 14782 and local worktrees under LocalAppData/Orbit/worktrees. Test repositories remain in the temporary directory for inspection.
