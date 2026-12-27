import {isValidElement, useEffect, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {
 Archive,
 Flag,
 Focus,
 HardDrive,
 Layers,
 MessageSquare,
 Pin,
 Search,
 Activity,
 ArrowRight,
 Bell,
 Bot,
 Check,
 ChevronDown,
 ChevronLeft,
 ChevronRight,
 CircleHelp,
 FileCode2,
 FileDiff,
 FingerprintPattern,
 FolderGit2,
 GitBranch,
 GitMerge,
 History,
 Import,
 ListChecks,
 Network,
 Pause,
 Play,
 Settings2,
 ShieldCheck,
 Smartphone,
 Square,
 Terminal,
 Users,
 X,
 Copy,
 Download,
 Eye,
 Lock,
 RotateCcw,
 Sparkles,
 Upload,
 ChartGantt,
 FileStack,
 GripHorizontal,
 Hourglass,
 Maximize2,
 Monitor,
 MousePointer2,
 MoveDiagonal2,
 Workflow,
 CircleAlert,
 Clock3,
 EyeOff,
 SlidersHorizontal,
 AppWindow,
 Camera,
 CalendarClock
} from 'lucide-react'
import {studio} from '../../../integrations/remote/studio'
import {Heading} from '../../app/client'
import {CONTRACT_VERSION} from '../../shared/contract'
import './tutorial.css'

function Chip({children, tone = ''}: {children: ReactNode; tone?: string}) {
 return <span className={'lesson-chip ' + tone}>{children}</span>
}
function Line({children}: {children: ReactNode}) {
 return <div className="lesson-line">{children}</div>
}
function Example({label, children}: {label: string; children: ReactNode}) {
 return (
  <div className="lesson-example">
   <Line>
    <strong>{label}</strong>
    <small>EXAMPLE</small>
   </Line>
   {children}
  </div>
 )
}
function TaskGraph() {
 return (
  <div className="lesson-graph">
   <svg viewBox="0 0 400 124" preserveAspectRatio="none" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth="1.6">
     <path d="M118 62 C160 62 148 28 181 28 H232" />
     <path d="M118 62 C160 62 148 96 181 96 H232" />
    </g>
    <path d="M224 23l8 5-8 5M224 91l8 5-8 5" fill="currentColor" />
    <circle cx="128" cy="62" r="4" fill="currentColor" />
   </svg>
   <div>
    <small>01 · Done</small>Define filter
   </div>
   <div>
    <small>02 · Ready</small>Add control
   </div>
   <div>
    <small>03 · Ready</small>Test filter
   </div>
  </div>
 )
}
function BudgetChart() {
 return (
  <div className="lesson-budget">
   <Line>
    <strong>Tokens used</strong>
    <small>18,000 / 30,000</small>
   </Line>
   <div>
    <span />
   </div>
   <svg viewBox="0 0 390 62" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 12H390 M0 32H390 M0 52H390" stroke="#293944" />
    <path d="M1 56H48V53H86V45H166V29H228V26H274V19H344V8H388" stroke="currentColor" strokeWidth="2" fill="none" />
    <circle cx="386" cy="8" r="3" fill="currentColor" />
   </svg>
   <Line>
    <small>First run</small>
    <small>Now · 60% used</small>
   </Line>
  </div>
 )
}

type Lesson = {name: string; title: string; picture: ReactNode; caption: string; steps: ReactNode[]}

type Chapter = Lesson & {label?: string; more?: Lesson[]}

const whatsNew39: Lesson = {
 name: 'What’s new in 3.9',
 title: 'What’s new in Nexus 3.9',
 picture: (
  <div className="lesson-example">
   <Line>
    <strong>Nexus 3.9 in four steps</strong>
   </Line>
   <Line>
    <Network />
    <b>A calmer screen</b>
    <small>Always on</small>
   </Line>
   <Line>
    <ListChecks />
    <b>Workers test their own work</b>
    <small>Your choice for each project</small>
   </Line>
   <Line>
    <Smartphone />
    <b>Decide from your phone</b>
    <small>Off until you allow it</small>
   </Line>
   <Line>
    <CalendarClock />
    <b>Scheduled jobs and several models</b>
    <small>When you use them</small>
   </Line>
  </div>
 ),
 caption: 'Only the first step changes something right away. The others wait until you switch them on or use them.',
 steps: [
  <>
   <b>Map</b>, <b>Task Board</b> and <b>Chat</b> stay in one place at the top left, and you can zoom out until the whole project fits on the map. What waits for
   you, the changes and the files are together under <b>Project</b>. In the chat, the coordinator uses everyday words unless you choose <b>Technical</b>.
  </>,
  <>
   Workers can test their work before they hand it over. On the PC, open <b>Settings → General</b> and save the commands you trust under{' '}
   <b>Checks workers may run</b>. With <b>Browser tests</b>, Nexus also tries out the pages of a project. <b>Pictures of changes</b> shows them to you before
   and after a change.
  </>,
  <>
   You can decide without sitting at the PC. Allow it there once, under <b>Settings → Connections → Approve from your website or phone</b>. Then you can read
   and approve changes on your phone and answer a worker that asks for permission.
  </>,
  <>
   Nexus can start work at a set time, for example on weekdays at 09:00. Open <b>Timeline → Scheduled</b> and choose <b>New job</b>. For a task that matters,
   turn on <b>Try with several models</b>. Each model makes its own attempt, a reviewer compares them, and only the one you choose is merged.
  </>,
  <>
   Each part has a lesson of its own. The first page of this tutorial lists them under <b>Explore Nexus 3.9</b>.
  </>
 ]
}

const lazyMode: Lesson = {
 name: 'Lazy mode',
 title: 'See only what you need',
 picture: (
  <Example label="Lazy mode · one thing at a time">
   <Line>
    <b>One agent is working, and one thing needs you.</b>
   </Line>
   <Line>
    <Hourglass />
    <b>Write the opening hours</b>
    <small>for 4 min</small>
   </Line>
   <div className="lesson-input">“Add a contact page” is finished</div>
   <Line>
    <Chip tone="active">Add it</Chip>
    <Chip>Change something</Chip>
   </Line>
  </Example>
 ),
 caption: 'The same project, the same agents and the same safety rules. Only the screen is simpler.',
 steps: [
  <>
   Choose <b>Lazy mode</b> at the top. You see the map, one line for each task and the chat. <b>Full view</b> at the top right brings everything back. This
   device remembers what you chose.
  </>,
  <>Say what you want to have done. You can go on talking while the coordinator thinks: your next message waits below the chat and goes out when it is done.</>,
  <>
   When something needs you, a card appears above the text box, one at a time. It says what happened and what each button does. Its buttons wake up after a
   moment, so that a quick click cannot hit a card that has just come. For a permission or a problem, <b>Explain it to me</b> gives you a plain answer and
   decides nothing.
  </>,
  <>
   A finished task shows its pictures and what the agent says about it. <b>Add it</b> puts the change into your project, <b>Change something</b> lets you say
   what should be different, and <b>Show me the code</b> opens every line of it.
  </>,
  <>
   Select a task on the map or in the list to ask about it, stop it or try it again. On this PC you can also undo a change there. On a phone, <b>Overview</b>{' '}
   and <b>Talk</b> at the bottom switch between the map and the chat.
  </>
 ]
}

const navigation: Lesson = {
 name: 'Navigation',
 title: 'Find your way around Nexus',
 picture: (
  <Example label="Workspace">
   <Line>
    <Network />
    <b>Mission Control</b>
    <Chip tone="active">Map</Chip>
    <Chip>Task Board</Chip>
    <Chip>Chat</Chip>
   </Line>
   <Line>
    <FolderGit2 />
    <b>Project</b>
    <Chip tone="warning">2</Chip>
    <small>Attention · Changes · Files</small>
   </Line>
   <Line>
    <Users />
    <b>Agents</b>
    <small>Profiles · Active Runs</small>
   </Line>
   <Line>
    <Activity />
    <b>Timeline</b>
    <small>Roadmap · Scheduled · History</small>
   </Line>
  </Example>
 ),
 caption: 'Select a section, then choose a tab. With a tab focused, use the left and right arrow keys to switch.',
 steps: [
  <>
   On desktop, hover over the sidebar to read labels. Choose <b>Pin sidebar</b> to keep them visible. On a phone, tap a section in the navigation bar.
  </>,
  <>
   Choose <b>Map</b> for the full graph, <b>Task Board</b> to organize work or <b>Chat</b> for the coordinator and task details. Their switcher stays in the
   same place at the top left, so you can click back and forth. Nexus remembers the last tab for each section of a project.
  </>,
  <>
   <b>Project</b> holds everything about the project. <b>Attention</b> lists what waits for you, and a number on the icon counts it. <b>Changes</b> and{' '}
   <b>Merged</b> show the work of the agents. <b>Files</b>, <b>Resources</b> and <b>Memory</b> are beside them.
  </>,
  <>
   Open <b>Agents</b> to manage profiles or check active runs. Use <b>Timeline</b> for the roadmap, scheduled jobs, the execution log and history.
  </>,
  <>
   Use <b>Search and bookmarks</b> to jump straight to an item. Open <b>Settings</b> for <b>General</b>, <b>Deployments</b>, <b>Backups</b>, <b>Connections</b>,{' '}
   <b>Appearance</b> or <b>Help &amp; Tutorial</b>.
  </>
 ]
}

const sameProject: Lesson = {
 name: 'Same project',
 title: 'Carry on in the project you left',
 picture: (
  <Example label="After a reload">
   <Line>
    <FolderGit2 />
    <b>Recipe book</b>
    <Chip>
     Project list
     <ChevronDown />
    </Chip>
   </Line>
   <Line>
    <RotateCcw />
    <b>Reload the page</b>
    <ArrowRight />
    <Chip tone="active">Recipe book</Chip>
   </Line>
  </Example>
 ),
 caption: 'Nexus opens the project you chose last, on This PC and in Remote.',
 steps: [
  <>
   Choose a project in the list at the top. It is the list that ends with <b>+ Add project</b>. The next time you open or reload Nexus, the same project is
   there.
  </>,
  <>
   Every browser remembers its own project, so your phone and your PC can show different ones. On <b>This PC</b>, a browser without a choice of its own opens
   the project that was chosen last on the PC.
  </>,
  <>If that project was removed, Nexus opens the first one in the list.</>
 ]
}

const appearance: Lesson = {
 name: 'Appearance',
 title: 'Adjust colors, size and motion',
 picture: (
  <Example label="Settings · Appearance">
   <Line>
    <SlidersHorizontal />
    <b>Density</b>
    <Chip>Compact</Chip>
    <Chip tone="active">Comfortable</Chip>
    <Chip>Spacious</Chip>
   </Line>
   <Line>
    <Settings2 />
    <b>Interface scale</b>
    <Chip>Roomy</Chip>
   </Line>
   <Line>
    <Network />
    <b>Graph density</b>
    <Chip>Sparse</Chip>
   </Line>
   <Line>
    <Activity />
    <b>Animation intensity</b>
    <Chip tone="active">Reduced</Chip>
   </Line>
  </Example>
 ),
 caption: 'Appearance settings stay in this browser and apply across projects.',
 steps: [
  <>
   Choose <b>Settings → Appearance</b>. Select a theme and accent color. Use <b>Interface scale</b> to adjust control sizes and panel spacing or{' '}
   <b>Font size</b> to change text size.
  </>,
  <>
   Under <b>Density</b>, choose <b>Compact</b> to fit more on screen or <b>Spacious</b> for more room between rows and controls. <b>Comfortable</b> is the
   default and matches the original layout.
  </>,
  <>
   Select <b>Sparse</b> for fewer background dots on the map and roadmap. <b>Reduced</b> pauses globe rotation, moving connectors and activity pulses.{' '}
   <b>System</b> follows your device’s reduced motion setting.
  </>,
  <>
   Choose <b>Reset appearance</b> to restore the original display settings. Your tasks, project configuration and map layout stay in place.
  </>
 ]
}

const search: Lesson = {
 name: 'Search & bookmarks',
 title: 'Find a task, file or command',
 picture: (
  <Example label="Search and bookmarks">
   <Line>
    <Search />
    <b>filter</b>
    <Chip>Ctrl K</Chip>
   </Line>
   <Line>
    <Pin />
    <b>Test vegetarian filter</b>
    <small>Pinned task</small>
   </Line>
   <Line>
    <History />
    <b>Plan a recipe filter</b>
    <small>Chat</small>
   </Line>
   <Line>
    <FileCode2 />
    <b>src/filter.ts</b>
    <small>File</small>
   </Line>
  </Example>
 ),
 caption: 'Pinned items appear first. Search works within the selected project.',
 steps: [
  <>
   Close the tutorial. Choose <b>Search and bookmarks</b> in the navigation bar or press <b>Ctrl K</b> (<b>Command K</b> on Mac).
  </>,
  <>
   Type a task title, part of a prompt or a filename. You can also type a command like <b>Manage nodes</b>. Select a result, or use the arrow keys and press{' '}
   <b>Enter</b>.
  </>,
  <>
   To save a shortcut, open a node’s menu and choose <b>Pin node</b>, or open a file and choose <b>Bookmark file</b>. Open search with an empty box to see
   bookmarks or remove one.
  </>
 ]
}

const conversations: Lesson = {
 name: 'Conversations',
 title: 'Pick up an earlier conversation',
 picture: (
  <Example label="History · Conversations">
   <Line>
    <MessageSquare />
    <b>Plan the recipe filter</b>
    <small>Saved</small>
   </Line>
   <div className="lesson-input">Which recipes should we show by default?</div>
   <Line>
    <Chip tone="active">
     <History />
     Continue conversation
    </Chip>
   </Line>
  </Example>
 ),
 caption: 'Starting or continuing a conversation saves the current chat first. Tasks stay on the board.',
 steps: [
  <>
   Open <b>Chat</b> at the top left and choose <b>New conversation</b>. You can also choose <b>Start fresh</b> in the coordinator’s map menu. Let the
   coordinator finish its reply before switching.
  </>,
  <>
   Choose <b>History</b> in Chat or open <b>Timeline → History → Conversations</b>. Search for a phrase from a prompt or reply. Open a match to read the
   exchange. Use <b>Agent run</b> to see linked work when available.
  </>,
  <>
   Choose <b>Continue conversation</b> to return to the saved chat. Review the latest reply before sending a follow-up.
  </>
 ]
}

const chatStyle: Lesson = {
 name: 'Answer style',
 title: 'Choose simple or technical answers',
 picture: (
  <Example label="Chat · message box">
   <div className="lesson-input">How is the recipe filter coming along?</div>
   <Line>
    <Chip>
     <Bot />
     Coordinator
     <ChevronDown />
    </Chip>
    <Chip tone="active">Simple</Chip>
    <Chip>Technical</Chip>
   </Line>
   <Line>
    <MessageSquare />
    <b>The filter works. I am testing it with an empty list now.</b>
   </Line>
  </Example>
 ),
 caption: 'The switch changes how the coordinator writes to you, never how carefully the work is done.',
 steps: [
  <>
   Open <b>Chat</b>. Below the message box, beside the recipient, choose <b>Simple</b> or <b>Technical</b>. The next answer follows your choice.
  </>,
  <>
   <b>Simple</b> is the default. The coordinator uses everyday words and short sentences, says what happens next and tells you what it needs from you. It leaves
   out file names and commands unless you mention them first.
  </>,
  <>
   <b>Technical</b> gives precise answers for developers and names files and commands where that helps.
  </>,
  <>
   The choice counts for all projects, on This PC and in Remote. The instructions for the workers stay exact in both styles. The switch is hidden while you
   write to a worker instead of the coordinator.
  </>
 ]
}

const talking: Lesson = {
 name: 'Say it in Chat',
 title: 'Run the project in your own words',
 picture: (
  <Example label="Chat · a question before anything starts">
   <div className="lesson-input">Okay, go ahead and start.</div>
   <Line>
    <Bot />
    <b>Shall I start “Add a contact page”?</b>
   </Line>
   <Line>
    <Chip tone="active">Yes</Chip>
    <Chip>No</Chip>
   </Line>
   <Line>
    <MessageSquare />
    <b>“What’s happening right now?”</b>
    <small>Answered at once</small>
   </Line>
  </Example>
 ),
 caption: 'Type or dictate. Capital letters, full stops and words such as “please” make no difference.',
 steps: [
  <>
   In <b>Chat</b>, a few words act at once: “pause everything”, “continue”, “stop everything” and “what’s happening?” They also work while the coordinator is
   thinking. Stopping keeps what was done so far.
  </>,
  <>
   “Start” and “try again” ask first and name the exact tasks. Say <b>yes</b> or <b>no</b>, or use the buttons below the question. A yes counts only for the
   newest message, and if something has changed since, you are asked again.
  </>,
  <>
   Say longer wishes as you would to a person, for example “Try the search task again, but look in the archive too.” The coordinator works out what you mean.
   Nexus asks you before it acts, and the agent gets to read your own message.
  </>,
  <>
   Approving a finished change and answering a permission request stay with their buttons under <b>Project → Attention</b>. Removing a task or marking it as
   done needs This PC.
  </>
 ]
}

const workerGuidance: Lesson = {
 name: 'Worker guidance',
 title: 'Send instructions while agents work',
 picture: (
  <Example label="Chat · Guidance delivery">
   <div className="lesson-input">Tell the frontend agent to keep the filter visible while scrolling.</div>
   <Line>
    <MessageSquare />
    <b>Guidance</b>
    <small>1 of 3 sent</small>
   </Line>
   <Line>
    <Check />
    <b>Frontend · Filter</b>
    <Chip tone="active">Sent</Chip>
   </Line>
   <Line>
    <Clock3 />
    <b>Tester · Filter</b>
    <small>Waiting for the next turn</small>
    <Chip>Queued</Chip>
   </Line>
   <Line>
    <CircleAlert />
    <b>Reviewer · Filter</b>
    <Chip tone="warning">Failed</Chip>
   </Line>
  </Example>
 ),
 caption: 'Each worker gets its own receipt. Check the finished task to confirm the change.',
 steps: [
  <>
   Open <b>Chat</b> at the top left. You can ask the coordinator questions even when every worker slot is busy. Name the agent or task when asking it to pass on
   an instruction.
  </>,
  <>
   To send a message directly, choose one worker or <b>All active agents</b> in the recipient selector. Use a short instruction that makes sense on its own.
  </>,
  <>
   <b>Sent</b> means the active worker accepted the message. Codex App Server can accept guidance live. For Claude or Codex CLI, <b>Queued</b> means the same
   worker gets your message on its next turn before integration. It changes to <b>Sent</b> only when that turn starts. If the run ends first, it changes to{' '}
   <b>Failed</b>.
  </>,
  <>
   <b>Failed</b> and <b>Unsupported</b> show the reason, for example <b>Delivery unconfirmed. Check the run before resending.</b> Nexus never resends guidance
   on its own. If a permission request is waiting, resolve it in <b>Project → Attention</b> first. Check <b>Agents → Active Runs</b> before resending, because a
   worker may already have finished.
  </>
 ]
}

const files: Lesson = {
 name: 'Files',
 title: 'See what takes up space',
 picture: (
  <Example label="Project · Files">
   <div className="lesson-tiles">
    <div>
     Photos<small>24 MiB</small>
    </div>
    <div>
     Code<small>10 MiB</small>
    </div>
    <div>
     Data<small>6 MiB</small>
    </div>
   </div>
   <Line>
    <Chip tone="active">Largest</Chip>
    <Chip>Recent</Chip>
    <Chip>Folder</Chip>
   </Line>
  </Example>
 ),
 caption: 'Larger rectangles mean more bytes. The photos here account for 60% of the visible files.',
 steps: [
  <>
   Open <b>Project → Files</b>. Choose a folder to zoom in or use the path above the rectangles to go back. Search by name or select a file type below the map.
  </>,
  <>
   Choose <b>Largest</b> to find large files, <b>Recent</b> for recent edits or <b>Folder</b> for the current directory. Toggle <b>Dependencies</b>,{' '}
   <b>Build output</b> and <b>Git storage</b> to include them.
  </>,
  <>
   Select a file for its size and modification time. Choose <b>Show in folder</b> to find its neighbors, <b>Bookmark file</b> to return later or{' '}
   <b>Create optimization task</b> to add work for a developer. Review it before starting.
  </>
 ]
}

const storage: Lesson = {
 name: 'Storage change',
 title: 'Compare two scans',
 picture: (
  <Example label="Storage change">
   <Line>
    <Chip>Before · 40 MiB</Chip>
    <ArrowRight />
    <Chip tone="active">Now · 32 MiB</Chip>
   </Line>
   <Line>
    <HardDrive />
    <b>Project size</b>
    <small>−8 MiB</small>
   </Line>
   <Line>
    <GitBranch />
    <b>Agent worktrees</b>
    <small>12 MiB</small>
   </Line>
  </Example>
 ),
 caption: 'The project is 8 MiB smaller. Separate worktrees still use 12 MiB.',
 steps: [
  <>
   Open <b>Project → Files</b> before a change. After it lands, choose <b>Rescan</b>. Under <b>Storage change</b>, choose the earlier scan to compare totals.
  </>,
  <>
   Check <b>Agent worktrees</b> for storage used by separate working copies. Expand the list to see their sizes and open a linked run when available.
  </>,
  <>
   The project total includes groups hidden from the map. Git storage appears as one total. Scans skip links, private filenames and most hidden files. Check for
   a partial scan warning before comparing.
  </>
 ]
}

const nodes: Lesson = {
 name: 'Node types',
 title: 'Decide what each step should do',
 picture: (
  <Example label="Map menu">
   <Line>
    <FileCode2 />
    <b>Task</b>
    <small>Build the filter</small>
   </Line>
   <Line>
    <ShieldCheck />
    <b>Verification</b>
    <small>Run saved tests</small>
   </Line>
   <Line>
    <GitBranch />
    <b>Decision</b>
    <small>Approve release</small>
   </Line>
   <Line>
    <Flag />
    <b>Milestone</b>
    <small>Filter ready</small>
   </Line>
  </Example>
 ),
 caption: 'Only tasks need an agent. The other node types organize, check or mark the work.',
 steps: [
  <>
   Open <b>Node</b>, right-click empty space or press and hold on the map. Pick a type. Use <b>Task</b> for an agent assignment, <b>Note</b> for context or{' '}
   <b>Group</b> to fold related nodes together.
  </>,
  <>
   Use <b>Verification</b> to run the project’s saved tests. Add a <b>Decision</b> when later work should wait for you. Make it a prerequisite, then choose{' '}
   <b>Approve decision</b> only when ready.
  </>,
  <>
   Use a <b>Milestone</b> to mark a goal. Add a target date to place it on the roadmap. Once its prerequisites succeed, choose <b>Complete milestone</b>.
  </>,
  <>
   Drag the globe or a card to move it, even on an empty map. Each agent at work circles it as a satellite, and with motion enabled the globe speeds up. Use{' '}
   <b>Manage nodes</b> in its menu to add or archive nodes.
  </>
 ]
}

const layout: Lesson = {
 name: 'Layout',
 title: 'Organize a busy mission map',
 picture: (
  <Example label="Map controls">
   <Line>
    <Chip>
     <Network />
     Auto-arrange
    </Chip>
    <Chip>
     <Focus />
     Fit map
    </Chip>
   </Line>
   <Line>
    <Pin />
    <b>Filter controls</b>
    <small>2 subtasks</small>
   </Line>
   <Line>
    <Chip tone="active">Focus on node</Chip>
    <ArrowRight />
    <Chip>Exit focus</Chip>
   </Line>
  </Example>
 ),
 caption: 'Moving a card changes its position. The connectors still determine what must run first.',
 steps: [
  <>
   Drag cards to move them. Choose <b>Auto-arrange</b> to tidy the layout and <b>Fit map</b> to see it all. On the map, use <b>Ctrl Z</b> to undo a layout
   change or <b>Ctrl Shift Z</b> to redo it.
  </>,
  <>
   Filter by status, agent, step or path. Open a node menu with the three dots, right-click, a long press or <b>Shift F10</b> on a focused card. Try{' '}
   <b>Focus on node</b> or <b>Collapse subtasks</b>.
  </>,
  <>
   Shift-click several cards or choose <b>Add to selection</b> on each. Open the selection menu to group, copy or duplicate them. <b>Ctrl G</b> groups the
   selection. <b>Ctrl C</b> and <b>Ctrl V</b> copy and paste on the map.
  </>,
  <>
   To find a hidden card, exit focus, clear the filters and choose <b>Expand all</b>.
  </>
 ]
}

const zoomFar: Lesson = {
 name: 'Zoom far out',
 title: 'See a whole project at once',
 picture: <FarMap />,
 caption: 'Far out, each task is one block in the color of its status. The large globe is the coordinator.',
 steps: [
  <>
   Scroll, pinch or choose <b>Zoom out</b> to see more of the map, down to 3%. <b>Fit map</b> brings the whole project into view.
  </>,
  <>
   Below 50%, cards show only their title and status. Below 15%, a task is a plain colored block. Blocks that are running, in review or need attention are
   bright. Planned, waiting and finished work is dimmed.
  </>,
  <>The globe shrinks slower than the cards around it and gets a bright ring when you are far out. Use it to find your way on a large map.</>,
  <>Point at the part you want to read and zoom back in. The mouse wheel also zooms the map while the pointer is over a visualizer.</>
 ]
}

const templates: Lesson = {
 name: 'Templates',
 title: 'Reuse a workflow',
 picture: (
  <Example label="Workflow templates">
   <Line>
    <Layers />
    <b>Bug fix</b>
    <Chip tone="active">Use template</Chip>
   </Line>
   <Line>
    <Chip>Reproduce</Chip>
    <ArrowRight />
    <Chip>Fix</Chip>
    <ArrowRight />
    <Chip>Verify</Chip>
   </Line>
   <Line>
    <Check />
    <b>3 planned steps</b>
    <small>Waiting for you</small>
   </Line>
  </Example>
 ),
 caption: 'The template adds a plan to the current project. Workers wait for you to start them.',
 steps: [
  <>
   Open the map’s <b>Node</b> menu or the coordinator’s menu and choose <b>Use template</b>. Preview a workflow such as <b>Bug fix</b>, then select{' '}
   <b>Use template</b> beside its name.
  </>,
  <>Review the new nodes. Add project-specific instructions, file scopes, acceptance criteria and dates before running them.</>,
  <>
   To save a workflow, Shift-click the nodes you want or use <b>Add to selection</b>. Right-click a selected node or open the selection menu. Choose{' '}
   <b>Save as template</b>, name it and choose <b>Save template</b>.
  </>,
  <>Your template keeps instructions, worker profiles and links between selected nodes. Prior runs and target dates stay with the originals.</>
 ]
}

const roadmap: Lesson = {
 name: 'Roadmap',
 title: 'Trace a change through Git',
 picture: (
  <div className="lesson-road">
   <Line>
    <GitBranch />
    <strong>Project roadmap</strong>
    <small>Week</small>
   </Line>
   <svg viewBox="0 0 400 112" aria-hidden="true">
    <path d="M15 42H214" stroke="#6ae9c8" strokeWidth="2" />
    <path d="M42 42C78 42 65 85 104 85H143C181 85 174 42 207 42" stroke="#9dbbff" strokeWidth="2" fill="none" />
    <path d="M245 24V104" stroke="#6ae9c8" strokeDasharray="4 4" />
    <path d="M209 42C270 42 268 85 330 85" fill="none" stroke="#ffcb83" strokeDasharray="4 4" />
    <circle cx="42" cy="42" r="6" fill="#6ae9c8" />
    <circle cx="125" cy="85" r="6" fill="#9dbbff" />
    <circle cx="207" cy="42" r="6" fill="#6ae9c8" />
    <path d="M330 76l9 9-9 9-9-9z" fill="#111b24" stroke="#ffcb83" strokeWidth="2" />
    <text x="15" y="24">
     main
    </text>
    <text x="106" y="68">
     Filter
    </text>
    <text x="162" y="24">
     Merge
    </text>
    <text x="225" y="15" fill="#6ae9c8">
     Today
    </text>
    <text x="298" y="68" fill="#ffcb83">
     Release
    </text>
   </svg>
  </div>
 ),
 caption: 'Follow a branch into a merge on the left. A dated release milestone sits to the right of Today.',
 steps: [
  <>
   Open <b>Timeline → Roadmap</b>. Choose <b>Day</b>, <b>Week</b>, <b>Month</b> or <b>All</b>. Drag the graph to pan. Scroll or pinch to zoom. Use{' '}
   <b>Fit roadmap</b> for the overview or click the percentage to reset. Long gaps are compressed.
  </>,
  <>
   Search for a feature, task or commit. Filter by activity, agent, branch or tag. Choose <b>Older commits</b> to extend the history when available.
  </>,
  <>
   Select a commit to inspect changed files and line counts. Follow <b>Task history</b> or an agent’s result to see linked work. In <b>Timeline → Execution</b>,
   replay saved events on the PC without changing files.
  </>
 ]
}

const milestones: Lesson = {
 name: 'Milestones',
 title: 'Plan the next release',
 picture: (
  <Example label="Project roadmap">
   <Line>
    <Chip>
     <Bot />
     Suggest milestones
    </Chip>
    <Chip tone="active">
     <Flag />
     Milestone
    </Chip>
   </Line>
   <Line>
    <b>Filter ready</b>
    <small>Target · 14 May</small>
   </Line>
   <Line>
    <b>Publish recipe book</b>
    <small>Upcoming · No date</small>
   </Line>
  </Example>
 ),
 caption: 'A target date places a goal on the roadmap. It does not schedule an automatic start.',
 steps: [
  <>
   Choose <b>Timeline → Roadmap → Milestone</b> to add a goal. Set a <b>Target date</b> and select prerequisites under <b>Run after</b>. Undated plans appear
   under <b>Upcoming · No date</b>.
  </>,
  <>
   For help planning, choose <b>Suggest milestones</b> or open the coordinator’s map menu and choose <b>Create roadmap</b>. Review the draft, add dates and send
   it to the coordinator.
  </>,
  <>
   Filter the roadmap to <b>Upcoming</b>. Open a task to adjust its date or complete a milestone once the work is ready.
  </>
 ]
}

const archive: Lesson = {
 name: 'Archive tasks',
 title: 'Clear completed work from the map',
 picture: (
  <Example label="History · Tasks">
   <Line>
    <Archive />
    <b>Recipe filter</b>
    <small>Archived</small>
   </Line>
   <Line>
    <Chip tone="active">Restore task</Chip>
    <Chip>Duplicate as new task</Chip>
   </Line>
   <Line>
    <b>Auto-archive</b>
    <Chip>
     After 7 days
     <ChevronDown />
    </Chip>
   </Line>
  </Example>
 ),
 caption: 'Archiving keeps the original task and its evidence. Duplicating creates a new planned assignment.',
 steps: [
  <>
   Choose <b>Archive</b> in task details or <b>Archive completed</b> on the <b>Task Board</b>. Finish active work, resolve approvals and clear any unmet
   prerequisites first.
  </>,
  <>
   Open <b>Timeline → History → Tasks</b>. Leave <b>Auto-archive</b> off or set it to 1, 7 or 30 days after completion. Bulk and automatic archiving skip pinned
   tasks.
  </>,
  <>
   Search for the original task. Choose <b>Restore task</b> to return it and any archived parents to the board. Choose <b>Duplicate as new task</b> for a fresh
   assignment and set its prerequisites.
  </>,
  <>
   On the PC, <b>Delete permanently</b> asks you to type DELETE for an eligible archived task or saved chat. This cannot be undone. Run evidence and timeline
   entries stay in the project.
  </>
 ]
}

const evidence: Lesson = {
 name: 'Run history',
 title: 'Find the evidence behind a change',
 picture: (
  <Example label="History · Changes">
   <Line>
    <GitMerge />
    <b>Recipe filter</b>
    <small>Merged</small>
   </Line>
   <Line>
    <Chip tone="active">
     <Check />
     Checks
    </Chip>
    <Chip tone="active">
     <Check />
     Review
    </Chip>
   </Line>
   <Line>
    <FileCode2 />
    <b>src/filter.ts</b>
    <small>Developer</small>
   </Line>
  </Example>
 ),
 caption: 'History connects a task to its agent runs, reported results and changes.',
 steps: [
  <>
   Open <b>Timeline → History → Agent runs</b> to search by task, worker or model. Open a run and follow <b>View task</b> or <b>View conversation</b> when
   linked.
  </>,
  <>
   Choose <b>Changes</b> in History to look up a commit. On the PC, search for a filename or report text. Check the merge ID, tests and review status.
  </>,
  <>
   Choose <b>Inspect run evidence</b> on the PC to examine logs and diffs. From a map card, <b>View history</b> and <b>View changes</b> take you straight to the
   relevant records.
  </>
 ]
}

const profilesFolded: Lesson = {
 name: 'Folded lists',
 title: 'Open only the team settings you need',
 picture: (
  <Example label="Agents · Profiles">
   <Line>
    <Users />
    <b>Recipe book team</b>
    <small>Working team</small>
   </Line>
   <Line>
    <ChevronRight />
    <b>Team library (10)</b>
    <small>Folded</small>
   </Line>
   <Line>
    <ChevronDown />
    <b>Role settings (9)</b>
    <small>Open</small>
   </Line>
   <Line>
    <Chip tone="active">Developer</Chip>
    <Chip>Reviewer</Chip>
    <Chip>Researcher</Chip>
   </Line>
  </Example>
 ),
 caption: 'The working team is always visible. The two long lists below it stay folded until you open them.',
 steps: [
  <>
   Open <b>Agents → Profiles</b>. The team this project works with is at the top. Select <b>Team library</b> or <b>Role settings</b> to open that list and
   select it again to fold it away. The number says how many entries it holds.
  </>,
  <>
   Use <b>Team library</b> to preview, apply, copy, export or import a whole team. Use <b>Role settings</b> for the model, effort, instructions and file scope
   of a single role. In Remote, it shows the model and effort of each role.
  </>,
  <>This browser remembers which list you left open. Folding a list keeps what you typed in it.</>
 ]
}

const builtIns: Lesson = {
 name: 'Built-in teams',
 title: 'Pick a team for the job',
 picture: (
  <Example label="Team presets · Built-in">
   <Line>
    <Chip tone="active">
     <Lock />
     Default
    </Chip>
    <Chip>Quick fixes</Chip>
    <Chip>Feature development</Chip>
   </Line>
   <Line>
    <Chip>Complex engineering</Chip>
    <Chip>UI &amp; design</Chip>
    <Chip>Game development</Chip>
   </Line>
   <Line>
    <Chip>Debugging</Chip>
    <Chip>Research &amp; planning</Chip>
   </Line>
   <Line>
    <Chip>Maximum quality</Chip>
    <Chip>Economy</Chip>
    <small>10 built-in</small>
   </Line>
  </Example>
 ),
 caption: 'The ten built-in teams appear in this order. Preview any of them before applying it to a project.',
 steps: [
  <>
   <b>Default</b> is your original setup, captured once and kept permanently. Apply it to return a project to the settings you started with.
  </>,
  <>
   <b>Quick fixes</b> suits small, focused corrections. <b>Feature development</b> balances building and review for new functionality.{' '}
   <b>Complex engineering</b> spends more effort on changes that cross several parts of a project.
  </>,
  <>
   <b>UI &amp; design</b> focuses on layout, styling and accessibility. <b>Game development</b> targets gameplay and engine code. Checks still must not launch
   games or interact with your desktop.
  </>,
  <>
   <b>Debugging</b> reproduces a problem, finds the cause and confirms the fix. <b>Research &amp; planning</b> investigates and plans before anyone builds.
  </>,
  <>
   <b>Maximum quality</b> uses the highest effort and strictest review and consumes the most quota. <b>Economy</b> keeps usage low for routine work.
  </>
 ]
}

const manageTeams: Lesson = {
 name: 'Manage teams',
 title: 'Save, share and reset a team',
 picture: (
  <Example label="Team presets · This PC">
   <Line>
    <Users />
    <b>Recipe book team</b>
    <small>Custom</small>
   </Line>
   <Line>
    <Chip>
     <RotateCcw />
     Reset to Default
    </Chip>
    <Chip tone="active">
     <Check />
     Save as new preset
    </Chip>
    <Chip>
     <Copy />
     Duplicate
    </Chip>
   </Line>
   <Line>
    <Chip>
     <Download />
     Export
    </Chip>
    <Chip>
     <Upload />
     Import
    </Chip>
    <small>Library on This PC</small>
   </Line>
  </Example>
 ),
 caption: 'Customizing a project changes only its working copy. Library teams change only when you save.',
 steps: [
  <>
   Choose <b>Reset to Default</b> to give the project your original setup again. To drop your changes to another team, open <b>Team library</b> and apply that
   team once more. Other projects and the library are unaffected.
  </>,
  <>
   To keep a customized setup, choose <b>Save as new preset</b> and give it a name. <b>Duplicate</b> copies any team, including a built-in one, as a starting
   point for your own.
  </>,
  <>
   Use <b>Export</b> to save a team as a file and <b>Import JSON file</b> to add one from a file. Review imported instructions and restrictions before applying
   them.
  </>,
  <>
   Rename, update or delete custom teams on <b>This PC</b>. Built-in teams and the captured <b>Default</b> cannot be changed or deleted.
  </>
 ]
}

const routing: Lesson = {
 name: 'Mixed & Reviewer',
 title: 'Route builders and configure review',
 picture: (
  <Example label="Team · Recipe book">
   <Line>
    <Network />
    <b>Builders</b>
    <Chip tone="active">Mixed</Chip>
   </Line>
   <Line>
    <ShieldCheck />
    <b>Reviewer</b>
    <Chip>Configured separately</Chip>
   </Line>
   <Line>
    <Play />
    <b>2 running jobs</b>
    <small>Keep their setup</small>
   </Line>
  </Example>
 ),
 caption: 'A team sets builder routing and the Reviewer independently. Switching teams affects only new work.',
 steps: [
  <>
   With <b>Mixed</b> builder routing, the coordinator chooses a model and effort for each new builder step. A profile pin still takes priority. Open a task to
   check its choice before starting.
  </>,
  <>
   The <b>Reviewer</b> has its own model, effort and instructions. Changing builder routing never changes the Reviewer, so independent review stays consistent.
  </>,
  <>
   Switching teams leaves running jobs untouched. They finish with the model, effort and restrictions they started with. Work that starts after the switch uses
   the new team.
  </>
 ]
}

const effortByRisk: Lesson = {
 name: 'Effort by risk',
 title: 'Let effort follow risk',
 picture: (
  <Example label="Adaptive effort">
   <Line>
    <FileCode2 />
    <b>Routine review</b>
    <Chip>Medium</Chip>
   </Line>
   <Line>
    <Users />
    <b>Implementation · QA</b>
    <Chip tone="active">High</Chip>
   </Line>
   <Line>
    <ShieldCheck />
    <b>Architecture · Sensitive review</b>
    <Chip tone="warning">Max</Chip>
   </Line>
   <Line>
    <Lock />
    <b>Max · sensitive review · adaptive</b>
    <small>credentials</small>
   </Line>
  </Example>
 ),
 caption: 'Routine reviews use less effort and sensitive changes get the strictest review. The model never changes.',
 steps: [
  <>
   On the PC, switch on <b>Adaptive effort</b> under <b>Settings → General → Faster verified delivery</b>. The default is <b>Medium</b> for routine review,{' '}
   <b>High</b> for implementation and QA, and <b>Max</b> for architecture and sensitive review. You can change each level there.
  </>,
  <>
   A change is sensitive when it touches one of six areas: permissions, sandbox, credentials, data recovery, Git advancement or publication. Nexus looks at the
   changed files and at the task’s title and instructions. Add your own folders or files under <b>Sensitive paths · one per line</b>.
  </>,
  <>
   For a stricter review of one task, ask the coordinator in <b>Chat</b> when you plan it. With <b>Adaptive effort</b> on, it can give a new step a minimum
   review effort or mark it as sensitive.
  </>,
  <>
   Profile pins and task choices are kept. Only a review requirement can raise their effort, and nothing lowers it. If no Reviewer in the original or current
   team offers the required effort, the merge is blocked instead of getting a weaker review.
  </>,
  <>When a batch contains one sensitive change, the combined result is reviewed at the sensitive level as a whole.</>,
  <>
   <b>Agents → Active Runs</b> shows each choice, for example <b>Max · sensitive review · adaptive</b>, with the reason below it. If the reported effort differs
   from the requested one, the reason turns gold and names both: <b>High requested, but the provider reported Medium</b>. The Activity drawer’s{' '}
   <b>Agent runs</b> tab marks the choice in gold too.
  </>
 ]
}

const fable: Lesson = {
 name: 'Claude Fable',
 title: 'Use Claude Fable through Claude Code',
 picture: (
  <Example label="Model · Claude Fable">
   <Line>
    <Sparkles />
    <b>Claude Fable</b>
    <small>via Claude Code</small>
   </Line>
   <Line>
    <Chip>low</Chip>
    <Chip>medium</Chip>
    <Chip tone="active">high</Chip>
    <Chip>xhigh</Chip>
    <Chip>max</Chip>
   </Line>
   <Line>
    <Chip tone="warning">No model access</Chip>
    <ArrowRight />
    <b>Run fails</b>
    <small>No fallback</small>
   </Line>
  </Example>
 ),
 caption: 'Claude Fable runs through the signed-in Claude Code installation on the PC and uses that account’s access and limits.',
 steps: [
  <>Your Claude Code account must have access to Claude Fable. Check the sign-in on the PC before choosing it for a profile, task or team.</>,
  <>
   Choose an effort of <b>low</b>, <b>medium</b>, <b>high</b>, <b>xhigh</b> or <b>max</b>. Higher effort can improve difficult work but takes longer and uses
   more quota.
  </>,
  <>
   Selecting Claude Fable asks for your consent to send instructions, conversations and project files to Anthropic. Keep secrets out of the project and prompts.
  </>,
  <>
   If access is missing or a request fails, the run stops with an explicit error. Nexus never switches to another model on its own. Fix access or choose a
   different model, then retry.
  </>
 ]
}

const exactVersion: Lesson = {
 name: 'Exact Claude version',
 title: 'Choose an exact Claude version',
 picture: (
  <Example label="Model list · Claude">
   <Line>
    <small>Claude · follows Claude Code</small>
   </Line>
   <Line>
    <Sparkles />
    <b>Claude Opus</b>
    <small>Version set by Claude Code</small>
   </Line>
   <Line>
    <small>Claude · exact version</small>
   </Line>
   <Line>
    <Pin />
    <b>Claude Opus 5.6</b>
    <Chip tone="active">Exact</Chip>
   </Line>
   <Line>
    <Chip tone="warning">Other version reported</Chip>
    <ArrowRight />
    <b>Run fails</b>
    <small>No fallback</small>
   </Line>
  </Example>
 ),
 caption: 'A family entry follows Claude Code. An exact version accepts only that version, and a confirmed run shows the Exact chip.',
 steps: [
  <>
   Entries under <b>Claude · follows Claude Code</b> run on the version Claude Code currently maps that name to. The note for the selected model adds the
   version it last ran as in this project, once a run has reported one. Built-in team presets stay on these family entries.
  </>,
  <>
   Entries under <b>Claude · exact version</b> request one version. The eight built-in ids are <b>claude-sonnet-5-6</b>, <b>claude-sonnet-5-5</b>,{' '}
   <b>claude-opus-5-6</b>, <b>claude-opus-5-5</b>, <b>claude-opus-5</b>, <b>claude-fable-5-2</b>, <b>claude-fable-5-1</b> and <b>claude-fable-5</b>.
  </>,
  <>
   Nexus passes the chosen id to Claude Code. If any reported model is not that version, the run fails as a <b>Provider</b> failure and Nexus never retries it
   on another model. A dated snapshot of the same version, the id plus an 8-digit date, counts as that version.
  </>,
  <>
   To add a newer version, list its id in a JSON array in <b>%LOCALAPPDATA%\Orbit\claude-models.json</b> on the PC, or in the file named by{' '}
   <b>ORBIT_CLAUDE_MODELS</b>. Use one of the same three family names followed by version numbers, such as <b>claude-opus-5-7</b>. Nexus accepts at most 16 ids
   and reads the file when the engine starts, so restart Nexus after a change.
  </>,
  <>
   <b>Mixed</b> offers an exact version only when the team already uses it. An older dashboard or Studio bundle lists versions under the family name until it is
   refreshed.
  </>
 ]
}

// Activity illustrations. Explanatory shapes only, drawn with the same colors as the live charts.
const ROLE = {mint: '#6ae9c8', blue: '#9dbbff', violet: '#c3a6ff', gold: '#ffcb83', grey: '#7d8a99', dim: '#7d8d9c'}
const HATCH = 'repeating-linear-gradient(-45deg,#ffffff1c 0 2px,transparent 2px 6px)'
const n1 = (n: number) => n.toFixed(1)

type StripProps = {
 tone: string
 values: (number | null)[]
 rate: string
 label: string
 pulse?: boolean
 frozen?: boolean
 attempt?: number
 start?: number
 faded?: boolean
}
// Mirrors the compact card graph: twenty 3-second steps, a floor of four events for the height scale.
function ActivityStrip({tone, values, rate, label, pulse, frozen, attempt, start, faded}: StripProps) {
 const peak = Math.max(4, ...values.map(v => v ?? 0))
 const x = (i: number) => (i + 0.5) * 5
 const y = (v: number) => 18.5 - (v / peak) * 16.5
 const runs: number[][][] = [[]]
 values.forEach((v, i) => {
  if (v === null) runs.push([])
  else runs[runs.length - 1].push([x(i), y(v)])
 })
 const shapes = runs
  .filter(run => run.length)
  .map(run => {
   const pts =
    run.length === 1
     ? [
        [run[0][0] - 2.5, run[0][1]],
        [run[0][0] + 2.5, run[0][1]]
       ]
     : run
   const d = pts.map(([px, py], i) => (i ? 'L' : 'M') + n1(px) + ' ' + n1(py)).join('')
   return {d, area: d + 'L' + n1(pts[pts.length - 1][0]) + ' 18.5L' + n1(pts[0][0]) + ' 18.5Z'}
  })
 const known = values.findIndex(v => v !== null)
 const last = values[values.length - 1]
 return (
  <div
   style={{
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    height: 24,
    padding: '0 7px 0 6px',
    overflow: 'hidden',
    border: '1px solid color-mix(in srgb,' + tone + ' 20%,#1b2a3b)',
    borderRadius: 6,
    background: 'linear-gradient(180deg,#0e1b2b,#0a1421)',
    font: '500 10px/1 var(--mono)',
    color: '#b6c3d0'
   }}>
   <span style={{position: 'relative', flex: '1 1 24px', minWidth: 24, height: 16}}>
    <svg viewBox="0 0 100 20" preserveAspectRatio="none" style={{display: 'block', width: '100%', height: '100%', overflow: 'visible'}}>
     <line
      x1="0"
      x2={known < 0 ? 100 : x(known)}
      y1="18.5"
      y2="18.5"
      stroke={known < 0 ? '#6f7f8e' : '#5d6d7c'}
      strokeDasharray="2 3"
      vectorEffect="non-scaling-stroke"
     />
     {start !== undefined && (
      <line x1={x(start)} x2={x(start)} y1="2" y2="20" stroke="#8fa2b3" strokeOpacity=".55" strokeDasharray="1.5 1.5" vectorEffect="non-scaling-stroke" />
     )}
     {shapes.map(s => (
      <path key={'a' + s.d} d={s.area} fill={tone} fillOpacity=".13" />
     ))}
     {shapes.map(s => (
      <path
       key={'l' + s.d}
       d={s.d}
       fill="none"
       stroke={tone}
       strokeOpacity={faded ? 0.75 : 1}
       strokeWidth="1.25"
       strokeLinejoin="round"
       vectorEffect="non-scaling-stroke"
      />
     ))}
     {frozen && <line x1="99.5" x2="99.5" y1="2" y2="20" stroke={tone} strokeOpacity=".7" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
    </svg>
    {pulse && last !== null && (
     <i
      style={{
       position: 'absolute',
       right: 'calc(2.5% - 2.5px)',
       top: (y(last) / 20) * 100 + '%',
       width: 5,
       height: 5,
       marginTop: -2.5,
       borderRadius: '50%',
       background: tone,
       boxShadow: '0 0 6px ' + tone
      }}
     />
    )}
   </span>
   <span style={{color: tone, whiteSpace: 'nowrap'}}>{rate}</span>
   <span style={{display: 'flex', gap: 4, minWidth: 0, maxWidth: 84, color: '#a7b5c2', textTransform: 'uppercase', letterSpacing: '.06em', fontSize: 9.5}}>
    {attempt && <span style={{color: tone, letterSpacing: 0}}>#{attempt}</span>}
    <span style={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{label}</span>
   </span>
  </div>
 )
}
function ActivityGraphs() {
 const rows: [string, StripProps][] = [
  ['Active', {tone: ROLE.gold, values: [0, 0, 1, 0, 0, 2, 1, 0, 0, 0, 1, 3, 2, 0, 1, 2, 4, 3, 2, 3], rate: '25/min', label: 'Implementing', pulse: true}],
  ['Quiet', {tone: ROLE.gold, values: [1, 2, 3, 1, 0, 2, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], rate: '11/min', label: 'Running', faded: true}],
  [
   'Partial',
   {tone: ROLE.violet, values: [null, null, null, null, null, null, null, null, 0, 1, 0, 2, 1, 0, 0, 1, 2, 1, 0, 1], rate: '≥9/min', label: 'Reviewing'}
  ],
  ['Unavailable', {tone: ROLE.dim, values: Array(20).fill(null), rate: '—', label: 'Running'}],
  [
   'Frozen',
   {
    tone: ROLE.mint,
    values: [0, 1, 2, 1, 0, 0, 3, 2, 1, 0, 0, 1, 2, 2, 1, 0, 1, 3, 2, 1],
    rate: '23/min',
    label: 'Completed',
    frozen: true,
    attempt: 2,
    start: 6,
    faded: true
   }
  ]
 ]
 return (
  <Example label="Task cards · last 60 seconds">
   {rows.map(([name, props]) => (
    <div key={name} style={{display: 'grid', gridTemplateColumns: '74px minmax(0,1fr)', alignItems: 'center', gap: 8}}>
     <b style={{fontWeight: 500, fontSize: 12}}>{name}</b>
     <ActivityStrip {...props} />
    </div>
   ))}
  </Example>
 )
}

function LineKey({dash, label, round}: {dash?: string; label: string; round?: boolean}) {
 return (
  <span style={{display: 'inline-flex', alignItems: 'center', gap: 5}}>
   <svg width="22" height="8" aria-hidden="true">
    <line x1="2" y1="4" x2="20" y2="4" stroke="#c9d6e0" strokeWidth="1.6" strokeDasharray={dash} strokeLinecap={round ? 'round' : undefined} />
   </svg>
   {label}
  </span>
 )
}
function Swatch({fill, label, border}: {fill: string; label: string; border?: string}) {
 return (
  <span style={{display: 'inline-flex', alignItems: 'center', gap: 5}}>
   <i style={{width: 14, height: 8, borderRadius: 2, background: fill, border, boxSizing: 'border-box'}} />
   {label}
  </span>
 )
}
const keyRow = {display: 'flex', flexWrap: 'wrap', gap: '6px 12px', marginTop: 8, font: '11px/1.3 var(--mono)', color: '#a7bacd'} as const

const FLOW = {x: 200, y: 104, r: 64, w: 9}
function polar(deg: number, r: number) {
 const a = (deg * Math.PI) / 180
 return [FLOW.x + r * Math.sin(a), FLOW.y - r * Math.cos(a)]
}
function arcSegment(a0: number, a1: number) {
 const outer = FLOW.r + FLOW.w,
  inner = FLOW.r
 const [x0, y0] = polar(a0, outer),
  [x1, y1] = polar(a1, outer),
  [x2, y2] = polar(a1, inner),
  [x3, y3] = polar(a0, inner)
 return (
  'M' +
  n1(x0) +
  ' ' +
  n1(y0) +
  'A' +
  outer +
  ' ' +
  outer +
  ' 0 0 1 ' +
  n1(x1) +
  ' ' +
  n1(y1) +
  'L' +
  n1(x2) +
  ' ' +
  n1(y2) +
  'A' +
  inner +
  ' ' +
  inner +
  ' 0 0 0 ' +
  n1(x3) +
  ' ' +
  n1(y3) +
  'Z'
 )
}
function strandPath(from: number, to: number) {
 const [x0, y0] = polar(from, FLOW.r - 2),
  [x1, y1] = polar(to, FLOW.r - 2)
 const qx = FLOW.x + ((x0 + x1) / 2 - FLOW.x) * 0.18,
  qy = FLOW.y + ((y0 + y1) / 2 - FLOW.y) * 0.18
 return {d: 'M' + n1(x0) + ' ' + n1(y0) + 'Q' + n1(qx) + ' ' + n1(qy) + ' ' + n1(x1) + ' ' + n1(y1), mid: [(x0 + 2 * qx + x1) / 4, (y0 + 2 * qy + y1) / 4]}
}
function ThreadFlow() {
 const arcs = [
  {a0: 2, a1: 68, tone: ROLE.mint},
  {a0: 74, a1: 140, tone: ROLE.mint, live: true},
  {a0: 146, a1: 212, tone: ROLE.blue},
  {a0: 218, a1: 284, tone: ROLE.violet},
  {a0: 290, a1: 356, tone: ROLE.gold}
 ]
 const strands = [
  {from: 170, to: 118, tone: ROLE.blue},
  {from: 40, to: 100, tone: ROLE.mint, dash: '8 2 2 2'},
  {from: 130, to: 250, tone: ROLE.mint, dash: '3 3', live: true},
  {from: 58, to: 196, tone: ROLE.mint, dash: '.5 3.5', round: true},
  {from: 323, to: 14, tone: ROLE.gold, dash: '7 4'}
 ]
 const groups: {at: number; text: string; tone: string; anchor: 'start' | 'middle' | 'end'}[] = [
  {at: 71, text: 'BUILDERS 2', tone: ROLE.mint, anchor: 'start'},
  {at: 179, text: 'RESEARCHERS 1', tone: ROLE.blue, anchor: 'middle'},
  {at: 251, text: 'REVIEWERS 1', tone: ROLE.violet, anchor: 'end'},
  {at: 323, text: 'COORDINATION 1', tone: ROLE.gold, anchor: 'end'}
 ]
 const live = polar(107, FLOW.r + FLOW.w + 6)
 return (
  <div className="lesson-road">
   <Line>
    <Workflow />
    <strong>Thread flow</strong>
    <small>EXAMPLE</small>
   </Line>
   <svg viewBox="0 0 400 208" aria-hidden="true">
    <circle cx={FLOW.x} cy={FLOW.y} r={FLOW.r - 1} fill="none" stroke="#22323f" />
    {strands.map(s => {
     const {d, mid} = strandPath(s.from, s.to)
     return (
      <g key={s.from}>
       <path d={d} fill="none" stroke={s.tone} strokeOpacity=".85" strokeWidth="1.6" strokeDasharray={s.dash} strokeLinecap={s.round ? 'round' : undefined} />
       {s.live && <circle cx={n1(mid[0])} cy={n1(mid[1])} r="2.6" fill="#f3fbff" />}
      </g>
     )
    })}
    {arcs.map(a => (
     <path key={a.a0} d={arcSegment(a.a0, a.a1)} fill={a.tone} fillOpacity=".85" />
    ))}
    <circle cx={n1(live[0])} cy={n1(live[1])} r="2.8" fill={ROLE.mint} />
    {groups.map(g => {
     const [x, y] = polar(g.at, FLOW.r + FLOW.w + 18)
     return (
      <text key={g.text} x={n1(x)} y={n1(y + 4)} textAnchor={g.anchor} fontSize="11" fill={g.tone}>
       {g.text}
      </text>
     )
    })}
    <text x={FLOW.x} y={FLOW.y - 2} textAnchor="middle" fontSize="13">
     5 threads
    </text>
    <text x={FLOW.x} y={FLOW.y + 14} textAnchor="middle" fontSize="9.5" fill="#a7bacd">
     5 observed links
    </text>
   </svg>
   <div style={keyRow}>
    <LineKey label="Dependency" />
    <LineKey dash="7 4" label="Parent" />
    <LineKey dash="3 3" label="Reviewer handoff" />
    <LineKey dash=".5 3.5" round label="Worktree inspection" />
    <LineKey dash="8 2 2 2" label="Shared files" />
   </div>
  </div>
 )
}

function RunTimeline() {
 const sx = (m: number) => 148 + m * 51
 const top = (row: number) => 26 + row * 30
 const bar = (row: number, from: number, to: number, fill: string, opacity = 0.82) => (
  <rect key={row + ':' + from} x={n1(sx(from))} y={top(row) + 9} width={n1(sx(to) - sx(from))} height="12" rx="2" fill={fill} fillOpacity={opacity} />
 )
 const lanes = ['Developer · Filter', '↳ Reviewer · Filter', 'Developer · Tests', 'Researcher · Notes']
 const now = sx(3.4)
 return (
  <div className="lesson-road">
   <Line>
    <ChartGantt />
    <strong>Run timeline</strong>
    <small>EXAMPLE</small>
   </Line>
   <svg viewBox="0 0 420 152" aria-hidden="true">
    <defs>
     <pattern id="lesson-wait" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="6" height="6" fill="#3a2f1c" />
      <line x1="0" y1="0" x2="0" y2="6" stroke={ROLE.gold} strokeWidth="2" />
     </pattern>
     <pattern id="lesson-unknown" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <rect width="6" height="6" fill="#1c2530" />
      <line x1="0" y1="0" x2="0" y2="6" stroke="#5d6b7b" strokeWidth="2" />
     </pattern>
    </defs>
    {[0, 2, 4].map(m => (
     <g key={m}>
      <line x1={sx(m)} x2={sx(m)} y1="20" y2="150" stroke="#22323f" />
      <text x={sx(m)} y="13" textAnchor={m ? 'middle' : 'start'} fontSize="10.5" fill="#a7bacd">
       {m ? '+' + m + 'm' : '0'}
      </text>
     </g>
    ))}
    <line x1={n1(now)} x2={n1(now)} y1="18" y2="150" stroke={ROLE.gold} strokeOpacity=".6" strokeDasharray="3 3" />
    <text x={n1(now - 4)} y="13" textAnchor="end" fontSize="10.5" fill={ROLE.gold}>
     now
    </text>
    {lanes.map((name, i) => (
     <text key={name} x={name.startsWith('↳') ? 14 : 6} y={top(i) + 19} fontSize="11" fill="#c9d6e0">
      {name}
     </text>
    ))}
    {bar(0, 0, 0.2, ROLE.mint, 0.32)}
    {bar(0, 0.2, 1.6, ROLE.mint)}
    {bar(0, 1.6, 2, ROLE.blue)}
    {bar(1, 2, 3.4, ROLE.violet)}
    {bar(2, 0.6, 0.8, ROLE.mint, 0.32)}
    {bar(2, 0.8, 2.2, ROLE.mint)}
    {bar(2, 2.2, 3.4, 'url(#lesson-wait)', 1)}
    {bar(3, 0, 0.9, 'url(#lesson-unknown)', 1)}
    <text x={n1(sx(0.9) + 6)} y={top(3) + 20} fontSize="10" fill="#a7bacd">
     Phases not recorded
    </text>
    <line x1={sx(2)} x2={sx(2)} y1={top(0) + 21} y2={top(1) + 8} stroke={ROLE.violet} strokeDasharray="3 2" />
    <path
     d={'M' + (sx(2) - 3) + ' ' + (top(1) + 5) + 'L' + sx(2) + ' ' + (top(1) + 9) + 'L' + (sx(2) + 3) + ' ' + (top(1) + 5)}
     fill="none"
     stroke={ROLE.violet}
    />
    <circle cx={n1(now)} cy={top(1) + 15} r="3.2" fill={ROLE.violet} />
    <Hourglass x={n1(now + 5)} y={top(2) + 9} width={12} height={12} style={{width: 12, height: 12}} color={ROLE.gold} />
   </svg>
   <div style={keyRow}>
    <Swatch fill={ROLE.mint} label="Work" />
    <Swatch fill={'repeating-linear-gradient(45deg,' + ROLE.gold + ' 0 2px,#3a2f1c 2px 5px)'} label="Wait" />
    <Swatch fill={ROLE.violet} label="Review" />
    <Swatch fill={ROLE.blue} label="Check" />
    <Swatch fill={HATCH + ',#1c2530'} label="Not recorded" />
   </div>
  </div>
 )
}

function FileTile({
 name,
 dir,
 count,
 tone,
 area,
 shared,
 unknown
}: {
 name: string
 dir: string
 count: string
 tone: string
 area: string
 shared?: boolean
 unknown?: boolean
}) {
 return (
  <div
   style={{
    position: 'relative',
    display: 'grid',
    alignContent: 'start',
    gap: 3,
    padding: '7px 8px',
    minWidth: 0,
    overflow: 'hidden',
    borderRadius: 5,
    gridArea: area,
    color: '#e3eef7',
    border: '1px solid color-mix(in srgb,' + tone + ' 45%,#1b2a3b)',
    background: (unknown ? HATCH + ',' : '') + 'color-mix(in srgb,' + tone + ' 18%,#0d1620)'
   }}>
   {shared && <span style={{position: 'absolute', inset: 3, border: '1px dashed ' + ROLE.gold, borderRadius: 3, pointerEvents: 'none'}} />}
   <b style={{fontWeight: 600, fontSize: 12}}>{name}</b>
   <small style={{font: '10px/1.2 var(--mono)', color: '#a7bacd'}}>{dir}</small>
   <small style={{font: '11px/1.2 var(--mono)', color: unknown ? '#a7bacd' : tone}}>{count}</small>
  </div>
 )
}
function FileActivity() {
 return (
  <div className="lesson-road">
   <Line>
    <FileStack />
    <strong>File activity</strong>
    <small>EXAMPLE</small>
   </Line>
   <div
    style={{display: 'grid', gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr) minmax(0,2fr)', gridTemplateRows: '1fr 1fr', gap: 3, height: 150, marginTop: 8}}>
    <FileTile name="filter.ts" dir="src" count="+42 −7 · shared" tone={ROLE.mint} area="1 / 1 / 3 / 2" shared />
    <FileTile name="filter.test.ts" dir="test" count="+18 −0" tone={ROLE.mint} area="1 / 2 / 2 / 4" />
    <FileTile name="notes.md" dir="docs" count="+12 −0" tone={ROLE.blue} area="2 / 2 / 3 / 3" />
    <FileTile name="config.json" dir="project root" count="Line counts unknown" tone={ROLE.grey} area="2 / 3 / 3 / 4" unknown />
   </div>
   <div style={keyRow}>
    <Swatch fill={ROLE.mint} label="Builders" />
    <Swatch fill={ROLE.blue} label="Researchers" />
    <Swatch fill="transparent" border={'1px dashed ' + ROLE.gold} label="Shared path" />
    <Swatch fill={HATCH + ',#232d38'} label="Counts unknown" />
   </div>
  </div>
 )
}

// Three candidates in review at the same time, then one serialized advance per candidate on the branch line.
function ReviewTrain() {
 const lanes = [
  {name: 'Filter', end: 230},
  {name: 'Search', end: 250},
  {name: 'Tests', end: 215}
 ]
 return (
  <div className="lesson-road">
   <Line>
    <GitMerge />
    <strong>Three reviews, one branch</strong>
    <small>EXAMPLE</small>
   </Line>
   <svg viewBox="0 0 360 140" aria-hidden="true">
    {lanes.map(({name, end}, i) => (
     <g key={name}>
      <text x="2" y={24 + i * 30}>
       {i + 1 + ' ' + name}
      </text>
      <rect x="96" y={12 + i * 30} width="44" height="14" rx="3" fill={ROLE.blue} fillOpacity=".82" />
      <rect x="144" y={12 + i * 30} width={end - 144} height="14" rx="3" fill={ROLE.violet} fillOpacity=".82" />
     </g>
    ))}
    <text x="2" y="123">
     main
    </text>
    <path d="M96 118H356M350 113l6 5-6 5" fill="none" stroke={ROLE.mint} strokeWidth="2" />
    {lanes.map(({name}, i) => (
     <g key={name}>
      <circle cx={268 + i * 34} cy="118" r="11" fill="#111b24" stroke={ROLE.mint} strokeWidth="2" />
      <text x={268 + i * 34} y="123" textAnchor="middle" fontSize="13">
       {i + 1}
      </text>
     </g>
    ))}
   </svg>
   <div style={keyRow}>
    <Swatch fill={ROLE.blue} label="Check" />
    <Swatch fill={ROLE.violet} label="Independent review" />
    <Swatch fill={ROLE.mint} label="Branch advance, one at a time" />
   </div>
  </div>
 )
}

const scheduledJobs: Lesson = {
 name: 'Scheduled jobs',
 title: 'Let work start at a set time',
 picture: (
  <Example label="Timeline · Scheduled">
   <Line>
    <CalendarClock />
    <b>Morning check</b>
    <small>Weekdays at 09:00</small>
    <Chip tone="active">On</Chip>
   </Line>
   <Line>
    <MessageSquare />
    <b>Look for failing tests and propose fixes.</b>
   </Line>
   <Line>
    <Check />
    <b>Thu, 09:00</b>
    <small>2 tasks wait for you.</small>
    <Chip tone="active">Done</Chip>
   </Line>
   <Line>
    <Clock3 />
    <b>Fri, 09:00</b>
    <small>The project is paused.</small>
    <Chip>Skipped</Chip>
   </Line>
  </Example>
 ),
 caption: 'At the set time, Nexus gives your text to the coordinator, as if you had typed it in Chat.',
 steps: [
  <>
   Open <b>Timeline → Scheduled</b> and choose <b>New job</b>. Give it a name and write the <b>Text for the coordinator</b>, just as you would in Chat.
  </>,
  <>
   Under <b>When</b>, choose every hour, every day, weekdays, once a week or one set time. A job with <b>Only when I press Run now</b> never starts by itself.
  </>,
  <>
   <b>Tasks that come out of it</b> sets what happens next. With <b>Propose the tasks and wait for me</b>, you start them yourself. With{' '}
   <b>Start the tasks automatically</b>, they begin at once. Every change goes through the normal checks and reviews either way.
  </>,
  <>
   Was the PC off at the set time? The job then runs once when Nexus is back. Only the latest missed time counts, and nothing older than seven days. If the
   queue is paused after the restart, the job waits until you press <b>Resume</b>.
  </>,
  <>
   Otherwise a time is skipped while the project is paused, its budget is used up, or the last run is still working or waiting for you. A job for one set time
   stays due and starts later. <b>History</b> on the job shows every run and why one was skipped.
  </>,
  <>The switch on a job turns it off without losing it. In Remote, for example on your phone, you can do all of this as well.</>
 ]
}

const severalModels: Lesson = {
 name: 'Several models',
 title: 'Let several models try the same task',
 picture: (
  <Example label="Print the price list">
   <Line>
    <Bot />
    <b>Attempt 1</b>
    <small>Astra</small>
    <Chip>2 files</Chip>
   </Line>
   <Line>
    <Bot />
    <b>Attempt 2</b>
    <small>Claude Opus</small>
    <Chip tone="active">Recommended</Chip>
   </Line>
   <Line>
    <ShieldCheck />
    <b>Attempt 2 prints every price.</b>
    <small>Reviewer</small>
   </Line>
   <Line>
    <Chip tone="active">
     <Check />
     Choose attempt 2
    </Chip>
   </Line>
  </Example>
 ),
 caption: 'Each model works in its own copy of the project. Only the attempt you choose goes on to the merge.',
 steps: [
  <>
   On the PC, add or edit a task for a builder and check <b>Try with several models</b>. Choose two or three models with an effort each. The same model can take
   part twice with a different effort.
  </>,
  <>Three attempts use about three times the usage of one. The form says so, and Nexus says it again before the task starts.</>,
  <>
   Start the task as usual. The attempts work at the same time if enough worker slots are free. Each one gets the same checks, and the same pictures, as any
   other task. An attempt that has not started waits while the queue is paused. The task then says <b>Queue paused</b>, and <b>Resume queue</b> starts it.
  </>,
  <>
   When all of them are done, a reviewer compares them and recommends one with its reasons. The task then waits under <b>Project → Attention</b>. Choose{' '}
   <b>Compare attempts</b> to see them side by side.
  </>,
  <>
   <b>Choose attempt</b> sends one of them on to the normal check, review and merge. The others are thrown away: you can still read them under{' '}
   <b>Project → Changes</b>, but no longer continue them. <b>Choose none</b> throws all of them away and stops the task. You can start it again.
  </>,
  <>
   To choose on your phone, switch on <b>Review and approve changes from the website</b> on the PC in <b>Settings → Connections</b>. You read the change there
   first.
  </>
 ]
}

const approvedChecks: Lesson = {
 name: 'Approved checks',
 title: 'Let workers test their own work',
 picture: (
  <Example label="Checks workers may run">
   <Line>
    <ListChecks />
    <b>lint</b>
    <small>npm.cmd run lint</small>
   </Line>
   <Line>
    <Bot />
    <b>Developer asks for lint</b>
    <Chip tone="warning">Failed</Chip>
   </Line>
   <Line>
    <FileCode2 />
    <b>Repairs its work and asks again</b>
    <Chip tone="active">
     <Check />
     Passed
    </Chip>
   </Line>
  </Example>
 ),
 caption: 'A worker asks for a check by its name. Nexus runs the command you saved under that name and nothing else.',
 steps: [
  <>
   On the PC, open <b>Settings → General</b> and find <b>Checks workers may run</b>. Choose one of the commands found in this project, or choose{' '}
   <b>Add a check</b> and enter a name, a command and a time limit in minutes.
  </>,
  <>
   Choose <b>Save checks</b> and confirm that you trust the commands. You do this once for each project. Every saved list includes the project’s own test
   command as <b>check</b>. Before you save one, workers run no checks.
  </>,
  <>
   Claude workers have no command line. They ask Nexus for these checks, read the results, repair what failed and ask again before they hand over a change. A
   run has 12 checks. Its <b>Activity</b> tab lists each one with its result.
  </>,
  <>
   A check runs in the task’s own copy, in the Windows sandbox and without internet access. A verified merge still needs the project check and an independent
   review.
  </>
 ]
}

const browserTests: Lesson = {
 name: 'Browser tests',
 title: 'Try the pages out before a change merges',
 picture: (
  <Example label="Project · Attention">
   <Line>
    <AppWindow />
    <b>Run the browser tests on every change?</b>
   </Line>
   <Line>
    <Chip tone="active">Run them</Chip>
    <Chip>Leave them off</Chip>
   </Line>
   <Line>
    <Chip>Check</Chip>
    <ArrowRight />
    <Chip tone="active">Browser tests</Chip>
    <ArrowRight />
    <Chip>Review</Chip>
   </Line>
  </Example>
 ),
 caption: 'Nexus asks once for each project that has browser tests of its own.',
 steps: [
  <>
   When a project comes with browser tests, <b>Project → Attention</b> on the PC asks whether to run them on every change. Choose <b>Run them</b> or{' '}
   <b>Leave them off</b>. Nothing changes until you answer.
  </>,
  <>
   When they are on, they run after the project check and before the independent review. A change that breaks them does not merge. With automatic repair on, the
   builder gets the output and fixes the cause.
  </>,
  <>
   The tests run in the Windows sandbox with the Edge installed on this PC. They have to open it with <b>channel: 'msedge'</b>. Nexus never downloads a browser.
  </>,
  <>
   To change your answer, open <b>Settings → General</b> on the PC and use <b>Run them on every change</b> under <b>Browser tests</b>.
  </>
 ]
}

// The same small page twice. The change gave its button another size and color.
function BeforeAfter() {
 return (
  <div className="lesson-road">
   <Line>
    <Camera />
    <strong>Recipe page on a phone</strong>
    <small>EXAMPLE</small>
   </Line>
   <svg viewBox="0 0 360 136" aria-hidden="true">
    {[
     {label: 'Before', x: 0, button: '#4f7fd6', width: 54},
     {label: 'After', x: 190, button: '#1f9d7f', width: 104}
    ].map(({label, x, button, width}) => (
     <g key={label} transform={'translate(' + x + ' 0)'}>
      <text y="14">{label}</text>
      <rect y="24" width="170" height="110" rx="6" fill="#f3f6f8" />
      <rect x="14" y="40" width="70" height="10" rx="2" fill="#2c3a47" />
      <rect x="14" y="62" width="142" height="5" rx="2" fill="#aab6c1" />
      <rect x="14" y="74" width="116" height="5" rx="2" fill="#aab6c1" />
      <rect x="14" y="96" width={width} height="24" rx="6" fill={button} />
     </g>
    ))}
   </svg>
   <div style={keyRow}>
    <Chip tone="warning">Changed</Chip>
   </div>
  </div>
 )
}

const pictures: Lesson = {
 name: 'Pictures of changes',
 title: 'See what a change does to the pages',
 picture: <BeforeAfter />,
 caption: 'Nexus photographs the pages of a project before and after each change. The pictures never stop a change.',
 steps: [
  <>
   On the PC, open <b>Settings → General</b> and find <b>Pictures of changes</b>. Nexus suggests the folder and the pages. If the project has to be built first,
   choose the approved check that makes the pages under <b>Made by</b>. Then turn on <b>Take pictures of every change</b>.
  </>,
  <>
   A small camera on a task card shows that there are pictures. Choose it to open them. The views that changed come first, and each one says which page it
   shows, how wide the screen is and whether it is day or night.
  </>,
  <>
   Choose a picture to see it in full size. Switch between <b>Before</b> and <b>After</b> there to spot what moved. The independent reviewer gets the pictures
   that changed as well.
  </>,
  <>
   <b>Moves by itself</b> marks a page that never stands still, such as a game, so its pictures always differ. <b>Not compared</b> means that one of the two
   pictures is missing, for example because the page is new.
  </>,
  <>
   Pictures stay on this PC for 30 days and are not part of backups. The pages have no internet access while they are photographed, so whatever they load from
   other sites is missing.
  </>
 ]
}

const fasterDelivery: Lesson = {
 name: 'Faster delivery',
 title: 'Integrate faster without skipping a gate',
 picture: <ReviewTrain />,
 caption: 'Reviews can overlap. The branch still advances one verified commit at a time.',
 steps: [
  <>
   On the PC, open <b>Settings → General</b> and find <b>Faster verified delivery</b>. Its options are off until you switch them on for this project and
   confirm. Parallel reviews and batches apply to <b>Verified automatic</b> merging.
  </>,
  <>
   <b>Parallel reviews</b> lets up to four candidates get their independent reviews together. Set how many under <b>Reviews at the same time</b>.
  </>,
  <>
   <b>Batch integration</b> tests several changes together, up to <b>Maximum changes per batch</b>. Each change is still reviewed on its own, and so is the
   combined result. A batch that fails its check never lands. Nexus splits it into smaller groups and tests those instead.
  </>,
  <>
   What never changes: the configured check runs on the exact commit that will land. An independent reviewer approves it and is never the builder. The branch
   only fast-forwards to that tested and reviewed commit. If the branch moved in the meantime, Nexus rebuilds the candidate and collects new evidence.
  </>,
  <>
   With both options off, Nexus integrates a single candidate at a time, as in 3.7. <b>Saved settings</b> lists what is on, and <b>Turn all off</b> switches
   every delivery option off again.
  </>
 ]
}

const openActivity: Lesson = {
 name: 'Open visualizers',
 title: 'Add a visualizer to the Mission map',
 picture: (
  <Example label="Task menu · Track geometry">
   <Line>
    <Activity />
    <b>Add visualizer</b>
    <small>New node</small>
   </Line>
   <Line>
    <Focus />
    <b>Focus in visualizer</b>
    <small>Reuse a node</small>
   </Line>
   <Line>
    <Workflow />
    <b>Thread flow</b>
    <small>Relationships</small>
   </Line>
   <Line>
    <ChartGantt />
    <b>Run timeline</b>
    <small>Parallel runs</small>
   </Line>
   <Line>
    <FileStack />
    <b>File activity</b>
    <small>Changed files</small>
   </Line>
  </Example>
 ),
 caption: 'Visualizers open from menus only. Add visualizer opens Thread flow. To start on a different chart, choose its name in the menu.',
 steps: [
  <>
   Right-click a task and choose <b>Add visualizer</b>. The new node follows that task. Thread flow also shows its parent, prerequisites and dependents for
   context.
  </>,
  <>
   Right-click the thread between two tasks to follow both ends. Right-click empty map space to start with <b>All threads</b>. On the coordinator,{' '}
   <b>Add visualizer</b> creates the project’s self-updating <b>All threads</b> node, described in the next topic.
  </>,
  <>
   To reuse the visualizer you used most recently, choose <b>Focus in visualizer</b>. To compare two charts side by side, open the menu again and pick{' '}
   <b>Thread flow</b>, <b>Run timeline</b> or <b>File activity</b>.
  </>,
  <>
   You can also use the three dots or a long press on a card, or press <b>Shift F10</b> or the Menu key on a focused card or the map. On a focused thread, press{' '}
   <b>Enter</b>, <b>Space</b> or <b>Shift F10</b>.
  </>
 ]
}

const allThreads: Lesson = {
 name: 'All threads',
 title: 'Follow every thread from the coordinator',
 picture: (
  <Example label="Coordinator menu">
   <Line>
    <Activity />
    <b>Add visualizer</b>
    <small>All threads</small>
   </Line>
   <Line>
    <Chip>
     <Workflow />
     Thread flow
    </Chip>
    <Chip>
     <ChartGantt />
     Run timeline
    </Chip>
    <Chip>
     <FileStack />
     File activity
    </Chip>
   </Line>
   <Line>
    <EyeOff />
    <b>3 hidden</b>
    <small>Hidden by map filters</small>
   </Line>
   <Line>
    <Chip>
     <Eye />3 hidden
    </Chip>
    <Chip tone="active">Reveal</Chip>
    <small>Map filter bar</small>
   </Line>
  </Example>
 ),
 caption: 'Each project has one All threads node. It follows new threads as they appear and never starts work.',
 steps: [
  <>
   Right-click the coordinator, or use its three dots, a long press or <b>Shift F10</b>. Choose <b>Add visualizer</b>, marked <b>All threads</b>. The node opens
   beside the coordinator, linked to it, and follows every thread the map shows, including new ones. Choosing it again brings the existing node into view. Pick{' '}
   <b>Thread flow</b>, <b>Run timeline</b> or <b>File activity</b> in the same menu to open it on that chart.
  </>,
  <>
   Use the scope selector at the top of the node to show only <b>Running</b>, <b>Planned</b>, <b>Succeeded</b> or <b>Attention</b> threads, or return to{' '}
   <b>All threads</b>. Right-click the coordinator’s link and choose <b>Show visualizer</b> to find the node again.
  </>,
  <>
   When filters hide threads, the node shows how many are hidden and why. With a status filter, <b>Reveal</b> in the node shows all threads again and leaves the
   map filters as they are.
  </>,
  <>
   When the map filter, search, focus or folding hide threads, the map’s filter bar shows the hidden count and <b>Reveal</b>. It clears those map filters. The
   visualizer’s own filter stays. Choosing <b>Stop following</b> on one of its threads turns the node into a fixed selection.
  </>
 ]
}

const activityDrawer: Lesson = {
 name: 'Activity drawer',
 title: 'Watch runs from the bottom of the map',
 picture: (
  <Example label="Map · Activity">
   <Line>
    <Activity />
    <b>Activity</b>
    <small>2 active · 1 needs attention · 2 / 4 slots</small>
   </Line>
   <Line>
    <Chip tone="active">
     <Bot />
     Agent runs
    </Chip>
    <Chip>
     <Terminal />
     Execution trace
    </Chip>
    <Chip>
     <Users />
     Agents
    </Chip>
   </Line>
   <Line>
    <Search />
    <b>Search</b>
    <Chip>
     All statuses
     <ChevronDown />
    </Chip>
   </Line>
   <Line>
    <Users />
    <b>Developer</b>
    <Chip>
     Choose a task
     <ChevronDown />
    </Chip>
    <Chip>Assign</Chip>
   </Line>
  </Example>
 ),
 caption: 'The drawer sits below the map, so panning and zooming never cover it. It only shows activity and never starts work by itself.',
 steps: [
  <>
   On <b>Map</b>, the collapsed <b>Activity</b> bar shows active runs, how many need attention and worker slots in use. Zero counts are left out, and <b>—</b>{' '}
   means the board did not report slots. Select the bar to open or close the drawer. Drag the handle on its top edge, or focus the handle and use the arrow
   keys, to resize it. On a phone it opens as a sheet. This browser remembers its state for each project.
  </>,
  <>
   <b>Agent runs</b> lists each run with its status, phase, model, effort, elapsed time and any failure kind. <b>Execution trace</b> lists recorded commands and
   results. <b>Agents</b> lists the team’s worker roles with live runs and assigned tasks. With a tab focused, use the left and right arrow keys, <b>Home</b> or{' '}
   <b>End</b>.
  </>,
  <>
   Type in <b>Search</b> or choose a status in the filter. A note counts rows hidden by the filter, and <b>Clear</b> resets both. Long lists show{' '}
   <b>Show older</b> and <b>Show newer</b>. Select a row to open its task.
  </>,
  <>
   In <b>Agents</b>, select a role for its quick action. It assigns the role to the selected task, asks which task, or starts <b>New task for</b> that role when
   no task can take an agent. You can also pick a task under <b>Choose a task</b> and select <b>Assign</b>, or drag the role onto a task card on the map. Each
   path opens <b>Assign agent</b>. Nothing starts until you confirm there.
  </>
 ]
}

const estimates: Lesson = {
 name: 'Estimates & waiting',
 title: 'Read estimates and waiting reasons',
 picture: (
  <Example label="Active Runs · Developer">
   <Line>
    <Chip>Work 14m</Chip>
    <Chip>Install 2m</Chip>
    <Chip tone="active">Queue 3m</Chip>
   </Line>
   <Line>
    <Hourglass />
    <b>Waiting for integration</b>
    <small>Position 2 of 3</small>
   </Line>
   <Line>
    <Clock3 />
    <b>Est. 8-14 min</b>
    <Chip>Cancel wait</Chip>
   </Line>
   <Line>
    <ArrowRight />
    <b>Next: One run integrates before this one</b>
   </Line>
   <Line>
    <Chip>Est. 5-30 min (rough)</Chip>
    <small>Few finished runs</small>
   </Line>
   <Line>
    <Chip>No estimate yet</Chip>
    <small>Too little history</small>
   </Line>
  </Example>
 ),
 caption: 'Each live run shows where its time went, what it is waiting for and what happens next.',
 steps: [
  <>
   Open <b>Agents → Active Runs</b>. The chips show the time spent in each stage a run has reached: <b>Work</b>, <b>Install</b>, <b>Queue</b>, <b>Test</b>,{' '}
   <b>Review</b> and <b>Publish</b>. Runs without recorded stages or waits leave this part out.
  </>,
  <>
   A run in the integration queue shows its place, such as <b>Position 2 of 3</b>. The blocking reason says why it waits, for example{' '}
   <b>Waiting for integration</b> or <b>Waiting for a review slot</b>. <b>Next:</b> tells you what happens after that.
  </>,
  <>
   <b>Est.</b> is a range for the remaining time, based on the recorded durations of finished runs with the same role. <b>(rough)</b> means there are only a few
   of them. With even fewer there is no range, and the status line above the map can say <b>No estimate yet</b>.
  </>,
  <>
   Estimates are not promises. They change after failures, pauses and new work. While the queue is paused, the status line shows <b>Queue paused</b> instead.
  </>,
  <>
   <b>Cancel wait</b> stops the waiting run after you confirm and keeps its worktree. It does not move the run ahead in the queue.
  </>,
  <>
   In the map’s <b>Activity</b> drawer, <b>Agent runs</b> puts the same details on one line. The collapsed bar adds how many runs are{' '}
   <b>waiting to integrate</b> and the estimate when there is one.
  </>
 ]
}

// A project seen from far away, as the map draws it below 15%: one block per task, and the globe as the landmark.
const FAR_TONES = {done: '#6ae9c8', running: '#9dbbff', review: '#c7b2ff', attention: '#ff8c9a', planned: '#a9b6c4'}
type FarStatus = keyof typeof FAR_TONES
const FAR_ROWS: {y: number; tasks: FarStatus[]}[] = [
 {y: 14, tasks: ['done', 'done', 'done', 'review', 'planned', 'planned']},
 {y: 38, tasks: ['done', 'done', 'running', 'planned', 'planned']},
 {y: 62, tasks: ['done', 'attention', 'planned', 'planned', 'planned', 'planned']},
 {y: 86, tasks: ['done', 'done', 'done', 'running', 'planned']},
 {y: 110, tasks: ['done', 'done', 'planned', 'planned', 'planned', 'planned']}
]
// What runs, is reviewed or needs attention is bright. The rest is dimmed.
const farFill = (status: FarStatus) =>
 status === 'done' || status === 'planned' ? 'color-mix(in srgb,' + FAR_TONES[status] + ' 52%,#111b24)' : FAR_TONES[status]
function FarMap() {
 return (
  <div className="lesson-road">
   <Line>
    <Network />
    <strong>Whole project</strong>
    <small>EXAMPLE · 8%</small>
   </Line>
   <svg viewBox="0 0 400 124" aria-hidden="true">
    {FAR_ROWS.map(({y, tasks}) => (
     <path key={y} d={'M44 62C84 62 78 ' + y + ' 112 ' + y + 'H' + (74 + 46 * tasks.length)} fill="none" stroke="#396074" />
    ))}
    {FAR_ROWS.flatMap(({y, tasks}) =>
     tasks.map((status, i) => {
      const x = 112 + 46 * i
      return <rect key={x + ' ' + y} x={x} y={y - 7} width="30" height="14" rx="3" fill={farFill(status)} />
     })
    )}
    <circle cx="44" cy="62" r="30" fill="#0b141b" stroke={ROLE.mint} strokeWidth="2" />
    <g fill="none" stroke={ROLE.mint} opacity=".75">
     <circle cx="44" cy="62" r="24" />
     <ellipse cx="44" cy="62" rx="11" ry="24" />
     <ellipse cx="44" cy="62" rx="24" ry="9" />
    </g>
   </svg>
   <div style={keyRow}>
    <Swatch fill={farFill('done')} label="Done" />
    <Swatch fill={farFill('running')} label="Running" />
    <Swatch fill={farFill('review')} label="In review" />
    <Swatch fill={farFill('attention')} label="Needs attention" />
    <Swatch fill={farFill('planned')} label="Planned" />
   </div>
  </div>
 )
}

function VisualizerOnMap() {
 return (
  <div className="lesson-road">
   <Line>
    <MousePointer2 />
    <strong>Follow two tasks</strong>
    <small>EXAMPLE</small>
   </Line>
   <svg viewBox="0 0 400 148" aria-hidden="true">
    {['Track geometry', 'Collision tests'].map((name, i) => {
     const color = i ? ROLE.blue : ROLE.mint
     return (
      <g key={name}>
       <rect x="2" y={12 + 72 * i} width="144" height="52" rx="7" stroke="#396074" fill="#0b141b" />
       <text x="12" y={32 + 72 * i} fontSize="13">
        {name}
       </text>
       <path
        transform={'translate(12 ' + (52 + 72 * i) + ')'}
        d={i ? 'M0 0H44l8 -6 8 6h24l10 -12 8 12h20' : 'M0 0h8l10 -10 8 10h10l10 -4 10 4h12l8 -12 12 12h34'}
        fill="none"
        stroke={color}
        strokeWidth="2"
       />
       <circle cx="146" cy={38 + 72 * i} r="4" fill={color} />
       <path
        d={'M150 ' + (38 + 72 * i) + ' C175 ' + (38 + 72 * i) + ' 170 74 196 74'}
        stroke={color}
        fill="none"
        strokeWidth="2.5"
        strokeDasharray=".5 6"
        strokeLinecap="round"
       />
      </g>
     )
    })}
    <rect x="196" y="3" width="202" height="142" rx="8" fill="#0b141b" stroke={ROLE.mint} />
    <circle cx="196" cy="74" r="4" fill={ROLE.mint} />
    <GripHorizontal x="203" y="10" size="16" />
    <text x="225" y="23" fontSize="14">
     2 tasks
    </text>
    <ChevronDown x="286" y="10" size="16" />
    <Pin x="324" y="10" size="16" />
    <Maximize2 x="348" y="10" size="16" />
    <X x="372" y="10" size="16" />
    <path d="M197 34H397 M227 64V130 M276 64V130 M325 64V130 M374 64V130" stroke="#273847" />
    <ChartGantt x="213" y="41" size="16" color={ROLE.mint} />
    <text x="238" y="54" fontSize="14" fill={ROLE.mint}>
     Run timeline
    </text>
    <rect x="227" y="76" width="101" height="12" rx="3" fill={ROLE.mint} />
    <rect x="270" y="105" width="104" height="12" rx="3" fill={ROLE.blue} />
    <MoveDiagonal2 x="377" y="125" size="15" />
   </svg>
   <div style={keyRow}>
    <LineKey dash=".5 4" round label="Task followed by the visualizer" />
   </div>
  </div>
 )
}

const followTasks: Lesson = {
 name: 'Follow tasks',
 title: 'Choose which tasks to watch',
 picture: <VisualizerOnMap />,
 caption: 'Dotted links connect visible tasks to the visualizer. They never add a dependency or start work.',
 steps: [
  <>
   Drag from the output dot on the right of a task to the visualizer. If you started with <b>All threads</b> from empty map space, the chart now follows just
   that task. The coordinator’s <b>All threads</b> node keeps following everything. Drag another task’s output to the same node to compare both.
  </>,
  <>
   Right-click a dotted link to focus on that task or stop following it. Use the selector at the top of the visualizer to switch to a single task or back to{' '}
   <b>All threads</b>.
  </>,
  <>
   To start with a group, Shift-click or Ctrl-click cards, or choose <b>Add to selection</b>. <b>Ctrl A</b> selects all visible cards. Open the selection menu
   to visualize the group.
  </>
 ]
}

const activityNodes: Lesson = {
 name: 'Visualizer nodes',
 title: 'Arrange nodes and inspect activity',
 picture: (
  <Example label="Visualizer controls">
   <Line>
    <GripHorizontal />
    <b>Drag header</b>
    <MoveDiagonal2 />
    <b>Resize corner</b>
   </Line>
   <Line>
    <Pin />
    <b>Pin</b>
    <Maximize2 />
    <b>Expand</b>
    <X />
    <b>Close</b>
   </Line>
   <Line>
    <Chip tone="active">
     <Workflow />
     Thread flow
    </Chip>
    <Chip>
     <ChartGantt />
     Run timeline
    </Chip>
    <Chip>
     <FileStack />
     File activity
    </Chip>
   </Line>
   <Line>
    <ChevronLeft />
    <b>Builder thread · Track geometry</b>
    <small>2 / 6</small>
    <ChevronRight />
   </Line>
  </Example>
 ),
 caption: 'Visualizers pan and zoom with the map. Fit map includes them alongside the task cards.',
 steps: [
  <>
   Drag the header to move a node or drag the corner to resize it. With the grip or corner focused, use the arrow keys. Hold <b>Shift</b> for larger steps. Pin
   the node to lock its position and size on the map.
  </>,
  <>
   Use the expand icon or double-click an unpinned header to fill the map temporarily. Choose the restore icon or press <b>Escape</b> to return. The <b>×</b>{' '}
   closes the visualizer. The mouse wheel zooms the map, also over a visualizer. In the expanded view it scrolls the chart.
  </>,
  <>
   Switch charts with the tabs. On a focused tab use the left and right arrow keys, <b>Home</b> or <b>End</b>. Select an arc, strand, run or file tile, or focus
   it and press <b>Enter</b>. The footer shows what happened, who was involved and when. <b>Live</b> marks work in progress.
  </>,
  <>
   Browse with <b>Previous item</b> and <b>Next item</b>, or use the arrow keys, <b>Home</b> and <b>End</b> on a focused item.
  </>,
  <>
   Keep up to four visualizers per project. Opening a fifth replaces the least recently used unpinned node. If all four are pinned, unpin or close one first.
   This browser remembers your layout for each project.
  </>
 ]
}

const threadFlow: Lesson = {
 name: 'Thread flow',
 title: 'See how threads relate',
 picture: <ThreadFlow />,
 caption: 'Arcs are agent threads grouped by role. Strands are relationships Nexus recorded, not conversations.',
 steps: [
  <>
   Each arc segment is one thread: a task and its agent runs. Segments are grouped and colored by role: mint Builders, blue Researchers, violet Reviewers, gold
   Coordination and grey Other. A dot beside an arc marks a live thread. Faded arcs are context outside the scope. A faint dashed arc has no runs yet.
  </>,
  <>
   Curved strands join related threads. A solid strand is a <b>Dependency</b>, long dashes a <b>Parent</b>, short dashes a <b>Reviewer handoff</b>, dots a{' '}
   <b>Worktree inspection</b> and dash-dots <b>Shared files</b>, the same relative path changed in separate worktrees. A strand takes the color of the thread it
   starts from.
  </>,
  <>
   Strands are observed relationships, not communication. Nexus does not record agents talking to each other, so a strand never means a message was sent. A
   light travels along a live strand.
  </>,
  <>
   Select an arc to show its name in the center and highlight its strands. On busy boards quieter threads and extra links are left out, and a note says how
   many.
  </>
 ]
}

const runTimeline: Lesson = {
 name: 'Run timeline',
 title: 'Follow runs side by side',
 picture: <RunTimeline />,
 caption: 'Each lane is one agent run. Lanes that overlap in time ran in parallel.',
 steps: [
  <>
   Each lane is one run, labeled with its profile and task. Time runs left to right from the first shown start. Overlapping lanes ran at the same time, and
   inspecting a run reports how many others it overlapped. Reviews and read-only inspections indent under their run with ↳ and a dashed handoff connector.
  </>,
  <>
   Bars follow recorded phases. Solid role color is work, hatched gold is an observed wait, violet is review and blue is a check. A lighter start covers the
   time before the first recorded phase. An hourglass marks a run that is waiting now, for example on a permission request.
  </>,
  <>
   A live run ends in a glowing dot at the <b>now</b> line. A wider visualizer shows each finished run’s duration. Grey hatching means phases predate the recent
   activity log. <b>end not recorded</b> and <b>No start time recorded</b> mark missing times. Up to 24 runs appear, and a note counts the rest.
  </>
 ]
}

const fileActivity: Lesson = {
 name: 'File activity',
 title: 'See which files changed',
 picture: <FileActivity />,
 caption: 'Tile size follows changed lines. Color shows the role that touched a file most.',
 steps: [
  <>
   Each tile is a file changed by runs in the current scope. Larger tiles had more lines added and removed. Files without counts get a typical size. Color shows
   the role with the most contributing runs.
  </>,
  <>
   A tile shows the file name, folder and counts such as <b>+42 −7</b>. <b>partial</b> means some contributors reported no counts. A hatched tile reads{' '}
   <b>Line counts unknown</b>.
  </>,
  <>
   A dashed gold border and <b>shared</b> mark a path changed in more than one worktree. Select a tile to list each contributing run with its own counts.
  </>,
  <>
   Up to 48 tiles appear. Smaller files are grouped into a <b>+N more files</b> tile. Private paths are never drawn, and a lock note counts how many were
   hidden.
  </>
 ]
}

const activityLimits: Lesson = {
 name: 'Limits & privacy',
 title: 'Know what activity charts can show',
 picture: (
  <Example label="Activity data">
   <Line>
    <Monitor />
    <b>This PC</b>
    <small>Paths · line counts · phases</small>
   </Line>
   <Line>
    <Lock />
    <b>Studio Remote</b>
    <small>Sanitized activity only</small>
   </Line>
   <Line>
    <Activity />
    <b>Reduced motion</b>
    <Chip>Still dots</Chip>
   </Line>
   <Line>
    <Chip tone="warning">—</Chip>
    <b>Not recorded</b>
    <small>Never estimated</small>
   </Line>
  </Example>
 ),
 caption: 'Charts show only what Nexus recorded. Studio Remote receives less detail than This PC.',
 steps: [
  <>
   Every chart is built from recorded tasks, runs and events. Missing values stay unknown and say so, for example <b>Time not recorded</b> or{' '}
   <b>end not recorded</b>. Nexus never fills gaps with estimates.
  </>,
  <>
   Estimates of remaining time appear only where they are labeled, such as <b>Est.</b> in <b>Active Runs</b>, the Activity drawer and the status line above the
   map. They are never drawn into a chart.
  </>,
  <>
   History is limited to what the board still holds: the newest tasks, the latest runs and a recent event feed. Each chart notes when older items are left out.
   The task graph covers only the last 60 seconds.
  </>,
  <>
   In <b>Settings → Appearance</b>, <b>Reduced</b> animation intensity, or <b>System</b> with reduced motion on your device, stops pulses and travelling lights.
   Live items keep a still dot.
  </>,
  <>
   <b>This PC</b> shows file paths, line counts, shared-file links and detailed phases. Owner-only <b>Studio Remote</b> receives sanitized activity. Thread flow
   omits shared-file links, Run timeline shows sanitized phases and File activity counts working-file updates per run without names or line counts. Remote keeps
   fewer recent events, so task graphs show <b>≥</b> or <b>—</b> more often.
  </>,
  <>Visualizer layouts stay in this browser under a key derived from the project name, never its folder.</>
 ]
}

const failures: Lesson = {
 name: 'Failures & recovery',
 title: 'Understand why a run stopped',
 picture: (
  <Example label="Active Runs · Needs attention">
   <Line>
    <Chip tone="warning">Provider</Chip>
    <small>The provider rate limit was reached before the run could finish.</small>
   </Line>
   <Line>
    <Chip tone="active">Inspect the run output</Chip>
    <small>Retry the attempt · automatic</small>
   </Line>
   <Line>
    <Chip tone="warning">Verification</Chip>
    <small>Rerun the configured checks</small>
   </Line>
  </Example>
 ),
 caption: 'Each stopped run gets one failure kind and a short summary with paths, keys and email addresses removed.',
 steps: [
  <>
   Open <b>Agents → Active Runs</b> and look under <b>Needs attention</b>. The <b>Agent runs</b> tab in the Activity drawer also marks the failure kind. The
   kinds are <b>Stalled</b>, <b>Provider</b>, <b>Permission</b>, <b>Verification</b>, <b>Interrupted</b> and <b>Unclassified</b>.
  </>,
  <>
   <b>Stalled</b> and <b>Interrupted</b> offer <b>Resume the preserved attempt</b>, <b>Retry the attempt</b> and <b>Inspect the run output</b>. <b>Provider</b>{' '}
   offers a retry and inspection. <b>Permission</b> offers <b>Request operator approval</b>. <b>Verification</b> offers <b>Rerun the configured checks</b>.{' '}
   <b>Unclassified</b> offers inspection and a retry.
  </>,
  <>
   <b>Inspect the run output</b> opens the run. On the PC, <b>Resume the preserved attempt</b> opens the run’s Resume form when one is available. Other options
   are listed as guidance. <b>· automatic</b> marks an option Nexus may take by itself.
  </>,
  <>
   Only a retry or resume can happen automatically, only after a failed or stalled main run, and only within <b>Maximum retries</b>, with no more than three
   automatic attempts. Verification and permission failures, approvals and reruns of checks are never automatic. The one opt-in exception is{' '}
   <b>Return failed checks to the builder for repair</b>. After a restart, interrupted runs wait for you and their queue is paused.
  </>,
  <>
   You can opt in to resuming interrupted runs after a restart with <b>Recovery</b> under <b>Settings → General → Faster verified delivery</b>. Nexus compares
   each run with Git first and stays within the same limit. Permission denials, review rejections, conflicts, failed checks and runs you stopped still wait for
   you.
  </>
 ]
}

const restartRecovery: Lesson = {
 name: 'After a restart',
 title: 'Recover after a restart',
 picture: (
  <Example label="Reconciling after restart">
   <Line>
    <GitMerge />
    <b>Merge found in Git</b>
    <small>Recorded, never repeated</small>
   </Line>
   <Line>
    <RotateCcw />
    <b>Unfinished work</b>
    <Chip tone="active">Resumes</Chip>
   </Line>
   <Line>
    <ShieldCheck />
    <b>Finished work</b>
    <small>New check and review</small>
   </Line>
   <Line>
    <CircleAlert />
    <b>Failed check</b>
    <Chip tone="warning">Waits for you</Chip>
   </Line>
  </Example>
 ),
 caption: 'Nexus compares interrupted runs with Git before anything continues. Automatic resume is off until you switch it on.',
 steps: [
  <>
   Without the option, interrupted runs wait for inspection after a restart and their queues are paused. To let safe work continue, switch on{' '}
   <b>Recovery · resume interrupted runs after reconciliation</b> under <b>Settings → General → Faster verified delivery</b> on the PC.
  </>,
  <>
   Nexus then compares each <b>Interrupted</b> run with Git, its recorded check and review, and the publication records. A merge that already landed is recorded
   and never repeated. With automatic publishing on, it is published only if that has not happened yet and both its check and review are on record as passed.
  </>,
  <>
   Unfinished work resumes in its own worktree. Finished work goes back to integration as a new candidate with a new check and independent review. Earlier
   results are not reused.
  </>,
  <>
   Automatic resumes stay within <b>Maximum retries</b>, with no more than three automatic attempts. A queue that the restart paused continues when work
   resumes. A queue you paused stays paused.
  </>,
  <>
   Never resumed automatically: permission denials, review rejections, conflicts, failed checks and anything you stopped. Work that Nexus cannot find or confirm
   waits too. Look under <b>Needs attention</b> in <b>Agents → Active Runs</b>.
  </>
 ]
}

const modelUsed: Lesson = {
 name: 'Model & effort used',
 title: 'See which model actually ran',
 picture: (
  <Example label="Active Runs · Developer">
   <Line>
    <Bot />
    <b>Claude Opus 5.6</b>
    <Chip tone="active">Exact</Chip>
    <small>High effort</small>
   </Line>
   <Line>
    <Check />
    <b>Exact version confirmed</b>
    <small>Model reported · effort as requested</small>
   </Line>
   <Line>
    <Chip tone="warning">Different model reported</Chip>
    <ArrowRight />
    <b>Run fails</b>
    <small>No fallback</small>
   </Line>
  </Example>
 ),
 caption: 'Nexus records the model and effort each run used and where that information came from.',
 steps: [
  <>
   <b>Agents → Active Runs</b> shows each run’s requested model, what the provider reported about it and the effort, with their source:{' '}
   <b>Reported by provider</b>, <b>Model reported · effort as requested</b> or <b>As requested</b>. The Activity drawer’s <b>Agent runs</b> tab shows the same
   model and evidence with the requested effort. <b>Model unavailable</b> means nothing was recorded. Verification runs show <b>Configured check</b>.
  </>,
  <>
   A confirmed exact version gets an <b>Exact</b> chip and <b>Exact version confirmed</b>, with the snapshot date when the provider reported one. A family entry
   shows <b>Followed Claude Code · ran as</b> and the reported version. A different model shows <b>Requested … · provider reported …</b> in gold.
  </>,
  <>
   If the provider reports a model other than the one requested, the run fails as a <b>Provider</b> failure. Nexus never falls back to another model. If it
   reports a different effort, the run keeps the requested effort and Nexus logs a notice.
  </>,
  <>Fix account access or choose a different model, then retry. Runs that are already going keep the model and effort they started with.</>
 ]
}

const reviewAnywhere: Lesson = {
 name: 'Review anywhere',
 title: 'Decide from your phone',
 picture: (
  <Example label="Nexus on your phone">
   <Line>
    <FileDiff />
    <b>Add recipe filter</b>
    <Chip>Decline</Chip>
    <Chip tone="active">Approve</Chip>
   </Line>
   <Line>
    <ShieldCheck />
    <b>npm install howler</b>
    <Chip>Deny</Chip>
    <Chip tone="active">Allow once</Chip>
   </Line>
   <Line>
    <Settings2 />
    <b>Switches for this</b>
    <small>Only on your PC</small>
   </Line>
  </Example>
 ),
 caption: 'Both switches are off until you turn them on at your PC. The website can never change them.',
 steps: [
  <>
   On your PC, open <b>Settings → Connections → Approve from your website or phone</b>. <b>Review and approve changes from the website</b> is for finished
   changes. <b>Answer permission requests from the website</b> is for a worker that waits for your yes. Both count for all projects.
  </>,
  <>
   On your phone, open Nexus on your website and look under <b>Project → Attention</b>. Choose <b>Inspect run</b>. If Nexus took pictures of the change,{' '}
   <b>Pictures</b> shows the pages before and after it.
  </>,
  <>
   <b>Read the change</b> shows its text. <b>Approve</b> works once all of it has arrived on your phone. If a part is private, too long to show or not text,
   such as a picture or a sound, approve the change at your PC.
  </>,
  <>
   <b>Decline</b> merges nothing and keeps the work. <b>Send back</b> asks what the worker should change and lets it continue. <b>Retry merge</b> appears when a
   merge did not go through.
  </>,
  <>
   For a permission request, read the command and its folder. What stands below is only what the worker says about it. Then choose <b>Allow once</b>, which asks
   you once more, or <b>Deny</b>. When the clock runs out, the request counts as denied. Set that time on your PC under{' '}
   <b>How long a worker waits for your answer</b>.
  </>,
  <>
   A no always counts. What a yes needs is your choice on the PC. <b>Confirm each yes with a fingerprint on a paired device</b> is recommended. With{' '}
   <b>The website sign-in is enough</b>, anyone who gets into your website account could let a command run on your PC. Approving a finished change never asks
   for a fingerprint, so protect that account well.
  </>
 ]
}

const pairDevice: Lesson = {
 name: 'Pair your phone',
 title: 'Say yes with your fingerprint',
 picture: (
  <Example label="The same number on both screens">
   <Line>
    <Smartphone />
    <b>Your phone</b>
    <Chip tone="active">482 913</Chip>
   </Line>
   <Line>
    <Monitor />
    <b>Your PC</b>
    <Chip tone="active">482 913</Chip>
   </Line>
   <Line>
    <FingerprintPattern />
    <b>From then on</b>
    <small>Fingerprint, face or PIN</small>
   </Line>
  </Example>
 ),
 caption: 'Your fingerprint never leaves the phone. Your PC receives a signature that fits one request and works once.',
 steps: [
  <>
   On your PC, open <b>Settings → Connections</b> and switch on <b>Answer permission requests from the website</b>.
  </>,
  <>
   On your phone, open Nexus on your website in Chrome, go to <b>Settings → Connections</b> and tap <b>Pair this device</b>. Confirm with your fingerprint, face
   or PIN. The phone then shows a number with six digits.
  </>,
  <>
   On your PC, the phone now stands under <b>Paired devices</b>. Compare the number there with the one on the phone. If they are the same, choose <b>Allow</b>.
   If not, choose <b>Remove</b>, because that is not your phone.
  </>,
  <>
   With <b>Confirm each yes with a fingerprint on a paired device</b> chosen on your PC, <b>Allow once</b> now asks for your fingerprint, face or PIN.{' '}
   <b>Deny</b> and approving a finished change never ask for it. For them, your website sign-in is enough.
  </>,
  <>
   If you lose the phone, choose <b>Remove</b> beside it on your PC. It can no longer allow anything.
  </>
 ]
}

const compatibility: Lesson = {
 name: 'Compatibility',
 title: 'Check that the dashboard and engine match',
 picture: (
  <Example label="Settings · General">
   <Line>
    <ShieldCheck />
    <strong>Version and compatibility</strong>
   </Line>
   <Line>
    <b>Dashboard (browser bundle)</b>
    <small>Nexus · contract {CONTRACT_VERSION}</small>
   </Line>
   <Line>
    <b>Engine</b>
    <small>Nexus · contract {CONTRACT_VERSION}</small>
   </Line>
   <Line>
    <Chip tone="active">
     <Check />
     Dashboard and engine are compatible
    </Chip>
   </Line>
  </Example>
 ),
 caption: 'This PC and Remote use the same check. A mismatch notice can be hidden, but incompatible Remote connections stay read-only.',
 steps: [
  <>
   Open <b>Settings → General</b> on This PC or in Remote and find <b>Version and compatibility</b>. It compares this browser’s dashboard with the engine on
   This PC and lists missing features and any models or efforts it does not recognize.
  </>,
  <>
   <b>Some features are not available</b> names what is missing. <b>Engine version not reported</b> means an older engine, and everything works as before.
  </>,
  <>
   Only an incompatible engine shows a <b>Version mismatch</b> notice outside Settings. Follow its advice, such as{' '}
   <b>Reload this page to get the current dashboard.</b> or <b>Update the engine on This PC.</b>, or choose <b>Hide</b>. Unknown models and efforts are never
   replaced by another model or effort.
  </>
 ]
}

const lessons: Chapter[] = [
 {
  name: 'Start here',
  label: 'First plan',
  more: [lazyMode, whatsNew39, navigation, sameProject, search, appearance, conversations, chatStyle, workerGuidance],
  title: 'Plan your first change',
  picture: (
   <Example label="Chat · your first plan">
    <Line>
     <Chip>Map</Chip>
     <Chip>Task Board</Chip>
     <Chip tone="active">Chat</Chip>
    </Line>
    <Line>
     <Bot />
     <b>Coordinator</b>
     <small>Review before running</small>
    </Line>
    <div className="lesson-input">Plan a filter for vegetarian recipes. Include tests.</div>
   </Example>
  ),
  caption: 'The coordinator plans the work. Workers carry out individual tasks.',
  steps: [
   <>
    Choose a project at the top, or select <b>+ Add project</b> in the same list.
   </>,
   <>
    Choose <b>Chat</b> at the top left. Tell the coordinator what you want and how to check it. If chat is disabled, open <b>Settings → General</b> and check
    project verification.
   </>,
   <>
    Leave <b>Start proposed tasks automatically</b> off for your first plan. Select any proposed step to see task details. Then answer the coordinator’s
    question: say <b>yes</b> to start exactly these tasks, or <b>no</b> to leave them planned.
   </>,
   <>
    To start all planned work, including older tasks, open <b>Map</b> and choose <b>Run parallel</b> or <b>Run in order</b>. Your project’s merge and publishing
    rules apply either way. Agent requests use account quota.
   </>
  ]
 },
 {
  name: 'Add a project',
  label: 'Projects',
  more: [files, storage],
  title: 'Where is your project?',
  picture: (
   <Example label="+ Add project">
    <Line>
     <Chip tone="active">
      <FolderGit2 />
      Open local folder
     </Chip>
    </Line>
    <Line>
     <Chip>
      <Import />
      Import from GitHub
     </Chip>
    </Line>
    <Line>
     <Chip>
      <GitBranch />
      Create new project
     </Chip>
    </Line>
   </Example>
  ),
  caption: 'Choose + Add project in the project list or Settings → General. Local folders require This PC mode.',
  steps: [
   <>
    Already have the code? <b>Open local folder</b> uses the folder you paste and detects its GitHub origin. Initialize Git only if needed. Commit the files
    agents should see.
   </>,
   <>
    Only on GitHub? <b>Import from GitHub</b> clones the HTTPS repository URL. Private repositories use the PC’s Git Credential Manager. Keep tokens out of
    URLs.
   </>,
   <>
    Starting from scratch? <b>Create new project</b> creates an empty Git repository at a new path. Both folder options can connect a GitHub URL or create a
    private repository. Make the first push before turning on automatic publishing.
   </>
  ]
 },
 {
  name: 'Deployments',
  title: 'Publish a project on Cloudflare',
  picture: (
   <Example label="Settings · Deployments">
    <Line>
     <Chip>
      <FolderGit2 />
      GitHub
     </Chip>
     <ArrowRight />
     <Chip>orbit-deploy</Chip>
    </Line>
    <Line>
     <Chip tone="active">
      <Check />
      Build passed
     </Chip>
     <ArrowRight />
     <Chip>Worker</Chip>
    </Line>
   </Example>
  ),
  caption: 'The production branch is orbit-deploy. A push to that branch can change the live site.',
  steps: [
   <>
    Open <b>Settings → Deployments</b> or select the setup option during GitHub import. Check the detected repository, template and commands. Only connect code
    you trust.
   </>,
   <>
    Choose a new or existing Worker. Review its domain, access and preview settings before connecting. A private GitHub repository can still publish a public
    site.
   </>,
   <>
    For ongoing updates, enable verified merging, then turn on both switches under <b>Automatic publishing</b>. Check deployment history and logs after a
    release.
   </>,
   <>
    In the owner’s Studio, open <b>Settings → Deployments</b> to see uptime and incidents. Choose a safe read-only path such as <b>/health</b> and a short piece
    of text a healthy response always contains. Check it before enabling automatic rollback.
   </>,
   <>
    If your PC is offline, open Nexus in Studio to see cloud checks for all monitored projects. Rollback restores a previous Worker version. Database changes
    stay in place.
   </>
  ]
 },
 {
  name: 'Map & dependencies',
  label: 'Links',
  more: [nodes, layout, zoomFar, templates],
  title: 'Show what has to happen first',
  picture: <TaskGraph />,
  caption: 'Both tasks on the right depend on the filter definition. They can start together once it succeeds.',
  steps: [
   <>
    Choose <b>New task</b>. Give it a title, instructions and acceptance criteria. Use <b>Parent task</b> to group work. Under <b>Run after</b>, select every
    prerequisite that must succeed first.
   </>,
   <>
    Drag the middle connector on a task’s right edge to another card’s left edge to add a dependency. The lower connector makes a child instead. To create a
    follow-up, drop the middle connector on empty space.
   </>,
   <>
    For a menu instead of dragging, open the three dots on a card and choose <b>Link existing node</b>, <b>Add prerequisite</b> or <b>Add follow-up</b>.
   </>,
   <>
    Select a dependency line to insert a task, verification or decision between two steps. Choose <b>Disconnect</b> to remove the link while keeping both cards.
   </>
  ]
 },
 {
  name: 'Roles & assignment',
  title: 'Choose who does the work',
  picture: (
   <Example label="Task details">
    <Line>
     <FileCode2 />
     <b>Add filter control</b>
     <small>Planned</small>
    </Line>
    <Line>
     <Chip>
      <Users />
      Developer
     </Chip>
     <ArrowRight />
     <Chip tone="active">Deploy now</Chip>
    </Line>
    <Line>
     <ShieldCheck />
     <b>Reviewer</b>
     <small>Read only</small>
    </Line>
   </Example>
  ),
  caption: 'A builder edits a separate working copy. A reviewer can inspect those changes.',
  steps: [
   <>
    Use a researcher to investigate, a builder to edit files and a reviewer to check the result. Add conventions in <b>Project → Memory</b> on the PC so agents
    share context.
   </>,
   <>
    Drag a role from the <b>Agents</b> tab of the map’s <b>Activity</b> drawer onto a task, or select a task and choose <b>Assign or deploy agent</b>. Check the
    profile and model. <b>Deploy now</b> starts work immediately. On the PC, <b>Assign only</b> saves a choice for later.
   </>,
   <>Give simultaneous builders separate tasks and file scopes. One builder works on a task at a time. Review scope and acceptance criteria before starting.</>
  ]
 },
 {
  name: 'Models & effort',
  label: 'Model choices',
  more: [severalModels],
  title: 'Separate planning from execution',
  picture: (
   <Example label="Model choices">
    <Line>
     <Bot />
     <b>Coordinator</b>
     <Chip>Astra · Lite</Chip>
    </Line>
    <Line>
     <Network />
     <b>Mixed</b>
     <Chip tone="active">
      <Check />
      Enabled
     </Chip>
    </Line>
    <Line>
     <Users />
     <b>Reviewer</b>
     <Chip>Claude Sonnet · Low</Chip>
    </Line>
   </Example>
  ),
  caption: 'A pinned profile wins over the task’s model. Otherwise the worker uses the task choice or the header default.',
  steps: [
   <>
    Set worker defaults in the header. Choose the coordinator model and effort in <b>Chat</b> or from the globe’s three-dot menu. Changes apply to the selected
    project.
   </>,
   <>
    Turn on <b>Mixed</b> for per-task choices on new plans. The coordinator can choose the default, Astra, Claude Sonnet, Claude Opus or Claude Fable. Pin a
    worker under <b>Agents → Profiles → Role settings</b> to keep its choice fixed.
   </>,
   <>
    Claude or Mixed can send project files, instructions and conversation context to Anthropic. Keep secrets out of the project and prompts. Claude workers run
    only the checks you approved. Use Codex for other command-line work or live guidance.
   </>
  ]
 },
 {
  name: 'Team presets',
  label: 'Presets',
  more: [profilesFolded, builtIns, manageTeams, routing, fable, exactVersion],
  title: 'Apply a team to one project',
  picture: (
   <Example label="Team presets · Preview">
    <Line>
     <Users />
     <b>Debugging</b>
     <Chip tone="active">
      <Eye />
      Preview
     </Chip>
    </Line>
    <Line>
     <Settings2 />
     <b>Builder effort</b>
     <Chip>medium</Chip>
     <ArrowRight />
     <Chip tone="active">high</Chip>
    </Line>
    <Line>
     <Lock />
     <b>Restrictions</b>
     <small>+1 file scope</small>
    </Line>
    <Line>
     <FolderGit2 />
     <b>Recipe book</b>
     <small>Working copy</small>
    </Line>
   </Example>
  ),
  caption: 'Preview lists every setting and restriction that will change. Applying a team affects only the selected project.',
  steps: [
   <>
    Nexus captures your original setup once as <b>Default</b> and keeps it permanently. You can always return to it, whichever teams you try.
   </>,
   <>
    Open <b>Agents → Profiles → Team library</b> and choose <b>Preview &amp; apply</b> beside a team. You see each setting and restriction that would change
    before you confirm.
   </>,
   <>Applying a team creates a working copy for the current project. Other projects keep their own teams.</>,
   <>
    Customize the working copy as needed. Your edits stay with the project and never alter the library automatically. Save them as a team when you want to reuse
    them.
   </>
  ]
 },
 effortByRisk,
 {
  name: 'Tests & setup',
  label: 'Project check',
  more: [approvedChecks, browserTests],
  title: 'Check a project before running it',
  picture: (
   <Example label="Project verification">
    <Line>
     <Chip>Detect tests</Chip>
     <ArrowRight />
     <Chip tone="active">Configured</Chip>
    </Line>
    <Line>
     <b>Node built-in tests</b>
     <ChevronDown />
     <Chip>Apply</Chip>
    </Line>
    <Line>
     <Chip>
      <Play />
      Test now
     </Chip>
     <ArrowRight />
     <Chip tone="active">
      <Check />
      Passed
     </Chip>
    </Line>
   </Example>
  ),
  caption: 'Detection reads tracked files. Test now executes the configured checks in a sandbox.',
  steps: [
   <>
    Open <b>Settings → General → Project verification</b>. New projects use a recommended test suite when detected. Use <b>Detect tests</b> after changing the
    project. Read the reason for a recommendation before using <b>Apply</b> to replace a configuration.
   </>,
   <>
    Choose <b>Test now</b> on a clean, committed revision. In an isolated worktree, Nexus tries offline setup first, then public npm or Python package sources
    for supported projects. The tests themselves run without internet access. Private registries, native builds and missing runtimes may need manual setup on
    the PC.
   </>,
   <>Read the result. A passing test run checks the current revision. Verified merges still test the combined changes and require independent review.</>
  ]
 },
 {
  name: 'First tests',
  title: 'When no supported suite is found',
  picture: (
   <Example label="First test plan">
    <Line>
     <Chip tone="warning">No suite detected</Chip>
     <ArrowRight />
     <Chip>
      <Bot />
      Ask coordinator
     </Chip>
    </Line>
    <div className="lesson-input">Add a test for an empty recipe list and one for the vegetarian filter.</div>
    <Line>
     <FileCode2 />
     <b>orbit.verify.test.cjs</b>
     <small>2 tests</small>
    </Line>
   </Example>
  ),
  caption: 'A starter suite defines how to run tests. It cannot pass until there are real tests to run.',
  steps: [
   <>
    When an imported code project has no recognized suite, Nexus asks the coordinator whether Node built-in tests or Python unittest fit. For an existing
    project, open <b>Settings → General → Project verification</b> and choose <b>Ask coordinator</b> when offered.
   </>,
   <>
    If a runner fits, review the proposed <b>Developer</b> task on the mission map. Choose <b>Create &amp; verify tests</b> in <b>Settings → General</b> to run
    it. The change must pass tests and independent review before merging.
   </>,
   <>
    If neither runner fits, inspect the project on the PC. Configure a trusted, noninteractive check there or add a supported suite, commit it and detect again.
    Studio only offers approved choices.
   </>
  ]
 },
 {
  name: 'Run the plan',
  label: 'Scheduling',
  more: [talking, workerGuidance, scheduledJobs],
  title: 'Schedule one task or several',
  picture: (
   <Example label="Mission map">
    <Line>
     <Chip>
      <ListChecks />
      Run in order
     </Chip>
     <small>01 → 02 → 03</small>
    </Line>
    <Line>
     <Chip tone="active">
      <Play />
      Run parallel
     </Chip>
     <small>01 → 02 + 03</small>
    </Line>
    <Line>
     <Pause />
     <b>Pause queue</b>
     <small>2 running</small>
    </Line>
   </Example>
  ),
  caption: 'Workers can run together. On Windows, npm installs take turns and temporary file locks retry automatically.',
  steps: [
   <>
    In <b>Chat</b>, say “start” and answer the question with <b>yes</b>. It names every task that would start. To start a new proposal without that question,
    check <b>Start proposed tasks automatically</b> before sending the request. Review the confirmation prompt before choosing <b>Send and start</b>.
   </>,
   <>
    On <b>Map</b>, check all planned and retrying tasks, including older work. <b>Run parallel</b> queues them all and starts independent steps together.{' '}
    <b>Run in order</b> starts one worker at a time.
   </>,
   <>
    Higher priority numbers go first among ready tasks. On the PC, open <b>Task Board</b> and drag cards to order equal priorities. If a decision blocks work,
    inspect it before choosing <b>Approve decision</b>.
   </>,
   <>
    Two options under <b>Settings → General → Faster verified delivery</b> change this when switched on. With <b>Scheduling</b>, tasks of equal priority that
    unlock the most work start first, and new builders wait while too many runs are waiting to integrate. The map then shows{' '}
    <b>New starts slowed · integration is behind</b>. With <b>Time limits</b>, time in the integration queue has its own limit, <b>Queue wait · min</b>, and no
    longer counts as builder runtime.
   </>,
   <>
    Use <b>Pause queue</b> to prevent new starts while current workers finish. Resume when ready. To interrupt an active worker, open its run and choose Stop.
   </>
  ]
 },
 {
  name: 'Review & merge',
  label: 'Merging',
  more: [pictures],
  title: 'Decide what reaches the branch',
  picture: (
   <Example label="Verified automatic">
    <Line>
     <GitBranch />
     <b>Combined changes</b>
     <small>Candidate</small>
    </Line>
    <Line>
     <Chip tone="active">
      <Check />
      Tests
     </Chip>
     <span>+</span>
     <Chip tone="active">
      <Check />
      Review
     </Chip>
     <ArrowRight />
     <GitMerge />
    </Line>
    <Line>
     <Chip tone="warning">Failed check</Chip>
     <ArrowRight />
     <b>Merge blocked</b>
    </Line>
   </Example>
  ),
  caption: 'A verified merge needs both checks. A request to allow a command is a separate decision.',
  steps: [
   <>
    On the PC, choose a merge mode in <b>Settings → General</b>. <b>Verified automatic</b> tests the combined revision and requires an independent reviewer.{' '}
    <b>Direct automatic</b> skips those safeguards.
   </>,
   <>
    For <b>Manual approval</b>, open <b>Project → Changes</b> on the PC and inspect the diff. Choose <b>Approve and merge</b> or <b>Decline</b>. Review again if
    the candidate changes. <b>Review anywhere</b> shows how to do this on your phone.
   </>,
   <>
    Open <b>Project → Attention</b> for blocked work and permission requests. Read the command and its scope before allowing any one-time exception.
   </>
  ]
 },
 fasterDelivery,
 {
  name: 'Trace & recovery',
  label: 'Live runs',
  more: [failures, modelUsed, evidence],
  title: 'Follow a run and recover safely',
  picture: (
   <Example label="Execution trace">
    <Line>
     <Terminal />
     <small>09:42</small>
     <b>Developer</b>
     <span>Implementing</span>
    </Line>
    <Line>
     <Activity />
     <small>09:45</small>
     <b>Check</b>
     <span className="gold">Failed</span>
    </Line>
    <Line>
     <Chip>
      <Square />
      Stop run
     </Chip>
     <ArrowRight />
     <Chip>Resume</Chip>
    </Line>
   </Example>
  ),
  caption: 'The trace records events. The run list shows individual agents and attempts.',
  steps: [
   <>
    Open <b>Agents → Active Runs</b> or the map’s <b>Activity</b> drawer to see who is working. Select a run or follow the event log under{' '}
    <b>Timeline → Execution</b>. On the PC, inspect changes and send guidance when the live run supports it.
   </>,
   <>
    Use the stop control for an active run. Stopping a builder keeps its working copy. On the PC, open the retained run, describe what to fix and choose{' '}
    <b>Resume</b> when offered.
   </>,
   <>
    If integration failed, address the reported cause first. <b>Retry integration</b> can merge automatically after success. For manual review use{' '}
    <b>Refresh candidate</b> and inspect the new diff.
   </>
  ]
 },
 restartRecovery,
 {
  name: 'Activity',
  label: 'Task graph',
  more: [activityDrawer, openActivity, allThreads, followTasks, activityNodes, threadFlow, runTimeline, fileActivity, activityLimits],
  title: 'Read a task’s recent activity',
  picture: <ActivityGraphs />,
  caption: 'Each graph covers the last 60 seconds in 3-second steps. The number counts its events. These shapes are examples.',
  steps: [
   <>
    Task and verification cards on <b>Map</b> show a compact graph. Each point counts the task’s recorded events in 3 seconds, such as state and phase changes,
    commands, file updates, messages and approvals. Token usage and other bookkeeping are not counted. The number shows events per minute.
   </>,
   <>
    Each role has a color. Read the label for its status. A pulsing dot means an event arrived in about the last 15 seconds. A running task without a recent
    event turns <b>Quiet</b>, and its connector light stops. The coordinator globe speeds up as more agents work.
   </>,
   <>
    A dashed baseline with <b>—</b> means the history is unavailable. The recent event feed may not reach back far enough, events may lack timestamps or a
    finished task may have no recorded end. <b>≥</b> before the number means the start of the window is no longer in the feed, so the count is a minimum.
   </>,
   <>
    The graph freezes when work ends. Completed tasks show the successful run’s duration in minutes and seconds when available. After a retry, <b>#2</b> shows
    the attempt and a dotted line marks each restart in the window.
   </>,
   <>Groups show how many steps are done. Milestones and decisions show prerequisite progress. Linked notes show their parent’s status.</>,
   <>
    The graph ignores the pointer, so clicks, drags and menus still reach the card. Screen readers announce its state and event count. To explore further,
    choose <b>Add visualizer</b> from the card’s menu.
   </>
  ]
 },
 estimates,
 {
  name: 'Git & sync',
  label: 'Sync',
  more: [roadmap, milestones],
  title: 'Know where changes are saved',
  picture: (
   <Example label="Local Git sync">
    <Line>
     <GitBranch />
     <b>Current branch</b>
     <small>a1c923fe</small>
    </Line>
    <Line>
     <Chip>
      <GitMerge />
      Sync now
     </Chip>
     <ArrowRight />
     <Chip tone="active">Synced</Chip>
    </Line>
    <Line>
     <GitBranch />
     <b>Paired branch</b>
     <small>a1c923fe</small>
    </Line>
   </Example>
  ),
  caption: 'Local sync shares commits between paired branches. GitHub publishing is a separate action.',
  steps: [
   <>Commit your work on the PC. A new worktree is a separate folder based on committed files. Save or commit local edits before starting workers.</>,
   <>
    If the project has a local pair, open <b>Settings → General → Local Git sync</b>. Check both branch names and commit IDs. Choose <b>Sync now</b> and read
    any blocked status before trying again.
   </>,
   <>
    To inspect GitHub on the PC, choose <b>Detect GitHub origin</b>, then <b>Sync pull requests</b>. This reads pull requests, checks and reviews. It does not
    push your work.
   </>
  ]
 },
 {
  name: 'Budget & history',
  label: 'Budget',
  more: [archive, conversations, evidence],
  title: 'Keep track of usage and progress',
  picture: <BudgetChart />,
  caption: 'This sample project has used 18,000 of its 30,000 reported tokens. Active runs may still consume more.',
  steps: [
   <>
    Open <b>Project → Resources</b> or select a performance graph in the header to inspect usage, available slots and PC load. A slot allows a worker to run.
    Check project and global slot limits if work is queued.
   </>,
   <>
    On the PC, set a project token limit in <b>Settings → General → Scheduling</b>. Zero means unlimited. Reaching the limit blocks new starts. Active runs can
    exceed the limit.
   </>,
   <>
    Open <b>Timeline → History</b> for archived work or <b>Project → Merged</b> for integrated changes. To undo a merge on the PC, <b>Prepare rollback</b>{' '}
    creates a separate change for review.
   </>
  ]
 },
 {
  name: 'Studio & the PC',
  label: 'Studio',
  more: [reviewAnywhere, pairDevice, compatibility],
  title: 'Work from the owner dashboard',
  picture: (
   <Example label="Studio">
    <Line>
     <Chip tone="active">Nexus</Chip>
     <ArrowRight />
     <b>Studio navigation</b>
    </Line>
    <Line>
     <Settings2 />
     <b>Settings · General</b>
     <small>Approved test suites</small>
    </Line>
    <Line>
     <ShieldCheck />
     <b>On the PC</b>
     <small>Folders &amp; commands</small>
    </Line>
   </Example>
  ),
  caption: 'Studio sends owner actions to Nexus on the PC. The PC runs the work.',
  steps: [
   <>
    Keep Nexus running on the PC. Open <b>Nexus</b> in Studio. Select the Nexus logo at the top left to bring back the Studio navigation.
   </>,
   <>
    Add tasks before setup is finished. When chat or deployment is disabled, open <b>Settings → General</b> and configure verified merges. Use the approved test
    choices there.
   </>,
   <>
    Use the PC for local folders, custom commands, complete logs and project settings. Studio shows a limited activity summary. Once you allow it on the PC, you
    can also read and approve changes in Studio and answer permission requests there. <b>Review anywhere</b> shows how.
   </>
  ]
 },
 {
  name: 'Connections',
  title: 'Ask another chat to use Nexus',
  picture: (
   <Example label="One request, one approval">
    <Line>
     <MessageSquare />
     <b>Claude or ChatGPT</b>
     <Chip>Propose a fix</Chip>
    </Line>
    <Line>
     <ShieldCheck />
     <b>You</b>
     <Chip tone="active">Approve once</Chip>
    </Line>
    <Line>
     <Play />
     <b>Same chat</b>
     <ArrowRight />
     <Chip>Start task</Chip>
    </Line>
   </Example>
  ),
  caption: 'Nexus shows the exact request before a worker can change files. You can reject it or revoke an unused approval.',
  steps: [
   <>
    Choose an existing project. If it is missing, use <b>+ Add project</b> first. In <b>This PC → Settings → Connections</b>, enable a web app or local clients
    for just this project.
   </>,
   <>Follow the setup in Connections. Keep this PC online. Ask your chat “Which projects can you see in Nexus?” Then ask it to propose one task.</>,
   <>
    Review the proposal and publishing rules in the inbox. Click <b>Approve once</b>, then ask the same assistant to start. A Developer works in a separate Git
    worktree. Checks and review run before merge.
   </>,
   <>
    Ask for status anytime. You can send live guidance to the first attempt of an active Codex app-server builder. For other workers, follow the run in Nexus.
   </>
  ]
 },
 {
  name: 'Troubleshooting',
  title: 'Find the next useful action',
  picture: (
   <Example label="Where to look">
    <Line>
     <Bell />
     <b>Blocked task</b>
     <ArrowRight />
     <Chip>Project · Attention</Chip>
    </Line>
    <Line>
     <History />
     <b>Queued task</b>
     <ArrowRight />
     <Chip>Project · Resources</Chip>
    </Line>
    <Line>
     <ShieldCheck />
     <b>Failed check</b>
     <ArrowRight />
     <Chip>Settings · General</Chip>
    </Line>
   </Example>
  ),
  caption: 'Start with the exact project, task and run that reported the problem.',
  steps: [
   <>
    If Studio shows <b>Reconnecting</b>, check the PC and its connection. After a delayed response, check recent imports or the run list before submitting
    again.
   </>,
   <>
    For a waiting task, check <b>Run after</b>, file overlap, a paused queue, slot limits and the token budget. Check <b>Project → Attention</b> for decisions
    waiting on you.
   </>,
   <>
    If tests fail, read the verification message and inspect the detailed output on the PC. Check the installed tools, dependencies and committed test files,
    then use <b>Test now</b>.
   </>,
   <>
    If a run stopped, read its failure kind and recovery options in <b>Agents → Active Runs</b>. If a <b>Version mismatch</b> notice appears, check{' '}
    <b>Settings → General → Version and compatibility</b>.
   </>
  ]
 }
]

type Page = {index: number; section: number}
function Guide({close, start}: {close: () => void; start: Page}) {
 const [{index, section}, setPage] = useState(start)
 const go = (index: number, section = 0) => setPage({index, section})
 function jump(lesson: Lesson) {
  const index = lessons.findIndex(page => page.more?.includes(lesson))
  const more = lessons[index].more
  if (more) go(index, more.indexOf(lesson) + 1)
 }
 const ref = useRef<HTMLDialogElement>(null)
 const body = useRef<HTMLElement>(null)
 const chapter = lessons[index]
 const pages = [chapter, ...(chapter.more || [])]
 const topic = pages[section]
 useEffect(() => {
  const dialog = ref.current!
  dialog.showModal()
  return () => dialog.close()
 }, [])
 // Each new page starts at the top with its chapter visible in the contents. The last page handled is
 // remembered, so the scroll runs once per page change.
 const shown = useRef<string | null>(null)
 useEffect(() => {
  const page = index + ':' + section
  if (shown.current === page) return
  shown.current = page
  body.current!.scrollTop = 0
  ref.current!.querySelector('nav [aria-current]')?.scrollIntoView({block: 'nearest'})
 }, [index, section])
 return (
  <dialog id="orbit-tutorial" aria-labelledby="guide-label" ref={ref} onCancel={close}>
   <header>
    <CircleHelp />
    <h2 id="guide-label">
     Help &amp; Tutorial <span className="guide-version">3.9</span>
    </h2>
    <small>{studio ? 'Studio' : 'Local dashboard'}</small>
    <button id="tutorial-close" aria-label="Close tutorial" onClick={close}>
     <X />
    </button>
   </header>
   <div className="guide-layout">
    <nav aria-label="Tutorial contents">
     {lessons.map(({name}, i) => (
      <button key={name} onClick={() => go(i)} aria-current={index === i ? 'step' : undefined}>
       <span>{String(i + 1).padStart(2, '0')}</span>
       {name}
      </button>
     ))}
    </nav>
    <select id="tutorial-contents" aria-label="Tutorial contents" value={index} onChange={event => go(Number(event.target.value))}>
     {lessons.map(({name}, i) => (
      <option key={name} value={i}>
       {i + 1}. {name}
      </option>
     ))}
    </select>
    <article ref={body} tabIndex={0} aria-labelledby="tutorial-title">
     {chapter.more && (
      <div className="guide-pages" role="group" aria-label={chapter.name + ' topics'}>
       {pages.map((page, i) => (
        <button key={page.name} aria-pressed={i === section} onClick={() => go(index, i)}>
         {i === 0 ? chapter.label : page.name}
        </button>
       ))}
      </div>
     )}
     <h2 id="tutorial-title" aria-live="polite">
      {topic.title}
     </h2>
     <figure>
      <div className="lesson-scene" aria-hidden="true">
       {topic.picture}
      </div>
      <figcaption>{topic.caption}</figcaption>
     </figure>
     <ol>
      {topic.steps.map(step => (
       <li key={lessonText(step)}>{step}</li>
      ))}
     </ol>
     {index === 0 && section === 0 && (
      <div className="guide-jump">
       <h3>Explore Nexus 3.9</h3>
       <p>
        Open stats.liquidbrain.games/nexus each day. This PC gives you full controls. If you see Remote on the paired computer, choose Remote → Connect this PC.
        If the engine is offline, use Start Nexus on this PC or double-click Start Dashboard.cmd in the AgentDashboard folder.
       </p>
       <div className="guide-pages">
        {[
         lazyMode,
         whatsNew39,
         navigation,
         zoomFar,
         chatStyle,
         approvedChecks,
         browserTests,
         pictures,
         scheduledJobs,
         severalModels,
         profilesFolded,
         sameProject,
         activityDrawer,
         allThreads,
         failures,
         modelUsed,
         workerGuidance,
         reviewAnywhere,
         pairDevice,
         compatibility,
         openActivity,
         builtIns,
         exactVersion
        ].map(page => (
         <button key={page.name} onClick={() => jump(page)}>
          {page.name}
          <ChevronRight />
         </button>
        ))}
       </div>
      </div>
     )}
    </article>
   </div>
   <footer>
    <button id="tutorial-previous" disabled={index === 0} onClick={() => go(index - 1)}>
     <ChevronLeft />
     Previous
    </button>
    <small>
     {index + 1} of {lessons.length}
    </small>
    <button id="tutorial-next" className="primary" onClick={index === lessons.length - 1 ? close : () => go(index + 1)}>
     {index === lessons.length - 1 ? 'Done' : 'Next'}
     <ChevronRight />
    </button>
   </footer>
  </dialog>
 )
}

// Build the index from the guide itself. A few lessons are shared between chapters.
function lessonText(node: ReactNode): string {
 if (typeof node === 'string') return node
 if (Array.isArray(node)) return node.map(lessonText).join(' ')
 if (isValidElement<{children?: ReactNode}>(node)) return lessonText(node.props.children)
 return ''
}
const topics = lessons
 .flatMap((chapter, index) =>
  [chapter, ...(chapter.more || [])].map((lesson, section) => ({
   index,
   section,
   lesson,
   text: [lesson.name, lesson.title, lesson.caption, lessonText(lesson.steps)].join(' ').toLowerCase()
  }))
 )
 .filter((entry, i, all) => all.findIndex(other => other.lesson === entry.lesson) === i)

export default function Tutorial() {
 const [start, open] = useState<Page | null>(null)
 const [query, searchTopics] = useState('')
 const trigger = useRef<HTMLButtonElement>(null)
 const words = query.trim().toLowerCase().split(/\s+/)
 const results = topics.filter(topic => words.every(word => topic.text.includes(word)))
 function show(button: HTMLButtonElement, index = 0, section = 0) {
  trigger.current = button
  open({index, section})
 }
 function close() {
  open(null)
  requestAnimationFrame(() => trigger.current?.focus({preventScroll: true}))
 }
 return (
  <section className="help-hub">
   <Heading caption="Follow the illustrated walkthrough or look up a specific step.">Help &amp; Tutorial</Heading>
   <div className="panel help-intro">
    <div>
     <h2>Plan your first change</h2>
     <p>Turn a request into tasks, connect the steps and review the result.</p>
     <button id="tutorial-open" className="primary" aria-haspopup="dialog" onClick={e => show(e.currentTarget)}>
      <Play />
      Start tutorial
     </button>
    </div>
    <div className="help-preview" aria-hidden="true">
     <TaskGraph />
    </div>
   </div>
   <div className="help-search">
    <h2>Browse topics</h2>
    <label className="row">
     <Search />
     <input type="search" aria-label="Search help topics" placeholder="Search help topics" value={query} onChange={e => searchTopics(e.target.value)} />
    </label>
   </div>
   <div role="status">
    {query.trim() && (
     <small>
      {results.length === 0 ? 'No matching topics. Try “tests”, “agent” or “roadmap”.' : results.length + (results.length === 1 ? ' topic' : ' topics')}
     </small>
    )}
   </div>
   <div className="help-list">
    {results.map(({index, section, lesson}) => (
     <button key={lesson.name} aria-haspopup="dialog" onClick={e => show(e.currentTarget, index, section)}>
      <span>
       <b>{lesson.name}</b>
       <small>{lesson.title}</small>
      </span>
      <ChevronRight />
     </button>
    ))}
   </div>
   {start && createPortal(<Guide start={start} close={close} />, document.body)}
  </section>
 )
}
