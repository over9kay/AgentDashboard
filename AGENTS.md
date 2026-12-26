# Working on Nexus

Start a new chat or resume after a context reset by reading [HANDOFF.md](HANDOFF.md). [README.md](README.md) is the user and operations guide. On the paired Windows PC, the optional ignored file `.state-nexus-local.md` records the last machine-specific snapshot. Check current state before relying on it.

The installed checkout can be serving active projects. Check Git status and Nexus health before changing it. Preserve unfinished worktrees and the local database. A recorded plan, milestone or past release is context only. Follow the owner's current request.

## GitHub Actions costs money

Every GitHub check counts against a small monthly budget. When it is used up, GitHub stops all runs until the next month.

- **Test on the PC first.** Run the checks in [docs/LAYOUT.md](docs/LAYOUT.md#before-handing-work-over) there. `npm test` on this Windows PC covers more than the Linux check on GitHub and costs nothing.
- **Bundle the work into one pull request.** Do not open one for each step or fix.
- A push straight to `main` is not checked on GitHub, so bring changes there through that pull request. Nexus's own verified merges are the exception. They are tested on the PC.
- **Push once, when it is finished.** Do not push to see whether the checks pass. If a check fails, reproduce and fix it on the PC, then push once more.
- Open the pull request as a draft while anything is still open. Drafts are not checked.
- Start **Windows release check** on GitHub only before a release, once.
