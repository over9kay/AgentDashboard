# Working on Nexus

Read [AGENTS.md](AGENTS.md) first. It holds the project instructions.

## GitHub Actions costs money

Every GitHub check counts against a small monthly budget. When it is used up, GitHub stops all runs until the next month.

- **Test on the PC first.** Run the checks in [docs/LAYOUT.md](docs/LAYOUT.md#before-handing-work-over) there. `npm test` on this Windows PC covers more than the Linux check on GitHub and costs nothing.
- **Bundle the work into one pull request.** Do not open one for each step or fix.
- A push straight to `main` is not checked on GitHub, so bring changes there through that pull request. Nexus's own verified merges are the exception. They are tested on the PC.
- **Push once, when it is finished.** Do not push to see whether the checks pass. If a check fails, reproduce and fix it on the PC, then push once more.
- Open the pull request as a draft while anything is still open. Drafts are not checked.
- Start **Windows release check** on GitHub only before a release, once.
