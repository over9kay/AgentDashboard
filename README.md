# Orbit

Start with Start Dashboard.cmd on Windows x64. Dependencies are Node.js, Git, an authenticated Codex installation and npm ci. The UI listens at http://127.0.0.1:4782/ on loopback. Keep the service on a trusted local machine.

## Builders

Start from a clean Git branch with a commit. Run in order for dependent steps or Run parallel for independent tasks. Four total slots include coordinator and readers. A builder sees committed files only. Generated assets, secrets and node_modules are not copied. Use a single builder per task. Pausing stops new assignments, while active work continues.

Successful builder edits are committed locally and merged into the starting branch after whitespace and Git conflict checks. No remote push occurs. These checks do not prove application compatibility. Check the combined project after parallel runs. Restart Orbit after changing server code.

A blocked, failed or conflicting run retains its branch and worktree. Open its report for the path. Inspect with git worktree list, git status in the worktree and git log --all --oneline. Review any uncommitted changes there before manual integration. Do not remove a worktree containing unreviewed changes. A failed queue stops scheduling further steps. Other active runs may still merge.

## Tests

- node integration.mjs --git-only exercises isolated edits, two merges and a conflict.
- node integration.mjs runs two live Astra low builders and uses account quota. Success requires verified file contents and two merge commits. A Windows registered Core package identity error means the CLI cannot use its sandbox. Treat that run as blocked.

Tests use a temporary Git repository, port 14782 and local worktrees under LocalAppData/Orbit/worktrees. Test repositories remain in the temporary directory for inspection.
