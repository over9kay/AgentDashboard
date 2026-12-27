# Nexus 3.9 Professional Edition

Returning to this project after a break or starting a new chat? Read the [project handoff](HANDOFF.md) for the current state, recovery steps and code map. Build, test, CI and supported-runtime details are in [docs/LAYOUT.md](docs/LAYOUT.md).

## What's new in 3.9

Nexus 3.9 came in four steps. The first one is a calmer daily screen. None of it needs a setting.

- **The view switcher stays put** — **Map**, **Task Board** and **Chat** are in the same place at the top left of all three views, so you can click back and forth.
- **Zoom far out** — The map zooms out to 3%. Far out, each task is a block in the color of its status, and the coordinator's globe stays large enough to find. The mouse wheel also zooms the map while the pointer is over a visualizer.
- **Folded lists** — **Team library** and **Role settings** on **Agents → Profiles** open when you need them and stay as you left them.
- **One Project section** — What waits for you, the changes, the merged work, files, resources and memory are behind one icon. A number on it counts what waits.
- **Same project after a reload** — Nexus opens the project you used last, on This PC and in Remote.
- **Simple or technical answers** — A switch in **Chat** sets how the coordinator writes to you. **Simple** is the default.
- **Steadier starts** — A builder no longer fails because another run is being merged into the project folder at that moment.
- **Help & Tutorial** — Every lesson was compared with the screens and corrected. Four lessons are new.

The second step lets workers test their own work. All of it is off until you set it up for a project under **Settings → General** on This PC.

- **Checks workers may run** — A Claude worker runs the commands you saved, repairs what failed and asks again [before it hands over a change](#checks-workers-may-run).
- **Browser tests** — Nexus can run the project's own [browser tests](#browser-tests) on every change. A change that breaks them does not merge.
- **Pictures of changes** — Nexus photographs the pages of a project [before and after a change](#pictures-of-changes), for you and for the reviewer.

The third step brings Nexus to your phone. All of it is off until you switch it on at your PC. [Decide from your phone](#decide-from-your-phone) explains the switches.

- **Read and approve changes** — Open a finished change on the website, look at its pictures, read all of it, then approve it, decline it, send it back or retry the merge.
- **Answer permission requests** — Allow or deny what a worker asks for. A clock shows how long the worker still waits.
- **Yes by fingerprint** — Pair your phone with the PC once, and it confirms each yes to a permission request with your fingerprint, face or PIN. If you prefer, the website sign-in alone is enough.

The fourth step adds two ways to let Nexus work for you:

- **Scheduled jobs** — Nexus gives the coordinator a text at a set time, for example every weekday at 09:00. You find the jobs under [Timeline → Scheduled](#scheduled-jobs), on This PC and in Remote.
- **Several models on one task** — Two or three models try the same task, a reviewer compares their attempts and you [choose one](#several-models-on-one-task). It uses about as many times the tokens as there are attempts.

## What's new in 3.8

Every new way of working is off by default and set per project in the [Delivery panel](#faster-verified-delivery). With all of them off, Nexus schedules, integrates and recovers work as in 3.7.

- **Parallel reviews and batches** — Up to four independent reviews run at the same time, and up to eight unrelated changes can be tested together. The branch still advances one verified step at a time.
- **Separate time limits** — Waiting for integration and reviewing get limits of their own, so queue time no longer counts against a builder.
- **Scheduling** — Start the tasks that unlock the most work first, and hold new builders while integration is behind.
- **Adaptive effort** — Effort follows the type of work, and sensitive changes get a stricter review. The model never changes.
- **Dependency reuse** — Verified npm installs are copied from a local store instead of being installed again.
- **Bounded automatic resume** — After a restart, Nexus compares interrupted runs with Git and can resume the safe ones within a fixed limit.
- **Stages and estimates** — Mission Control, the Activity drawer and Active Runs show where a run is, why it waits, an estimate and what happens next. This display needs no setting.

**Still here from 3.7** — The view switcher, the Activity drawer, the coordinator's **All threads** visualizer, **Density**, failure kinds with bounded recovery, the model and effort a run used, guidance delivery states and **Version and compatibility**. The sections below describe them.

Use [Studio → Nexus](https://stats.liquidbrain.games/nexus) as your everyday dashboard. Windows starts the engine in the background when you sign in. The supervisor restarts a crashed engine. The computer must be awake for local work. Cloudflare checks and rollback continue independently.

- **This PC** gives the owner the complete local dashboard inside Studio. Local folders, approvals, logs, project memory, configuration and patches use the loopback connection. Click the Nexus logo for the Studio menu.
- **Remote** has limited controls. You decide on the PC whether it may also [show and approve changes and answer permission requests](#decide-from-your-phone). On the paired PC, select **Remote → Connect this PC** and allow the browser's local connection prompt if needed. The connection choice is remembered in this browser.
- **PC offline** keeps cloud monitoring available. Use **Start Nexus on this PC** to start the installed engine. You can also double-click **Start Dashboard.cmd** in this folder. Pass `--no-browser` to start silently or `--local` for the [offline interface](http://127.0.0.1:4782/).

On a fresh checkout use Windows x64, Node 26.13.1 or later in the 26.x series installed in Program Files, Git with a configured commit identity, a signed-in Codex installation and Microsoft Edge for tests. Run `npm ci`, `npm run build` and `npm start`. The app uses the Codex account on this computer. Real agent runs consume account quota.

On the paired PC run `.\desktop-setup.ps1` from the trusted, fixed installation directory to register the current user's sign-in action and the `orbit-desktop` launch link. Both use a fixed hidden launcher that ignores all URL arguments. Run `.\desktop-setup.ps1 -Uninstall` before moving the folder or to remove both registrations. Sign out to stop the background processes. Do not edit startup files from an untrusted branch.

Studio frames only `/desktop` on 127.0.0.1 port 4782. Every 30 seconds the frame requests a fresh random challenge. The owner route exchanges it with the paired engine for a single-use grant valid for 30 seconds, bound to that challenge. Without a valid grant the frame never mounts. Failed renewal closes local access after 95 seconds. The browser sends no local controller commands through Studio. To check this flow, build both editions and run `node desktop-smoke.mjs` with the website checkout alongside this repository.

## Find your way around

Hover over the sidebar for labels and use the pin to keep it open. On smaller screens the six destinations appear in a row. The sidebar remembers the last tab for each project in this browser. Use Left and Right on a focused tab to switch, or Home and End to jump to the first and last tab.

Mission Control has no separate tab row. Its three views share one compact **Map / Task Board / Chat** switcher, which stays in the same place at the top left. Other sections keep their tab row above the page.

| Section | Tabs and shortcuts |
| --- | --- |
| Mission Control | Use the switcher at the top left. Map shows the full graph with the Activity drawer below it. Task Board organizes work by status. Chat brings together the coordinator, plan progress, worker messages and task details. |
| Project | A number on the icon counts what waits for you. The icon then opens Attention, otherwise the last tab. Attention lists decisions, blocked runs and paused queues. Changes lists unmerged builders. Merged includes completed integrations for archived tasks and opens historical records in Timeline → History. Files, Resources and Memory are beside them. Select the CPU, GPU or RAM strip to open Resources. Select a changed file to locate it in the current project. |
| Agents | Profiles shows the working team. **Team library** and **Role settings** below it stay folded until you open them. Active Runs shows elapsed time, models, effort, queue and slot use. |
| Timeline | Roadmap shows Git and planned work. Scheduled holds the [jobs that start at a set time](#scheduled-jobs). Execution shows live events and replay. History stores conversations, tasks, runs and changes. |
| Search | Ctrl+K or Cmd+K finds tabs, actions, tasks, files and conversations. |
| Settings | General contains project controls and, on This PC, the [Delivery panel](#faster-verified-delivery). Deployments manages releases and health checks. [Backups](backup/README.md) shows restore points and alerts across all projects. Connections manages assistant access on This PC. Appearance adjusts theme, accent, density, interface scale, text size, graph density and motion. Help & Tutorial includes illustrated, searchable lessons. |

Appearance and sidebar preferences apply to this browser and site. Reset appearance returns to the defaults. Studio uses the same navigation with a restricted project summary. Open the local dashboard for private details and to edit shared memory. Patches, manual merges and permission requests stay there too until you [open them to the website](#decide-from-your-phone).

Nexus opens the project you chose last. Each browser keeps its own choice, so a phone and the PC can show different projects. On This PC, a browser without a choice of its own opens the project last chosen on the PC. On the PC's own address, `?board=` and a project name open that project. If a project is gone, the first one in the list opens.

### Lazy mode

**Lazy mode** at the top shows only what you need: the map, one plain line for each task and the chat with the coordinator. **Full view** at the top right brings everything back. Each device remembers its own choice. Projects, agents, merge settings and safety checks are the same in both.

- **Say what you want.** The text box is always there. You can go on talking while the coordinator thinks. Your next message waits below the chat and goes out when it is done. After a stop, a failure or a restart it stays there until you press **Send** or **Delete**.
- **One card at a time.** When something needs you, a card appears above the text box. It says what happened and what each button does. If there is more, the number in its corner shows the next one. A card never changes while you read it, and its buttons wake up after a moment, so a quick click cannot hit something that has just come.
- **Finished tasks** show their pictures and one line from the agent. **Add it** puts the change into the project, **Change something** sends it back with your words, and **Show me the code** opens every line. In a verified project, the test runs after you press **Add it**, and the change is added only if it passes.
- **Permissions** need two clicks, **Allow once** and **Yes, allow once**. **Explain it to me** says in plain words what the command does. It reads the command itself, not what the agent says about it, and decides nothing. A request ends as a no when its time is up. You set that time under **Settings → Connections**.
- **Select a task** on the map or in the list to ask about it, stop it or try it again. On This PC you can undo a change there. Nexus prepares the undo as a change of its own and asks you before it is final.
- **On a phone**, **Overview** and **Talk** at the bottom switch between the map and the chat. What you may decide there follows the switches under **Settings → Connections**.

## Start a mission

1. Choose **+ Add project** in the top project list or **Settings → General**. Open an existing folder, import from GitHub or create a new project. Review and commit the files you want to share with agents before starting. Nexus requires a clean branch. Untracked files, ignored dependencies and uncommitted changes do not appear in a new worktree.
2. **Project → Memory** stores project conventions, design decisions and known issues. Every agent receives those notes. Keep private credentials out of instructions and project files. Use **Agents** to add profiles and configure roles, instructions, effort overrides, maximum runtime and file scope.
3. Choose **Chat** at the top left. Choose the coordinator model and effort there, and set worker defaults in the header. Both default to GPT-6.3 Astra Lite on new installations. The selected project keeps its own choices. Existing runs retain the settings they started with.
4. Ask a question or describe a change. Leave **Start proposed tasks automatically** off to review up to 24 proposed steps first. Select a step in the chat to see task details. The coordinator then asks whether it should start them. Say **yes**, or choose **Run parallel** or **Run in order** on the **Map**.
5. Pan, zoom, filter and fold the **Mission map**. Select a step to edit prerequisites, inspect its criteria or create a subtask. Parent links group steps. A dependency controls when a step can run. Drag a role from the **Agents** tab of the Activity drawer onto a step, or use that tab's task picker and **Assign**. Both open **Assign agent**, and nothing starts until you confirm there. A task allows one builder at a time and additional read-only agents. Use child tasks for separate writing assignments.
6. Select a live run to see its plan, diff and activity, steer the agent or stop the run. Open **Project → Attention** for decisions, blocked work and time-limited permission requests. Approval can allow a one-time exception to the worker sandbox. Review the command first. Background alerts are opt-in and require browser permission and an open page.
7. **Project → Changes** and **Project → Merged** show patches, changed lines, test results, reviewer reports and rollback controls. Click a diff line to attach a comment to guidance for an active or resumable worker. A rollback creates a new, unmerged revert for inspection. It never resets the target branch. **Timeline → Execution** replays recorded task snapshots without modifying files. **Project → Resources** shows reported tokens, rate limits when available, slots, host CPU, GPU and RAM. Token limits stop new work when reported usage reaches the threshold. In-flight work may exceed it.

## Talk to the coordinator

| What you want | What to do in Chat |
| --- | --- |
| Explore an idea | Ask “How would you make the search results easier to scan on a phone? Give me options first.” |
| Plan a change | Say “Plan the compact layout and add a mobile regression test.” Ask follow-up questions and check the proposed steps. |
| Start a new proposal automatically | Before sending a request, check **Start proposed tasks automatically**. Review the project and publishing settings in the confirmation prompt. Confirm only if you want Nexus to queue the newly proposed steps. |
| Start, pause or stop work | Say “start”, “pause everything”, “continue” or “stop everything”. See [Say it instead of clicking](#say-it-instead-of-clicking). |
| Know what is going on | Ask “What is happening right now?” The answer comes at once and lists every open task with one line about it. |
| Change work that is already on the board | Say it as you would to a person: “Try the search task again, but look in the archive too” or “Stop the logo and take the old menu task off the board.” |
| Guide work in progress | Ask “Tell the frontend agent to keep the search field visible while scrolling.” Or choose one worker or **All active agents** in the recipient selector and send your instruction directly. |

You can keep talking to the coordinator even when all worker slots are occupied. Check each worker’s delivery receipt under **Guidance**, which also counts how many were sent. **Sent** means the active worker accepted the message. **Queued** means Nexus will pass it to the same assignment on its next turn before integration. It becomes **Sent** only when that turn starts, or **Failed** if the run ends first. Codex App Server supports live delivery. Claude and Codex CLI use the next turn. **Unsupported** and **Failed** show a reason, for example a pending permission request or an unconfirmed delivery. Nexus never resends guidance by itself. Check **Agents → Active Runs** before resending.

**Simple** and **Technical** below the message box set how the coordinator words its answers. **Simple** is the default: everyday words, short sentences, what happens next and what it needs from you. **Technical** is precise and names files and commands where that helps. The choice counts for every project, on This PC and in Remote, from the next answer on. It never changes the instructions for workers, so the switch is hidden while a worker is the recipient.

### Say it instead of clicking

You can run a project from **Chat** in your own words, typed or dictated. Capital letters, full stops and small words such as “okay” or “please” make no difference.

- **A few words act at once**, also while the coordinator is still thinking. **Pause** lets agents finish and starts nothing new. **Continue** lets the project go on and asks about work you stopped during the last day. **Stop** ends everything that runs, keeps what was done so far and pauses the project. **What is happening?** tells you the state of every open task.
- **Anything that starts or changes work is a question first.** Nexus names the exact tasks and says what happens to finished changes, for example “Shall I start "Add a contact page"?” Say **yes** or **no**, or use the two buttons below the question. **Start** and **try again** ask in the same way.
- **Longer messages go to the coordinator.** It works out which tasks you mean and can suggest to start, retry, stop, finish, remove or archive them, or to pass your message on to an agent. It cannot do any of this itself. Nexus checks the suggestion, asks you in its own words and acts only on your yes. An agent gets your own message, word for word.
- **A yes counts once**, for the newest message only and for one day. If something about the question has changed since you read it, Nexus asks again instead of guessing. The text of a scheduled job and other assistants can never answer for you.
- **Some things stay with their buttons:** approving a finished change, answering a permission request and choosing models or effort. Removing a task and marking it as done need This PC. Trying again from the website needs the review switch under **Settings → Connections**.

On **Map**, **Run parallel** queues all eligible planned and retrying work for this project, including earlier tasks. **Run in order** queues the same work one worker at a time. Both respect prerequisites. Check the project’s merge, GitHub push and deployment settings before starting work.

## Scheduled jobs

A job is a text for the coordinator with a time. When the time comes, Nexus sends the text as if you had typed it in **Chat**, so everything that comes out of it goes through the same checks, reviews and approvals as your own requests.

- **Create one** under **Timeline → Scheduled → New job**. It can run every hour, every day, on weekdays, once a week, once at a set time or only when you press **Run now**. The times follow the clock of the PC. A project can hold 20 jobs.
- **Choose what happens to its tasks.** **Propose the tasks and wait for me** leaves them planned until you start them. **Start the tasks automatically** queues them at once, as **Start proposed tasks automatically** does in Chat.
- **When the PC was off**, the job runs once as soon as Nexus is back. Only the latest missed time counts, and nothing older than seven days. If the restart left the project's queue paused, the job waits and runs once after you press **Resume**.
- **When a job cannot run** for another reason, because the project is paused, its budget is used up or the job's last run is still working or waiting for you, that time is skipped and the next one counts. A job for one set time stays due instead and starts when the reason is gone.
- **History** on each job shows its last 30 runs with their result, or the reason why one was skipped. The switch turns a job off and keeps it. Removing a job keeps the tasks it created.
- **In Remote** you can do all of this too. File names in a job's text show as `[path]` there. Keep each `[path]` in its place when you edit the text, and the names stay as they are.

## Working visually

- **Mission map** — Drag cards, the coordinator or starter shortcuts to arrange the map. The coordinator is a slowly turning planet with two moons. Every agent at work circles it as a satellite in the color of its role: it takes off when the agent starts and lands when the agent is done. The planet turns faster as the workload grows and has a gold ring while the coordinator is planning. Open the coordinator’s three-dot menu to set its model and effort. Right-click or long-press a card, the coordinator, the background or a connection. Add a child task, a linked note, a group or a prerequisite. Drag a connection to empty space to create a step. Notes supply context. Decision and milestone nodes wait for a person. Verification nodes run the configured checks on a detached copy of the combined revision. They require a verified project.
- **Zoom** — Scroll, pinch or use the map controls, from 225% down to 3%. Below 50%, a card shows its title and status. Below 15%, it is a plain block in the color of its status. What runs, is in review or needs attention is bright there, and everything else is dimmed. The coordinator's globe shrinks slower than the cards and gets a ring, so you can find it on a large map. **Fit map** shows the whole project, as far as 3% allows.
- **Workflows** — Select multiple nodes with Shift. Save the selection as a workflow, or start with a built-in template. Use focus, folding and automatic layout to manage large plans. Undo and redo apply to layout changes. Removing nodes from the active map archives them.
- **Task Board** — Every task has one plain line about what is happening: what the agent is doing, what the task waits for or why it needs you. Below it are the agent and the time. **Details** opens the task. On a phone, **In progress** and **Needs attention** come first.
- **Timeline → History** — In **Chat**, choose **New conversation** to save the previous chat or **History** to find earlier conversations. Continue a saved chat, restore a task or duplicate it with a fresh status. Archive completed tasks in bulk. Automatic archiving is optional and skips pinned tasks and work that is still needed. Permanent deletion requires the local dashboard and confirmation. Archiving never rewrites Git history.
- **Timeline → Roadmap** — Use the graph to follow branches, merges, tags, milestones and tasks. Drag to pan, scroll or pinch to zoom, or use the plus and minus controls. Click the percentage to reset or Fit roadmap to see the loaded history. Select a commit to inspect changed files. Load older commits as needed. The time scale compresses quiet periods. Dated plans appear beyond Today and undated tasks stay in a separate list.
- **Project → Files** — Select a rectangle to inspect a folder or file. Area represents file size. Include dependencies, build output or Git metadata with the filters. Storage snapshots and worktree totals help explain changes. Scans skip links and sensitive names and flag incomplete results. An optimization request creates a task for review.
- **Search** — Press Ctrl+K to find tasks, conversations, files, bookmarks and commands. The illustrated guide covers each view.

## Watching activity

**Settings → Help & Tutorial → Activity** has illustrated lessons for everything below. Every chart is built from recorded tasks, runs and events. Missing times and counts stay unknown and are labeled. Nothing in the charts is estimated. Estimates appear only as text labeled **Est.**, as described under **Stages, waiting and estimates**.

- **Stages, waiting and estimates** — Nexus records how long each attempt spends on work, installing, queueing, testing, review and publishing. Three places use these records, on This PC and Remote. Runs from before 3.8 have none and look as before.
  - **Mission Control** shows one line above the map while work runs or is queued. It counts the runs that are waiting, testing, in review and publishing and estimates the time left. It also says when the queue is paused. On This PC it adds **New starts slowed · integration is behind** while new builders are held.
  - **Activity drawer** adds the runs waiting to integrate and the estimate to its bar. Each live run, and the newest run of a task that needs attention, has a line with its stage, queue position, waiting reason, estimate and next action.
  - **Agents → Active Runs** shows the time per stage, **Position 2 of 3**, the waiting reason, the estimate and **Next:** with the next action. **Cancel wait** stops the waiting run after a confirmation and keeps its worktree.
- **How estimates work** — An estimate is a range labeled **Est.**, taken from the recorded durations of this project's successful runs in the same role. Fewer than three such runs give no estimate. Three to seven give a wider range marked **(rough)**. An open approval also leaves the estimate out. A paused queue or a reached token limit does so only for the project estimate and for queued tasks. A live run keeps its own estimate in **Active Runs** and the **Activity** drawer, because that depends only on the run's own waiting and approval state. An estimate is a guide, not a promise: overlapping file scopes between queued tasks are not taken into account.
- **Task activity graph** — Task and verification cards on the Mission map show the last 60 seconds in twenty 3-second steps. Each point counts recorded task events such as state and phase changes, commands, file updates, messages and approvals. Token usage and other bookkeeping are excluded. The number shows events per minute, or the successful run’s duration in minutes and seconds when available. Colors identify agent roles. A pulsing dot means **Active**, with an event in about the last 15 seconds. A running task without one is **Quiet**, and its connector light stops. A dashed baseline with `—` means history is unavailable. `≥` means the start of the window has left the event feed, so the count is a minimum. Completed, failed, stopped and blocked tasks freeze on the 60 seconds before their recorded end, marked by a solid line at the right edge. `#2` and dotted lines mark retries. The graph ignores the pointer and has a screen reader summary.
- **Other nodes** — Group bars count completed steps, including folded children. Milestones and decisions show prerequisite progress. Notes show their parent’s status when linked. The coordinator's planet shows when it is planning and which agents are at work.
- **Activity drawer** — Docked below the mission map, outside the pan and zoom area. The collapsed bar shows active runs, runs that need attention (approvals, failed and blocked) and worker slots in use. Zero counts are left out and `—` means slots were not reported. Open it for three tabs: **Agent runs** (status, phase, model, effort, elapsed time and failure kind), **Execution trace** (recorded commands and results) and **Agents** (the team's worker roles with live load and assigned tasks). **Search** and the status filter apply to the current tab, a note counts rows hidden by the filter and **Clear** resets both. Select a row to open its task. In **Agents**, selecting a role assigns it to the selected task, asks for a task or starts **New task for** that role when no task can take an agent. You can also choose a task and **Assign**, or drag the role onto a task card. Every path opens **Assign agent** for confirmation. Resize with the top handle or its arrow keys. On phones the drawer opens as a sheet. This browser remembers its state per project.
- **Add a visualizer** — Visualizers open from menus. There is no separate Add visualizer button on the map. Right-click a task, a thread between two tasks, the coordinator or empty map space. Choose **Add visualizer** to create a node on the Mission map showing Thread flow. Pick **Thread flow**, **Run timeline** or **File activity** to open a new node directly on that chart. Choose **Focus in visualizer** to reuse the most recently used node. You can also use the three dots, long-press a card or press Shift+F10 or the Menu key on a focused card or the map. Press Enter, Space or Shift+F10 on a focused thread.
- **Choose tasks** — Open the visualizer from a task to follow it. Thread flow also shows its parent, prerequisites and dependents for context. Open from a thread to follow both ends, or from empty map space to show **All threads**. To select a group, Shift-click or Ctrl-click cards, choose **Add to selection** or press Ctrl+A, then open the selection menu. The selector in the visualizer switches between a single task and All threads.
- **All threads from the coordinator** — On the coordinator, **Add visualizer** is marked **All threads**. It creates one node per project beside the coordinator, linked to it, that follows every thread the map shows and picks up new ones automatically. Asking again brings the existing node into view. Its scope selector can limit it to **Running**, **Planned**, **Succeeded** or **Attention** threads. When filters hide threads, the node shows the hidden count and why. With a status filter, **Reveal** in the node shows all threads and leaves the map filters alone. When the map filter, search, focus or folding hide threads it would show, the map's filter bar shows the count and **Reveal**, which clears those map filters but not the node's own filter. Dropping a task output on it changes nothing. **Stop following** on one thread turns it into a fixed selection.
- **Follow a task** — Drag the task’s output dot to the visualizer. The first drop on an **All threads** node opened from empty map space narrows the chart to one task. The coordinator's node keeps following all threads. Drop more task outputs to compare them. Dotted links show which visible tasks the node follows. Right-click a link to focus on that task or stop following it. These links never create dependencies or start work.
- **Arrange nodes** — Visualizers move with the map when you pan or zoom. The mouse wheel zooms the map over them too. In the expanded view it scrolls the chart. **Fit map** includes them. Drag the header to move a node or its corner to resize it. On the focused grip or handle, arrow keys move or resize and Shift takes larger steps. Pinning locks position and size on the map. Expand or double-click an unpinned header to fill the map temporarily. Restore or press Escape to return. Close a visualizer with **×**. Opening a fifth visualizer replaces the least recently used unpinned one. If all four are pinned, unpin or close one first. This browser remembers the layout per project under a key derived from the project name.
- **Inspect activity** — Switch charts using the tabs, or press Left, Right, Home or End on a focused tab. Select an item or press Enter on it to see what happened, who was involved and when. Use **Previous item** and **Next item**, or the arrow keys, Home and End on a focused item.
- **Thread flow** — Arc segments are threads grouped and colored by role: mint Builders, blue Researchers, violet Reviewers, gold Coordination and grey Other. Curved strands show recorded relationships: dependency (solid), parent (long dash), reviewer handoff (short dash), read-only worktree inspection (dotted) and shared files (dash-dot), meaning the same relative path changed in separate worktrees. Strands are observed relationships, not communication. Nexus does not record agents messaging each other.
- **Run timeline** — Each parallel lane is one run. Bars show recorded work, observed waits (hatched gold), review (violet) and checks (blue). Child reviews and inspections indent under their run with a handoff connector. An hourglass marks a run waiting now, and a live run ends at the **now** line. Grey hatching marks phases older than the recent activity log. Missing starts and ends are labeled.
- **File activity** — Tiles are changed files sized by lines added plus removed, colored by the role with the most contributing runs and labeled with counts such as `+42 −7`. Files without counts get a typical size and a hatched **Line counts unknown** tile. A dashed gold border marks a path shared across worktrees. Up to 48 tiles appear, with smaller files grouped. Private paths are hidden and counted.
- **History, motion and privacy** — Charts cover what the board still holds: the newest tasks, the latest runs and the recent event feed. Each chart notes what was left out. Reduced animation intensity, or System with reduced motion on the device, stops pulses and travelling lights and keeps a still dot. This PC shows paths, line counts, shared-file links and detailed phases. Owner-only Studio Remote receives sanitized activity. It omits shared-file links, shows only sanitized phases and counts working-file updates per run without file names or line counts. Its shorter event feed makes `≥` and `—` more common.

## Adding a project

| Choice | What happens |
|---|---|
| Open local folder | Paste the absolute path of your existing Git root. Nexus reuses it and detects a GitHub origin. In an unversioned folder, choose **Initialize Git if needed** to create an empty initial commit. |
| Import from GitHub | Download the repository into a separate checkout on the PC. This also works from Remote mode. |
| Create new project | Enter an unused full path such as `D:\Projects\MyGame` under an existing directory. Nexus creates that folder and starts an empty Git repository on `main`. |

Use **This PC** for both folder choices. Under **GitHub connection** you can supply an existing repository URL or create an empty private repository using your GitHub sign-in on this PC. Nexus preserves an existing origin. Linking a URL neither checks access nor transfers files. If GitHub setup fails, the local project stays registered. Retry under **Settings → General → GitHub**.

Commit the files you want agents to use. For an empty GitHub repository, make an initial push from your trusted checkout. If the remote already has commits, check that the histories match before enabling publishing. The automatic push requires a matching branch tip. **Review project settings after adding** opens verification and publishing controls.

### Importing from GitHub

1. On the local dashboard or in owner-only Studio, choose **+ Add project → Import from GitHub**. Paste the repository root URL, for example `https://github.com/octocat/Hello-World`. The `.git` suffix is optional. Give it a display name if desired. URLs for files, branches, other hosts or embedded credentials are rejected.
2. Nexus uses the PC's Git for Windows and Git Credential Manager. For a private repository the active account needs read access. Complete any sign-in or organization access approval on the PC before importing. Keep tokens out of URLs and display names.
3. Nexus clones the default branch into `GitHub\<owner>\<repo>` in the folder that contains the installation. It uses a numbered folder if needed. The clone runs in the background. Recent imports show progress and failures. Repeating an in-progress request tracks the same job. Repositories already linked to a board are rejected. An empty repository needs an initial commit before worktrees can start.
4. New projects, including locally added folders, appear automatically in the owner's Studio selector. GitHub imports open once the checkout is ready. An import can use a coordinator turn to plan missing tests. It starts no builders, installs no packages, initializes no submodules and makes no push. Review the project before running checks or tasks. A clone is a local checkout. It does not configure continuous GitHub sync.
5. Nexus inspects the committed files in a newly added project. If it finds a supported suite, it sets **Verified automatic**. No repository code runs during discovery. You can plan tasks immediately and manage the test suite from Studio.

## Automatic verification

- Open **Settings → General → Project verification** on the PC or in owner-only Studio. **Detect tests** reads tracked files again. A scan preserves custom settings and an already chosen suite. Use **Apply** to select another supported suite. Existing project policies stay in place until you change them.
- When supported, Nexus prefers a dedicated `verify:orbit` script. Other options include npm verification and test scripts, TypeScript checks with tests, built-in Node tests, Python unittest or pytest, Go and Cargo tests. Detection requires evidence of tests. Unsupported script chains, interactive harnesses and oversized scans may require a different suite.
- **Test now** runs the selected setup and checks on the latest committed revision in a detached worktree. Use a clean branch. Checks execute project code in the Windows Codex sandbox and never have internet access. For managed Node checks, Nexus runs offline npm CI with install scripts disabled. If packages are missing it can fetch public npm archives by verified SHA-512 digest from a committed v2 or v3 lockfile. With no lockfile, ordinary npm version ranges can use a temporary lock resolved in isolation and removed after installation. Commit a lockfile for reproducible builds. The existing stock offline setup also gets cache repair. Custom setup commands retain their existing behavior. They reach the internet only if the Codex settings on the PC allow it (`network_access` in Codex's `config.toml`), so whatever a check needs from there has to come with the setup.
- For managed Python checks, Nexus stages the installed interpreter and pip, fetches public wheels from PyPI, then installs offline into a temporary directory. It supports simple version requirements in root `requirements.txt`, `requirements-dev.txt`, `requirements-test.txt` and `[project].dependencies` in `pyproject.toml`. pytest is added for pytest suites. Cleanup follows verification.
- Automatic downloads reveal requested package names and versions to the public registry. Use trusted projects. Private package sources, custom npm registries, native builds, alternative managers and missing toolchains can require manual setup. This PC uses Node with bundled npm in Program Files and per-user Python 3.11–3.14 with pip and simple paths. Go and Rust checks still require their offline toolchain and dependencies.
- For an unrecognized committed code project Nexus asks the selected coordinator to choose a focused Node or Python check using only file-type counts and manifest flags. **Ask coordinator** retries on unconfigured projects. Review the planned Developer task and choose **Create & verify tests**. The builder is restricted to the proposed test file. Its code must pass verification and independent review before merging. Changes to other files are blocked. You can also choose a manual starter when offered. Empty projects need committed files first.
- **Settings → Help & Tutorial** opens the illustrated lessons. Use the contents, Next and Previous, or Escape to close the guide. It works in local Nexus and owner-only Studio.
- Every automatic merge tests the combined candidate again and requires independent review. Failed checks, missing suites and rejected reviews keep the branch unchanged. Studio receives the result and a short explanation. Inspect detailed logs on the PC. Custom shell commands remain local.

Three parts of **Settings → General** on This PC add to this for the selected project: checks that workers run themselves, the project's own browser tests, and pictures of its pages. All three are off until you set them up. A project without them works as in 3.8.

### Checks workers may run

A Claude worker has no command line. With an approved list it can still test its work before it hands over a change.

- Under **Checks workers may run**, choose a command found in this project or **Add a check** with a name, a command and a limit of 1 to 30 minutes. A project can have 12 of them. **Save checks** shows the new commands and asks whether you trust them. Every saved list includes the configured project check as `check`, and you can save that one alone. Until you save a list, workers run no checks. Remove all entries and save to go back to that.
- The worker ends an answer with one line `CHECK <name>` for each check it wants. Nexus compares the name with the approved list, runs the saved command and starts the worker's next turn with the results. An unknown name runs nothing. A run has 12 checks. Changes to the list count for builders that start afterwards.
- A check runs in the task's worktree, in the same Windows sandbox as the merge check, with the project's dependencies and without internet access. A check can write only in the task's worktree. A check that changes files, such as a formatter, therefore changes the worker's own copy. New files that a check makes and Git does not ignore, such as a report, are removed again, so they do not merge with the change.
- The run's **Activity** tab lists every check with its result and duration. A passed check does not replace the project check or the independent review of a merge.
- Codex builders run commands in their own sandbox as before and do not use this list.

### Browser tests

Nexus looks for browser tests when a project has a configured check: a `playwright.config` file with `@playwright/test` among the development dependencies, or a package script named `test:e2e`, `test:browser`, `test:ui`, `e2e` or `smoke`. It then asks once under **Project → Attention**: **This project has browser tests. Run them on every change?** Change the answer under **Settings → General → Browser tests**.

- When they are on, they run after the project check on the same candidate and before the review. A change that breaks them does not merge. **Return failed checks to the builder for repair** works for them as well.
- **They use the Edge installed on the PC.** The tests have to open it with `channel: 'msedge'`. Nexus never downloads a browser. Edge cannot start its own sandbox inside the Windows sandbox. Playwright switches it off by default. Other tools need the argument `--no-sandbox`.
- They always run without internet access. Pages served from `127.0.0.1` work on the paired PC. Some Windows versions block that address in the sandbox too. Tests that serve their own pages then fail with `EACCES`, so leave browser tests off there. Each run gets an empty temporary folder of its own and `CI=1`, so that the usual tools start their own server.
- They have ten minutes, and only one suite runs at a time on the PC. Files that they leave behind have to be ignored by Git.
- When a check or a test suite ends, Nexus ends every program it started. A page server that you started yourself keeps running. If it uses the port of the tests, they can look at its pages instead of the new ones, so stop it or give the tests a port of their own.
- They do not run for **Direct automatic** merges, nor in a project without a configured check. The panel says so.

### Pictures of changes

Nexus can photograph the pages of a project before and after a change, so that you can judge it at a glance.

- Under **Pictures of changes**, check the suggested folder, pages, screen widths and day or night, then turn on **Take pictures of every change**. If the pages have to be built first, choose the approved check that makes them under **Made by**.
- Nexus takes the pictures with the Edge installed on the PC once the checks of a candidate have passed. With **Manual** merging it takes them before the change waits for your approval. **Direct automatic** merges take none. Both pictures come from a fresh copy of their version, so pages that are not committed need the check that makes them. Pictures never stop a merge.
- A small camera on the task card opens the **Pictures** tab of the run. The views that changed come first. Choose a picture for its full size and switch between **Before** and **After**. An independent reviewer gets the changed pictures too.

  | Mark | Meaning |
  | --- | --- |
  | Changed | The two pictures differ. |
  | Same | The two pictures are identical. |
  | Moves by itself | The page never stands still, such as a game, so its pictures always differ. |
  | Not compared | One of the two pictures is missing. The reason stands below. |

- The pages are the project's own code. Edge opens them in its own sandbox and can reach only a small server that hands out the chosen folder. They reach neither the internet nor other programs on the PC, so whatever they load from other sites is missing in the pictures.
- Pictures stay in `.state-pictures` beside the database for 30 days and take at most 200 MB. They are not part of backups or Git.

## Choosing models

- **Agents** lets you pin a model and effort per worker profile, including the independent Reviewer. A pin takes priority over a task choice. Otherwise an assigned worker uses the task choice or the header default. An extra worker from another profile uses its own pin or the default. Resuming a run retains its original model. [Adaptive effort](#adaptive-effort) can choose the effort where nothing is pinned or set on the task. It never changes the model.
- Enable **Mixed** to let the coordinator select a model and effort per new step from Astra, Claude Sonnet, Claude Opus, Claude Fable and the current worker default. Exact Claude versions are offered only when the team already uses them, as its worker default, its coordinator model or a profile pin. Turning this off keeps existing choices. Open a task to inspect its assignment before starting work. A profile change clears that task's choice. Switching the coordinator model clears the old provider thread but keeps recent Nexus chat and project context.
- Claude uses the signed-in native Claude Code installation at `%USERPROFILE%\.local\bin\claude.exe`. Run `claude auth status` locally to check it. Selecting Claude or enabling Mixed can send instructions, recent conversations, project notes, reports, files or patches to Anthropic. Keep secrets out of the workspace and instructions. Claude uses its own account limits. Nexus does not switch providers after an error.
- Claude receives file search and read tools. Only builders get Edit and Write. The adapter disables shell tools, slash commands, external MCP servers and session persistence. The CLI enforces these permissions without Windows process isolation. A Claude builder can still test its work by asking for the [checks you approved](#checks-workers-may-run). Use Codex for tasks requiring other commands or live steering. Nexus runs configured verification separately. Claude review requires a complete text patch up to 180,000 bytes. Use a Codex reviewer for binary or larger changes.
- **Claude Fable** runs through the same signed-in Claude Code installation. The account must have access to Claude Fable. Choose an effort of `low`, `medium`, `high`, `xhigh` or `max`. Higher effort takes longer and uses more quota. Selecting Fable asks for consent to send instructions, conversations and project files to Anthropic. If access is missing or a request fails, the run stops with an explicit error. Nexus never falls back to another model. Fix access or choose a different model, then retry.
- **Claude families and exact versions** — The model lists group Claude entries under two labels:
  - **Claude · follows Claude Code** holds Claude Sonnet, Claude Opus and Claude Fable. Each runs on the version Claude Code currently maps that name to. The note for the selected model adds the version it last ran as in this project, once a run has reported one. Built-in team presets stay on these family entries.
  - **Claude · exact version** holds eight built-in ids: `claude-sonnet-5-6`, `claude-sonnet-5-5`, `claude-opus-5-6`, `claude-opus-5-5`, `claude-opus-5`, `claude-fable-5-2`, `claude-fable-5-1` and `claude-fable-5`. Nexus passes the chosen id to Claude Code. If any reported model is not that version, the run fails as a **Provider** failure and Nexus never retries it on another model. A dated snapshot of the same version, the id plus an 8-digit date, counts as that version. In Remote mode the hosting site may accept only the Claude families. Then choose the exact version in **This PC** mode. Remote shows that choice afterwards.
- **Adding a newer Claude version** — List its id in a JSON array in `%LOCALAPPDATA%\Orbit\claude-models.json`, for example `["claude-opus-5-7"]`, or in the file named by the `ORBIT_CLAUDE_MODELS` environment variable. An id is `claude-sonnet`, `claude-opus` or `claude-fable` followed by version numbers, joined with hyphens. Nexus accepts at most 16 ids and ignores invalid ones. The engine reads the file when it starts, so restart Nexus after a change. Your Claude account still needs access to the version. An older dashboard or Studio bundle lists versions under the family name until it is refreshed.
- **Model and effort used** — **Agents → Active Runs** shows the requested model, what the provider reported about it and the effort, with their source: **Reported by provider**, **Model reported · effort as requested** or **As requested**. A confirmed exact version gets an **Exact** chip and **Exact version confirmed**, with the snapshot date when the provider reported one. A family entry shows **Followed Claude Code · ran as** and the reported version. A different model shows **Requested … · provider reported …** in gold. The Activity drawer's **Agent runs** tab shows the same model, chip and evidence with the requested effort, **Model unavailable** when none was recorded and **Configured check** for verification runs. If a provider reports a model other than the requested one, the run fails as a **Provider** failure. There is no model fallback. If it reports a different effort, the run keeps the requested effort and Nexus logs a notice. Codex requires the reported model ID to match the requested ID exactly.

### Several models on one task

Not sure which model suits a task? Let two or three of them try it and compare the results.

- On This PC, add or edit a builder's task that has not started and check **Try with several models**. Choose a model and an effort for each attempt. The form states the expected usage, and Nexus repeats it before the task starts.
- Start the task as usual. Each model works in its own worktree and takes a worker slot. Every attempt gets the project check, and the browser tests and pictures if the project uses them. The task card counts the attempts that are done. An attempt that has not started waits while the queue is paused, also after a restart. The card then says **Queue paused**, and **Resume queue** starts it.
- When none works any more, the project's Reviewer compares the changes and recommends one with its reasons. It is a recommendation only: nothing merges until you choose. Without a Reviewer, or when it gives no clear answer, you compare them yourself.
- **Project → Attention** and the task card then offer **Compare attempts**. It shows the attempts side by side with their check, their size, a picture of the page and the change itself. **Choose attempt** hands one on to the normal check, review and merge of the project. With **Manual** merging, your choice approves the merge. The worktrees of the others are removed. You can still read them under **Project → Changes**, but an attempt you did not choose cannot be continued or merged.
- **Choose none** throws all attempts away and stops the task. **Stop the attempts** ends what still works, and you can choose from what is done.
- In Remote you see the comparison and can stop the attempts. To choose there, switch on **Review and approve changes from the website** under **Settings → Connections** on This PC. You then read the complete change before you choose it.

## Team presets

A team preset bundles worker and Reviewer models, effort, builder routing and restrictions. Open **Agents → Profiles → Team library** to see all teams. **Settings → Help & Tutorial → Team presets** has illustrated lessons.

| Built-in team | Intended for |
|---|---|
| Default | Your original setup, captured once and kept permanently. Apply it to return a project to where you started. |
| Quick fixes | Small, focused corrections. |
| Feature development | New functionality with balanced building and review. |
| Complex engineering | Changes that cross several parts of a project and need more effort. |
| UI & design | Layout, styling and accessibility work. |
| Game development | Gameplay and engine code. Checks must still not launch games or interact with the desktop. |
| Debugging | Reproducing a problem, finding the cause and confirming the fix. |
| Research & planning | Investigation and plans before anyone builds. |
| Maximum quality | Highest effort and strictest review. Uses the most quota. |
| Economy | Routine work with low usage. |

- **Preview & apply** lists every setting and restriction a team would change before you confirm.
- **Applying** a team creates a working copy for the selected project only. Other projects keep their own teams. Customizing the working copy never alters the library automatically.
- **Reset to Default** gives the project your original setup again. To drop your changes to another team, apply that team once more. **Save as new preset** stores the customized setup in the library. **Duplicate** copies any team, including a built-in one, as a starting point.
- **Export** writes a team to a file and **Import JSON file** adds one from a file. Review imported instructions and restrictions before applying them. Rename, update and delete custom teams on **This PC**. Built-in teams and the captured Default stay unchanged.
- With **Mixed** builder routing, the coordinator chooses a model and effort for each new builder step. Profile pins still take priority. The **Reviewer** is configured separately, so changing builder routing never changes independent review.
- Switching teams leaves running jobs untouched. They finish with the model, effort and restrictions they started with. Work that starts after the switch uses the new team.

## Integration policies

| Mode | Behavior |
|---|---|
| Manual | Inspect the candidate, then approve or decline. A configured check runs on approval. If the branch or candidate changed, review the new candidate again. |
| Verified automatic | Run the configured test command on the combined revision and require a separate read-only reviewer to approve it. A failed gate retains the work. |
| Direct automatic | Merge after Git checks only. Select this only if you accept skipping the project check and independent review. |

Existing 1.x boards keep direct merging. New projects without a supported suite remain in manual mode until a suite is selected. You can also configure a custom check in local **Settings**. Use trusted noninteractive Windows commands that work inside the sandbox. The setup command runs on new builder workspaces and verification candidates. Checks have a ten-minute timeout. Like builders, they run without write access to shared temporary directories. If a tool needs scratch space, point it at an ignored directory in the worktree. Do not configure foreground games or tests that interact with your desktop. Worktrees isolate edits but do not prevent semantic conflicts. Verify application behavior after integration.

The scheduler observes per-project and global slot limits. A verification reviewer uses the waiting builder's slot. Declared path overlaps delay new builders. Optional profile restrictions check exact relative files or folder prefixes at merge time. They protect the target branch, not the contents of the isolated worktree. Settings and paths chosen by the operator are trusted.

### Faster verified delivery

Open **Settings → General → Faster verified delivery** on This PC. This is the Delivery panel. It belongs to the selected project, and Remote cannot open or change it. Saving requires that the project has no active runs. Switching an option on asks for confirmation.

Every option is off by default. **Turn all off** removes the project's delivery settings and restores 3.7 behavior: one candidate at a time, elapsed runtime limits, team efforts, normal installs and manual recovery after a restart. Stages, waiting reasons and estimates stay visible because they only describe recorded work.

| Option | Suggested values | Effect |
| --- | --- | --- |
| Parallel reviews | 3 at the same time (1 to 4) | Several candidates are checked and independently reviewed at once. |
| Batch integration | 4 changes (2 to 8) | Unrelated changes are combined, tested once and land together. |
| Scheduling | Unlock first on, hold at 4 waiting runs (0 never) | Among tasks of equal priority, the one that unlocks the most work starts first. New builders wait while that many runs wait for integration. Retries, checks and other roles are not held. |
| Time limits | Queue 240 minutes, review 30 minutes | See [Time limits](#time-limits). |
| Adaptive effort | See the [table](#adaptive-effort) | Effort follows the type of work. |
| Recovery | Resume interrupted runs | See [Recovery](#recovery). |
| Dependencies | Reuse verified installs | See [Dependency reuse](#dependency-reuse). |

#### Parallel reviews and batches

Both options apply only to **Verified automatic** merges. They never change these rules:

- The configured check must pass on the exact commit the branch advances to.
- Every change needs its own independent review. The reviewer is never the builder of that change or of another change in the group.
- Integration stays serialized. The branch moves only by a fast-forward to the tested and reviewed commit.
- If the branch moves in the meantime, all check and review results are discarded. Nexus builds new candidates and checks and reviews them again, up to three times per run. After that the run ends as **Needs review**.

With **Parallel reviews**, each change is built on the one ahead of it and gets its own check. With **Batch integration**, one check covers the combined result, every change is still reviewed on its own and one more review covers how the changes work together. The number of simultaneous reviews comes from **Parallel reviews**, or is one when that option is off.

Every review runs in its own checkout of the candidate, with the project's dependencies prepared in the same way as for the configured check. The checkout is removed afterwards. If a reviewer ends without a verdict, for example after a provider error or a refused file access, Nexus requests the review once more before the result counts. A verdict, a review that reached its time limit and a stopped review are never repeated. Preparing the dependencies counts toward the review time limit. With both options off, the review runs in the tested candidate, as in 3.7.

Changes are grouped only when their tasks do not depend on each other and neither their declared scopes nor their changed files overlap. A change to a dependency manifest, a lockfile, `tsconfig.json` or `biome.json` always integrates alone. When a combined check fails, Nexus splits the batch in halves until it finds the change that breaks it. A rejected change goes to **Needs review**, and the changes behind it are built again without it. A rejected batch review sends every change in the batch to **Needs review**.

The single-candidate path of 3.7 remains the fallback. Projects with both options off use it, and so do **Manual** and **Direct automatic** merges.

#### Time limits

Without this option a run's maximum runtime covers everything from its start to its end, including the wait for integration. With it on, only the builder's own work and dependency installation count, up to the moment the run joins the integration queue. The stall limit stays in force. Two separate limits apply afterwards:

- **Queue wait** — A run that waits longer ends as **Needs review** with its work preserved. Use **Retry merge** when the queue is clear.
- **Review** — A review that takes longer is stopped. This is not a rejection and starts no repair. **Retry merge** requests a new review.

A single configured check keeps its ten-minute limit.

#### Adaptive effort

| Type of work | Default effort |
| --- | --- |
| Routine review | Medium |
| Implementation | High |
| QA (a Reviewer-role profile working on its own task) | High |
| Architecture (the Architect profile) | Max |
| Sensitive review | Max |

Other workers use the **Implementation** value. The table applies only where no effort is pinned on the profile or set on the task. The coordinator keeps its own setting.

- **Sensitive areas** — A review counts as sensitive when the changed files, or the task's title and instructions, touch permissions, sandboxing, credentials, data recovery, Git advancement or publication. Add your own paths under **Sensitive paths**, one per line. A batch review is sensitive when any of its changes is.
- **A stricter review for one task** — A task can carry a `review` field with the lowest effort its review may use, and a `sensitive` flag. The coordinator can set both when it plans steps while adaptive effort is on. The task editor has no control for them yet. Both have no effect while adaptive effort is off.
- **Nothing is downgraded silently** — An effort you pinned or set is never lowered, and a sensitive change can raise it. If the model does not offer the wanted level, Nexus uses the next higher one. A table value above everything the model offers falls back to its highest level, and the run shows both efforts.
- **No other provider is brought in** — Nexus considers only the Reviewer of the team the builder started with, then the Reviewer of the project's current team. If neither offers the required effort, no review starts and the change waits as **Needs review** with the reason.

**Agents → Active Runs** and the Activity drawer show why each effort was chosen.

#### Dependency reuse

Nexus keeps finished npm installs in `%LOCALAPPDATA%\Orbit\deps`, or in the folder named by `ORBIT_DEPS`. An install is reused only when the lockfile, `package.json`, `.npmrc`, Node and npm versions, platform and install command are all the same. Every file is copied and checked against its recorded SHA-256 hash. Worktrees never share a file with the store or with each other. A damaged entry is set aside and Nexus installs as usual.

- It covers only the built-in offline npm setup with a committed lockfile whose packages all come from a registry. Custom setup commands, workspaces, linked or local packages and Python always install as before.
- It serves builder worktrees and merge candidates. **Test now** and verification nodes always install.
- User-wide npm settings are not part of the comparison. Clear the store after changing them.
- Nexus does not limit the size of the store yet. To clear it, stop Nexus and delete the folder.

## Recovery

Windows queues built-in npm installs across project worktrees. Builders can work in parallel as soon as their own dependencies are ready. When npm reports EPERM, EACCES or EBUSY inside the worktree’s node_modules, Nexus retries the same offline install in a fresh sandbox up to twice. The run status shows waits and retries. A stop request cancels waiting and backoff. Persistent failures remain visible for investigation. Checks, custom setup commands and errors outside that folder do not use this retry policy.

- **Pause queue** keeps waiting assignments. Active runs continue and can still merge. **Stop run** interrupts one active run. A restart marks interrupted runs for inspection and pauses their queues. Check retained worktrees and any surviving processes before resuming. The **Recovery** option described below can resume some of them for you.
- **Failure kinds** — Every stopped run gets one kind and a summary with paths, keys, tokens and email addresses removed. **Agents → Active Runs** lists them under **Needs attention**, and the Activity drawer's **Agent runs** tab marks them too.

  | Kind | Recovery options |
  | --- | --- |
  | Stalled | Resume the preserved attempt, Retry the attempt, Inspect the run output |
  | Provider | Rate limits and overloads: Retry the attempt, Inspect the run output. Authentication and unavailable models: Inspect the run output, Retry the attempt |
  | Permission | Request operator approval, Inspect the run output |
  | Verification | Rerun the configured checks, Inspect the run output |
  | Interrupted | Resume the preserved attempt, Retry the attempt, Inspect the run output |
  | Unclassified | Inspect the run output, Retry the attempt |

  **Inspect the run output** opens the run. **Resume the preserved attempt** opens the run's existing Resume form on This PC when one is available. Other options are listed as text, with **· automatic** on an option Nexus may take by itself.
- **What is never automatic** — Only a retry or resume can run without you, only after a failed or stalled main run, and only within the project's **Maximum retries**, with no more than three automatic attempts. Verification and permission failures, approval requests and reruns of checks always wait for an operator. Nexus never grants an approval, bypasses a merge gate or switches models. The one opt-in exception is **Return failed checks to the builder for repair**, limited by **Maximum retries**. After a restart, interrupted runs wait for inspection and their queues are paused, unless you switched on the **Recovery** option.
- **Reconciliation and automatic resume** — With **Recovery · resume interrupted runs after reconciliation** on in the [Delivery panel](#faster-verified-delivery), Nexus compares each interrupted run with Git when it starts.
  - Work that already landed is recorded and never merged again. It is published at most once, and only when its passed check and approved review are both on record.
  - Finished work is integrated again with a new candidate, a new check and a new review. Unfinished work continues in the same worktree.
  - The same limits apply: **Maximum retries** and no more than three automatic attempts. Runs you stopped, denied permissions, failed checks or reviews, conflicts, missing work and worktrees Git cannot confirm always wait for you.
  - The queue continues only if the restart paused it and at least one run was resumed. Other queued tasks then start too. A queue you paused stays paused.
  - It covers crashes and forced exits. During a normal shutdown Nexus stops its runs, and a run that ends in time is **Stopped** and stays stopped.
  - Nexus does not look for agent processes that survived a crash. Leave the option off if that is a concern on your PC.
- Retryable connection failures and verified test or review failures use bounded retries. The builder receives the diagnostics. Disable automatic repair or set retries to zero for manual intervention. Git conflicts stay on their branches. Open the run for its path, inspect the files and provide guidance or resolve manually. Do not delete unreviewed worktrees.
- Worktrees are normally under `%LOCALAPPDATA%\Orbit\worktrees`. Use `git worktree list` in the project for inspection. A successful integration removes the worker tree and local worker branch. Unusual cleanup failures appear in the report.
- SQLite data stays beside the server in `.state-orbit.sqlite`. The first run imports the previous `.state.json` without modifying it. One writer owns this state at a time. Stop the service before copying the database and associated WAL files for backup. Activity, command output and agent conversations can contain project details. Keep this folder private.
- The standalone npm Codex child omits the desktop app's MSIX registration flags `CODEX_WINDOWS_REGISTERED_CORE` and `CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY` for Windows sandbox compatibility. No parent settings change. The App Server uses persistent threads. If a coordinator thread is busy when Nexus tries to resume it, Nexus starts a new read-only session with the saved board and recent chat before submitting the turn. Worker sessions and submitted turns are never replayed by this recovery path. CLI fallback is limited to startup failures before a turn starts. Live steering and interactive approvals require App Server.

## Remote and local compatibility

The engine reports a small capability descriptor: a contract version, the model and effort IDs it offers and its feature names. It never includes paths, project names, account data or secrets. This PC and Remote evaluate it with the same rules in `src/shared/contract.ts`.

- **Settings → General → Version and compatibility** shows the dashboard (browser bundle) contract, the engine contract, the status and any missing features or unrecognized models and efforts.
- **Dashboard and engine are compatible** means both use the same contract. **Some features are not available** names what is missing when the engine is one contract version behind or lacks a feature. **Engine version not reported** means an older engine, and everything works as before.
- Only an incompatible engine shows a **Version mismatch** notice outside Settings, with advice such as **Reload this page to get the current dashboard.** or **Update the engine on This PC.** The notice itself can be dismissed with **Hide**, but dismissing it lifts nothing: operations an incompatible peer cannot support are still refused.
- **Contract 3 in 3.9** is shared by all four 3.9 releases. Each release adds the names of the features it brings, and the number stays 3. A dashboard and an engine from different 3.9 releases work together, and the dashboard names what is missing. **Contract 2 in 3.8** added the names of the delivery features.
- A browser bundle from an earlier contract sees a newer engine and shows **Version mismatch: This dashboard is older than the engine**. You can hide the notice and keep working, but controls that need a newer engine are missing from that bundle. The notice ends once the bundle is refreshed: run `npm run build` for the local dashboard, [publish the Studio bundle](#publishing-ui-changes-to-studio) for Studio, then reload the page.
- A peer may be one contract version behind. A local sync pair installed by 3.8 keeps fast-forwarding. A pair installed by 3.7 is two versions behind and becomes inspect-only until local sync is reinstalled. The website's relay sends no descriptor. It counts as a legacy peer and keeps every operation, so new Remote operations never require one of the 3.8 or 3.9 names.
- Unknown models and efforts are reported by name and never replaced by another model or effort. Local Git sync peers and the Remote relay use the same descriptor checks.
- An incompatible Remote connection keeps read access (state, the dashboard and the read-only file, history, roadmap, graph, cloud and publishing views) and every other request is refused. A later handshake on the same connection can add restrictions but never lifts one. Restrictions on a Remote connection last until that connection is closed and reopened, and the new connection is checked again. A peer that sends no descriptor is a legacy peer and keeps every existing operation.
- An incompatible local sync service is inspect-only. On every check, including **Sync now**, it still inspects both checkouts and reports their branch tips, but it never fetches or fast-forwards either checkout. Hook copies already installed by an earlier build are not changed by this check and may continue to run, fast-forwarding on commits, until local sync is reinstalled.

## Two-way local Git sync

The game uses two local checkouts. On the configured machine, Nexus's game branch and the original game's main branch advance to the same commit. The Git indicator on the mission map opens **Settings → Local Git sync**, where you can compare the branch tips or retry. This is separate from sharing the dashboard code on GitHub.

- A local post-commit or post-merge hook fast-forwards the other checkout even when Nexus is closed. Linked agent worktrees are excluded. Agent changes reach the original checkout after Nexus integrates them into its target branch.
- Nexus also reconciles on startup, every 15 seconds, before building or merging, and after integration. The project keeps its configured merge checks. Ordinary commits made in the original repository do not go through Nexus's reviewer.
- Only committed changes propagate. Tracked edits, an unfinished Git operation, a different branch, incompatible history, or a file collision pause sync. Keep both checkouts on their assigned branches, save your work and reconcile divergent history manually. Use **Sync now** when ready. Untracked files stay local. The sync service never fetches from or pushes to GitHub.

### Pairing a fresh installation

Stop Nexus first. Use two trusted, clean local checkouts with a shared history and the intended branches already selected. Start from the same commit if possible. Installing the pair can fast-forward the older checkout. Run this once in the dashboard folder and then restart Nexus.

```powershell
node sync.ts install <nexus-checkout> <nexus-branch> <original-checkout> main
node sync.ts check
```

This installation supports one local pair. Its machine-specific configuration lives in the ignored `.state-sync.json`. Each repository holds a pinned sync script and configuration in its own Git directory. Installation refuses to overwrite existing hooks. To disconnect, stop Nexus, move the local configuration aside and remove only the two hooks marked `Managed by ORBIT local sync` from each checkout. The files `.git/orbit-local-sync.mts`, `.git/orbit-local-sync.json` and the local sync lock database `.git/orbit-sync.sqlite` can then be removed. No branch or game files need to be removed.

## Connect a chat to Nexus

Nexus was previously called ORBIT. Existing [/orbit bookmarks](https://stats.liquidbrain.games/orbit), Windows startup, project history, private device pairing and the `orbit-deploy` branch keep working.

Use **This PC → Settings → Connections**. Access is off by default for each project. Enable only the clients you want to use on the selected project. Add missing projects with **+ Add project** first. A chat cannot add a project or choose a local folder through the connector. The engine must be online.

- **[ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)** and **[Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)** use the remote MCP endpoint `https://stats.liquidbrain.games/nexus/mcp`. Create a custom connection in the app, select OAuth and sign in as the Studio owner. Plan and workspace permissions apply. Authorize only connections you started. Remove a grant under [Manage web connections](https://stats.liquidbrain.games/nexus/connections). Each web connection has its own approvals.
- **Codex CLI and Claude Code** use the local commands shown under Connections. Restart the client after registering. Local clients share one permission on this PC. Other local processes can use it too. Enabling one project here does not limit those apps’ own file permissions. Nexus disables its connector in workers it launches.
- **Try it** by asking “Which Nexus projects can you see?” and “Propose a task for AgentDashboard to check the mobile layout.” Review the exact title, instructions, worker and publishing settings in the proposal inbox. Click **Approve once**, then ask the same chat to start. Verified merging and a Developer profile are required. The request starts one Developer directly. Existing review, merge, push and deployment settings apply.
- **During a run**, ask for a status summary. Live guidance is available on the first attempt of an active Codex app-server builder. Claude Code workers and CLI fallback runs cannot receive live guidance. Revoking access blocks new requests and clears open approvals. Use **Active Runs** to stop work in progress.

The tools are `nexus_projects`, `nexus_status`, `nexus_propose`, `nexus_start` and `nexus_guide`. They return enabled project names, counts, run phases and the connection’s proposal states. They do not return project files, paths, prompts, diffs or logs. Keep private details out of the chat and proposals. For lost responses, check status before trying again.

## Optional integrations

**GitHub** detects a GitHub origin locally. With a signed-in GitHub CLI, **Sync pull requests** reads open PRs, CI checks and review status on request. Reading pull request status does not push changes. Publishing settings control pushes after verified merges.

## Performance and remote access

The top strip plots the past minute in two-second samples. CPU is the share of non-idle time across cores. RAM shows physical memory in use. On Windows, Nexus sums process activity on each GPU engine and shows the busiest engine. A gap means that no fresh reading was available. The GPU counter stops shortly after the last viewer leaves.

**Liquid Brain owner tab**. The tab uses the same full-screen mission map as the local app. Click the Nexus logo to reveal Studio’s navigation and press Escape or click outside to dismiss it. Sign in at [Liquid Brain Studio](https://stats.liquidbrain.games/) with the owner account and select **Nexus**. With the PC awake, online and running this server, the tab can show performance, task details, recent conversation and agent progress. It can start a coordinator chat, add a task, deploy a selected worker, queue planned work, manage scheduled jobs, pause or resume scheduling and stop live agents. Queueing may edit files and merge verified changes. Pausing only prevents new dispatches. The owner can also set coordinator and worker models, effort, Mixed and existing worker overrides. Select supported suites and run checks in Studio. Edit custom shell commands and register local folders on the PC. Approvals and patches stay there too until you open them to the website, as described next.

### Decide from your phone

In **This PC**, open **Settings → Connections → Approve from your website or phone**. The two switches there apply to every project on the PC. Both are off at first, and only This PC can change them.

- **Review and approve changes from the website** — A finished change under **Project → Attention** or **Project → Changes** then opens with its report, the results of its checks, its changed files and their full text. If Nexus took [pictures](#pictures-of-changes) of it, **Pictures** shows the pages before and after. You can approve the change, decline it, send it back with a note or retry the merge.
  - **Approve** works only after the PC has sent the complete change that is waiting now. If the project's branch moved in the meantime, Nexus prepares the change again and you read it once more.
  - A file that looks private, such as `.env` or a key, never leaves the PC. A picture, a sound, another file that is not text or another repository inside the project cannot be read there. A change with any of these, or with more than 400,000 characters, has to be approved at the PC. The page names the files.
- **Answer permission requests from the website** — The request appears under **Project → Attention** with the command, its folder, what the worker says about it and a clock. **Allow once** asks first and repeats the command. **How long a worker waits for your answer** can be 5 minutes to 2 hours, and 30 minutes is the default. It applies to answers at the PC too. After that, the request counts as denied. If Nexus had to hide something in a request, such as a key, or if it is too long to show, you can deny it on the website and allow it only at the PC.

A no always counts. **How a yes is confirmed** decides what a yes to a permission request needs:

- **Confirm each yes with a fingerprint on a paired device** is recommended. On the phone, open **Settings → Connections** and tap **Pair this device**. Both screens show a number with six digits. Compare them, then choose **Allow** beside the phone on the PC. The fingerprint stays on the phone, and the PC checks a signature that fits only this one request. Up to eight devices can be paired. **Remove** ends the right of a lost phone at once.
- **The website sign-in is enough** asks for nothing more. Anyone who gets into your website account could then let a command run on this PC.

Approving a change needs only the website sign-in in both cases, so anyone who gets into your website account could do it too. The trace under **Timeline → Execution** records whether an answer came from the website and which device confirmed it. The website passes texts and pictures on and does not store them.

### How the website reaches this PC

Only the paired installation folder on port 4782 connects. New registrations save a local binding to the project's name and folder. The two original boards retain their existing name and path checks. Only the PC chooses clone destinations. State and controls travel over TLS through the site's dedicated Worker and Durable Object. Free-form text may contain private information. Keep secrets out of conversations and tasks. A signed-in owner session can cause code to run on this PC. Protect the owner email and sign out on shared devices. The PC initiates the connection. There is no inbound listener beyond loopback.

For initial pairing run `.\pair-stats.ps1` under the Windows account that runs Nexus. Set only the printed SHA-256 fingerprint as `ORBIT_DEVICE_SHA256` in the stats Worker configuration and deploy that Worker. The credential stays in `%LOCALAPPDATA%\ORBIT\stats-device.dpapi`, encrypted for that user. Restart Nexus and check the local `/health` response for `remote: true`, which requires a successful relay round trip. To disconnect, stop the server, move the pairing file out of that location and restart. For permanent revocation remove the fingerprint from the Worker and redeploy. Use a new credential to pair again. Disconnected commands are never replayed.

**Full dashboard over SSH** uses an existing authenticated SSH connection. Nexus listens on 127.0.0.1 and trusts local users. Never publish its port directly. From a trusted second computer with Node, OpenSSH and a copy of `remote.mjs`, run `node remote.mjs user@your-orbit-host` and open [the forwarded dashboard](http://127.0.0.1:4782/). Use the same port locally. Confirm host identity with your SSH configuration. Close the tunnel with Ctrl+C. This does not enable an SSH server or change firewall settings.

### Publishing UI changes to Studio

Run `node studio-build.mjs --worker` from the dashboard checkout to build and check the private Studio bundle in `.state-cloud/`. Cloudflare Builds publishes `orbit-studio-private` from `orbit-deploy`. The owner site serves it through the `ORBIT_UI` binding. Check the build result before attempting another deployment. Use `node studio-build.mjs ../liquidbrain-start` only when intentionally replacing the separate website checkout's `orbit-bundle.js`.

The relay never delivers executable code from this PC. Use the site’s `tools/check-orbit-browser.mjs` to verify the logo, drawer, full-screen map and chat. The Studio transport reads the selected board every two seconds, with a reduced refresh rate for background tabs. It sends task summaries, recent coordinator messages, status events and performance samples. Logs and execution settings stay on the PC. So do diffs, pictures and permission prompts until the owner [opens them to the website](#decide-from-your-phone).

## Verification

[docs/LAYOUT.md](docs/LAYOUT.md) is the reference for supported runtimes, scripts, test discovery, strict type checking, lint and CI. Contributors and agents run its [checks before handing work over](docs/LAYOUT.md#before-handing-work-over).

- **Supported runtime** — Windows x64 with Node matching `engines.node` in `package.json` (`^26.13.1`), npm with the committed `package-lock.json`, and Git for Windows. Other platforms are not supported targets.
- **Unit tests** — `npm test` runs `scripts/checks.mjs`, which discovers `*.test.ts` and `*.test.mjs` files at the root and in the project folders. `npm run test:list` lists them without running them. Some suites run only on Windows.
- **Type checking** — Strict TypeScript with `checkJs` covers every project TS, TSX, JS and MJS file, including scripts, tests, smokes, `backup/`, `monitor/` and the Worker files. `npm run check` and `npm run check:strict` check that same set. Suppressions, `as any` and relaxed settings are not accepted as a way to pass. See [Type checking and lint](docs/LAYOUT.md#type-checking-and-lint).
- **CI** runs once on Linux for each push to a pull request that is ready for review. A push without a pull request, a draft and a change that only touches Markdown files start nothing. It runs the locked installation, the strict type check, lint, formatting checks, unit tests and both builds with read-only repository access and then repeats the type check with the generated Studio bundle present. The tests that need Windows are skipped there, so run `npm test` on the PC first. The complete checks on Windows are the separate workflow **Windows release check**, started by hand before a release. Use [the development guide](docs/LAYOUT.md) to run browser or integration tests separately.
- **Lint and formatting** use the pinned version of Biome. `npm run lint` fails on any warning, so the standard is zero errors and zero warnings. Run `npm run lint` and `npm run format:check` to check the tree. Use `npm run format` to apply the formatting rules. `npm run verify` covers the local CI checks through the local bundle.

Run the build first. Tests use disposable repositories and do not require your project files.

| Command | Coverage |
|---|---|
| `npm run check` | Strict TypeScript with `checkJs` over all project TS, TSX, JS and MJS files, then the project's `.d.ts` files with `skipLibCheck` off through `tsconfig.declarations.json`. `npm run check:strict` checks the same projects |
| `npm test` | Unit tests, including Git, scheduling, recovery, failure classification, the capability contract, scope limits, runtime protocol, GitHub fixtures, SQLite and remote command construction |
| `npm run bench:delivery` | Compares the 3.7 procedure with the 3.8 one on a simulated workload and fails if a safety rule is broken. It uses a virtual clock and no provider, network or Git, so its times are not measurements of real work. The report goes to `.state-benchmark/delivery.json` |
| `node sandbox-test.mjs` | Windows workspace and read-only isolation |
| `node sandbox-browser-test.mjs` | Whether the installed Edge can run inside the Windows sandbox, as browser tests need it, and with which arguments |
| `npm run test:pictures` | Real pictures of a small test site with the installed Edge, and that its pages reach neither the internet nor another program on the PC |
| `node studio-build.mjs --worker` then `npm run test:visualizers` | Charts, node activity, visualizer controls and Remote privacy at desktop and mobile widths |
| `npm run test:ui` | Headless Edge against a temporary Nexus server, no agent turns. It also checks that every help lesson names controls that exist |
| `npm run test:chat` | Builds the Studio bundle, then checks chat, the view switcher and the Activity drawer in a browser |
| `npm run build` then `npm run test:lazy` | Lazy mode on This PC and in Remote, also at phone width: every button of the card and the exact request it sends |
| `npm run build` and `node studio-build.mjs --worker` then `node remote-smoke.mjs` | The switches for the website on This PC, and the phone screens: read a change, look at its pictures, decide about it, answer permission requests, pair a phone |
| `node ui-smoke.mjs --github` | Includes a live public GitHub import in a temporary folder, then checks owner visibility after restart |
| `node integration.mjs --git-only` | Two Git integrations and conflict isolation |
| `npm run test:live` | Two live Astra Lite builders from the dashboard, simultaneous edits, automatic merges and conflict handling |
| `npm run test:workflow` | Real coordinator, builder, test command, independent reviewer and manually approved rollback |
| `node runtime-live.ts` or `node runtime-live.ts --cli` | Real sandboxed runtime probes including session resume |

The last three rows use account quota. Browser tests use loopback ports 14782 and 15782. Test repositories remain in the temporary directory for inspection. Run `npm run build` after frontend changes and restart the Node service after backend changes.

## Automatic publishing

In Settings, **Automatic publishing** applies only to the selected project. Turn on **Push verified merges to GitHub** and confirm the repository and current branch. GitHub must already have the previous revision. A failed push leaves the local merge intact. Check Settings for the latest result and reconcile the branch manually before continuing.

For **Trigger deployment when needed**, connect your hosting provider or deployment workflow to the `orbit-deploy` branch first. Nexus advances that branch after a successful push, skipping recognized tests and documentation. Existing workflows watching the project branch still run independently. The host reports the actual rollout. Both options start off. Turning off automatic pushes also disables the deployment trigger.

### Cloudflare Builds

On GitHub import, select **Open Cloudflare deployment setup after import**, or open **Settings → Deployments**. Review the template, Worker, public visibility and optional unused domain. Only connect trusted repositories. Their build scripts run with Cloudflare deployment authority. For private repositories, grant the Cloudflare GitHub app access to the selected repository when prompted. Nexus uses the signed-in cf and Wrangler CLIs on the paired PC. Account and build-token identifiers can be overridden with ORBIT_CF_ACCOUNT and ORBIT_CF_BUILD_TOKEN_ID.

The wizard detects common static outputs, Vite, Astro, Create React App and simple Worker entry points. It generates configuration at build time. For custom routing, unsupported configurations and overlapping workflows, review the warning and ask the coordinator. Private Workers need a separate authenticated front end. Secrets are sent directly to the Worker through the paired PC. Never print secrets in build logs.

Use **Publish preview** for a separate public preview on supported projects. **Publish release** advances orbit-deploy to the current synchronized GitHub commit. To automate this after verified merges, enable both publishing switches. Turning them off leaves direct GitHub pushes active. **Redeploy** explicitly queues a new production build. Cloudflare builds independently after a push. The PC polls release history every 90 seconds while running and can still request manual checks and restores.

### Cloud monitoring

Open the owner’s Studio → Nexus → Settings → Deployments. Cloudflare probes the dashboard through its private service binding and the game through its lobby API. New public setups register a verified Worker URL through the paired device. Additional private Workers need an explicit service binding and entry in `monitor/watch.mjs`. Set a safe read-only path and expected 2xx status. An optional literal must appear in the first 64 KiB of a healthy response. Verify the probe before opting into automatic rollback. Reconnecting an existing project preserves its monitor settings.

If the PC disconnects, Studio shows the cloud monitors. Each Worker has its own Durable Object, alarm, rolling 24-hour history and latest 40 incident events. The interval is 60 seconds for monitoring and 20 seconds with automatic rollback enabled. A five-minute cron checks for missing alarms. The service records incidents and recoveries in Studio. Running agents and changing source code still require the PC.

Automatic recovery requires two healthy baseline samples, a distinct new single-version release within ten minutes, a previous healthy check within five minutes of release, a matching successful `orbit-deploy` build and three consecutive server errors or expected-text mismatches. Network errors, redirects, client errors, ambiguous rollouts and stale data cannot trigger a restore. The monitor records the attempt, rechecks both deployment IDs before writing and verifies the new deployment and later health. Cloudflare has no conditional deployment write here. Avoid racing a manual deployment against an active recovery. A restore changes the live Worker version. It leaves Git, database migrations and external data untouched.

Deploy `monitor/wrangler.jsonc` separately from the dashboard using `npx wrangler deploy -c monitor/wrangler.jsonc`. Keep workers.dev and previews disabled. Provision `CF_TOKEN` as a Worker secret with Workers Scripts Edit and Workers Builds Configuration Read for the target account. Never place it in source, board data or the browser. The stats Worker calls this private service via `ORBIT_MONITOR`. The owner route accepts only settings and check requests. The separate device route accepts registration from the existing paired server.

The dashboard build runs node studio-build.mjs --worker and publishes orbit-studio-private with no public routes. Liquid Brain serves its assets through the ORBIT_UI service binding after owner checks. The game release script in SuperFunkyBall verifies the build and phone archive and handles race admission. Keep just one deploy trigger per project. For a new project, select its private repo in the GitHub app, connect its Worker and restrict production builds to orbit-deploy.
