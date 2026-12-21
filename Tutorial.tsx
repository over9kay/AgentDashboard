import {isValidElement,useEffect,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {
  Archive,Flag,Focus,HardDrive,Layers,MessageSquare,Pin,Search,
  Activity,ArrowRight,Bell,Bot,Check,ChevronDown,ChevronLeft,ChevronRight,
  CircleHelp,FileCode2,FolderGit2,GitBranch,GitMerge,History,Import,
  ListChecks,Network,Pause,Play,Settings2,ShieldCheck,Square,Terminal,Users,X,
  Copy,Download,Eye,Lock,RotateCcw,Sparkles,Upload,
} from 'lucide-react'
import {studio} from './studio'
import {Heading} from './client'
import './tutorial.css'

function Chip({children,tone=''}:{children:ReactNode,tone?:string}){
  return <span className={'lesson-chip '+tone}>{children}</span>
}
function Line({children}:{children:ReactNode}){
  return <div className="lesson-line">{children}</div>
}
function Example({label,children}:{label:string,children:ReactNode}){
  return <div className="lesson-example">
    <Line><strong>{label}</strong><small>EXAMPLE</small></Line>
    {children}
  </div>
}
function TaskGraph(){
  return <div className="lesson-graph">
    <svg viewBox="0 0 400 124" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M118 62 C160 62 148 28 181 28 H232"/>
        <path d="M118 62 C160 62 148 96 181 96 H232"/>
      </g>
      <path d="M224 23l8 5-8 5M224 91l8 5-8 5" fill="currentColor"/>
      <circle cx="128" cy="62" r="4" fill="currentColor"/>
    </svg>
    <div><small>01 · Done</small>Define filter</div>
    <div><small>02 · Ready</small>Add control</div>
    <div><small>03 · Ready</small>Test filter</div>
  </div>
}
function BudgetChart(){
  return <div className="lesson-budget">
    <Line><strong>Tokens used</strong><small>18,000 / 30,000</small></Line>
    <div><span/></div>
    <svg viewBox="0 0 390 62" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 12H390 M0 32H390 M0 52H390" stroke="#293944"/>
      <path d="M1 56H48V53H86V45H166V29H228V26H274V19H344V8H388" stroke="currentColor" strokeWidth="2" fill="none"/>
      <circle cx="386" cy="8" r="3" fill="currentColor"/>
    </svg>
    <Line><small>First run</small><small>Now · 60% used</small></Line>
  </div>
}

type Lesson={name:string,title:string,picture:ReactNode,caption:string,steps:ReactNode[]}

type Chapter=Lesson&{label?:string,more?:Lesson[]}

const navigation:Lesson={
  name:'Navigation',title:'Find your way around ORBIT',
  picture:<Example label="Workspace">
    <Line><Network/><b>Mission Control</b><Chip tone="active">Map</Chip><Chip>Task Board</Chip></Line>
    <Line><Users/><b>Agents</b><small>Profiles · Active Runs</small></Line>
    <Line><GitMerge/><b>Review</b><small>Attention · Changes · Merged</small></Line>
    <Line><History/><b>Timeline</b><small>Roadmap · Execution · History</small></Line>
    <Line><FolderGit2/><b>Project</b><small>Files · Resources · Memory</small></Line>
  </Example>,
  caption:'Select a section, then choose a tab. With a tab focused, use the left and right arrow keys to switch.',
  steps:[
    <>On desktop, hover over the sidebar to read labels. Choose <b>Pin sidebar</b> to keep them visible. On a phone, tap a section in the navigation bar.</>,
    <>Use <b>Mission Control</b> to switch between <b>Map</b> and <b>Task Board</b>. ORBIT remembers the last tab for each section of a project. When a decision is pending, <b>Review</b> opens <b>Attention</b>.</>,
    <>Open <b>Agents</b> to manage profiles or check active runs. Use <b>Timeline</b> for the roadmap, execution log and history. Find files, resources and memory under <b>Project</b>.</>,
    <>Use <b>Search and bookmarks</b> to jump straight to an item. Open <b>Settings</b> for <b>General</b>, <b>Deployments</b>, <b>Appearance</b> or <b>Help &amp; Tutorial</b>.</>,
  ]
}

const appearance:Lesson={
  name:'Appearance',title:'Adjust colors, size and motion',
  picture:<Example label="Settings · Appearance">
    <Line><Settings2/><b>Interface scale</b><Chip>Roomy</Chip></Line>
    <Line><Network/><b>Graph density</b><Chip>Sparse</Chip></Line>
    <Line><Activity/><b>Animation intensity</b><Chip tone="active">Reduced</Chip></Line>
  </Example>,
  caption:'Appearance settings stay in this browser and apply across projects.',
  steps:[
    <>Choose <b>Settings → Appearance</b>. Select a theme and accent color. Use <b>Interface scale</b> to adjust spacing and controls or <b>Font size</b> to change text size.</>,
    <>Select <b>Sparse</b> for fewer background dots on the map and roadmap. <b>Reduced</b> pauses globe rotation and moving connectors. <b>System</b> follows your device’s reduced motion setting.</>,
    <>Choose <b>Reset appearance</b> to restore the original display settings. Your tasks, project configuration and map layout stay in place.</>,
  ]
}

const search:Lesson={
  name:'Search & bookmarks',title:'Find a task, file or command',
  picture:<Example label="Search and bookmarks">
    <Line><Search/><b>filter</b><Chip>Ctrl K</Chip></Line>
    <Line><Pin/><b>Test vegetarian filter</b><small>Pinned task</small></Line>
    <Line><History/><b>Plan a recipe filter</b><small>Chat</small></Line>
    <Line><FileCode2/><b>src/filter.ts</b><small>File</small></Line>
  </Example>,
  caption:'Pinned items appear first. Search works within the selected project.',
  steps:[
    <>Close the tutorial. Choose <b>Search and bookmarks</b> in the navigation bar or press <b>Ctrl K</b> (<b>Command K</b> on Mac).</>,
    <>Type a task title, part of a prompt or a filename. You can also type a command like <b>Manage nodes</b>. Select a result, or use the arrow keys and press <b>Enter</b>.</>,
    <>To save a shortcut, open a node’s menu and choose <b>Pin node</b>, or open a file and choose <b>Bookmark file</b>. Open search with an empty box to see bookmarks or remove one.</>,
  ]
}

const conversations:Lesson={
  name:'Conversations',title:'Pick up an earlier conversation',
  picture:<Example label="History · Conversations">
    <Line><MessageSquare/><b>Plan the recipe filter</b><small>Saved</small></Line>
    <div className="lesson-input">Which recipes should we show by default?</div>
    <Line><Chip tone="active"><History/>Continue conversation</Chip></Line>
  </Example>,
  caption:'Starting or continuing a conversation saves the current chat first. Tasks stay on the board.',
  steps:[
    <>In <b>Coordinator</b>, choose <b>New conversation</b>. You can also choose <b>Start fresh</b> in the coordinator’s map menu. Let the coordinator finish its reply before switching.</>,
    <>Choose <b>Timeline → History → Conversations</b>. Search for a phrase from a prompt or reply. Open a match to read the exchange. Use <b>Agent run</b> to see linked work when available.</>,
    <>Choose <b>Continue conversation</b> to return to the saved chat. Review the latest reply before sending a follow-up.</>,
  ]
}

const files:Lesson={
  name:'Files',title:'See what takes up space',
  picture:<Example label="Project · Files">
    <div className="lesson-tiles">
      <div>Photos<small>24 MiB</small></div>
      <div>Code<small>10 MiB</small></div>
      <div>Data<small>6 MiB</small></div>
    </div>
    <Line><Chip tone="active">Largest</Chip><Chip>Recent</Chip><Chip>Folder</Chip></Line>
  </Example>,
  caption:'Larger rectangles mean more bytes. The photos here account for 60% of the visible files.',
  steps:[
    <>Open <b>Project → Files</b>. Choose a folder to zoom in or use the path above the rectangles to go back. Search by name or select a file type below the map.</>,
    <>Choose <b>Largest</b> to find large files, <b>Recent</b> for recent edits or <b>Folder</b> for the current directory. Toggle <b>Dependencies</b>, <b>Build output</b> and <b>Git storage</b> to include them.</>,
    <>Select a file for its size and modification time. Choose <b>Show in folder</b> to find its neighbors, <b>Bookmark file</b> to return later or <b>Create optimization task</b> to add work for a developer. Review it before starting.</>,
  ]
}

const storage:Lesson={
  name:'Storage change',title:'Compare two scans',
  picture:<Example label="Storage change">
    <Line><Chip>Before · 40 MiB</Chip><ArrowRight/><Chip tone="active">Now · 32 MiB</Chip></Line>
    <Line><HardDrive/><b>Project size</b><small>−8 MiB</small></Line>
    <Line><GitBranch/><b>Agent worktrees</b><small>12 MiB</small></Line>
  </Example>,
  caption:'The project is 8 MiB smaller. Separate worktrees still use 12 MiB.',
  steps:[
    <>Open <b>Project → Files</b> before a change. After it lands, choose <b>Rescan</b>. Under <b>Storage change</b>, choose the earlier scan to compare totals.</>,
    <>Check <b>Agent worktrees</b> for storage used by separate working copies. Expand the list to see their sizes and open a linked run when available.</>,
    <>The project total includes groups hidden from the map. Git storage appears as one total. Scans skip links, private filenames and most hidden files. Check for a partial scan warning before comparing.</>,
  ]
}

const nodes:Lesson={
  name:'Node types',title:'Decide what each step should do',
  picture:<Example label="Map menu">
    <Line><FileCode2/><b>Task</b><small>Build the filter</small></Line>
    <Line><ShieldCheck/><b>Verification</b><small>Run saved tests</small></Line>
    <Line><GitBranch/><b>Decision</b><small>Approve release</small></Line>
    <Line><Flag/><b>Milestone</b><small>Filter ready</small></Line>
  </Example>,
  caption:'Only tasks need an agent. The other node types organize, check or mark the work.',
  steps:[
    <>Open <b>Node</b>, right-click empty space or press and hold on the map. Pick a type. Use <b>Task</b> for an agent assignment, <b>Note</b> for context or <b>Group</b> to fold related nodes together.</>,
    <>Use <b>Verification</b> to run the project’s saved tests. Add a <b>Decision</b> when later work should wait for you. Make it a prerequisite, then choose <b>Approve decision</b> only when ready.</>,
    <>Use a <b>Milestone</b> to mark a goal. Add a target date to place it on the roadmap. Once its prerequisites succeed, choose <b>Complete milestone</b>.</>,
    <>Drag the globe or a card to move it, even on an empty map. With motion enabled, the globe speeds up as agents work. Use <b>Manage nodes</b> in its menu to add or archive nodes.</>,
  ]
}

const layout:Lesson={
  name:'Layout',title:'Organize a busy mission map',
  picture:<Example label="Map controls">
    <Line><Chip><Network/>Auto-arrange</Chip><Chip><Focus/>Fit map</Chip></Line>
    <Line><Pin/><b>Filter controls</b><small>2 subtasks</small></Line>
    <Line><Chip tone="active">Focus on node</Chip><ArrowRight/><Chip>Exit focus</Chip></Line>
  </Example>,
  caption:'Moving a card changes its position. The connectors still determine what must run first.',
  steps:[
    <>Drag cards to move them. Choose <b>Auto-arrange</b> to tidy the layout and <b>Fit map</b> to see it all. On the map, use <b>Ctrl Z</b> to undo a layout change or <b>Ctrl Shift Z</b> to redo it.</>,
    <>Filter by status, agent, step or path. Open a node menu with the three dots, right-click, a long press or <b>Shift F10</b> on a focused card. Try <b>Focus on node</b> or <b>Collapse subtasks</b>.</>,
    <>Shift-click several cards or choose <b>Add to selection</b> on each. Open the selection menu to group, copy or duplicate them. <b>Ctrl G</b> groups the selection. <b>Ctrl C</b> and <b>Ctrl V</b> copy and paste on the map.</>,
    <>To find a hidden card, exit focus, clear the filters and choose <b>Expand all</b>.</>,
  ]
}

const templates:Lesson={
  name:'Templates',title:'Reuse a workflow',
  picture:<Example label="Workflow templates">
    <Line><Layers/><b>Bug fix</b><Chip tone="active">Use template</Chip></Line>
    <Line><Chip>Reproduce</Chip><ArrowRight/><Chip>Fix</Chip><ArrowRight/><Chip>Verify</Chip></Line>
    <Line><Check/><b>3 planned steps</b><small>Waiting for you</small></Line>
  </Example>,
  caption:'The template adds a plan to the current project. Workers wait for you to start them.',
  steps:[
    <>Open the map’s <b>Node</b> menu or the coordinator’s menu and choose <b>Use template</b>. Preview a workflow such as <b>Bug fix</b>, then select <b>Use template</b> beside its name.</>,
    <>Review the new nodes. Add project-specific instructions, file scopes, acceptance criteria and dates before running them.</>,
    <>To save a workflow, Shift-click the nodes you want or use <b>Add to selection</b>. Right-click a selected node or open the selection menu. Choose <b>Save as template</b>, name it and choose <b>Save template</b>.</>,
    <>Your template keeps instructions, worker profiles and links between selected nodes. Prior runs and target dates stay with the originals.</>,
  ]
}

const roadmap:Lesson={
  name:'Roadmap',title:'Trace a change through Git',
  picture:<div className="lesson-road">
    <Line><GitBranch/><strong>Project roadmap</strong><small>Week</small></Line>
    <svg viewBox="0 0 400 112" aria-hidden="true">
      <path d="M15 42H214" stroke="#6ae9c8" strokeWidth="2"/>
      <path d="M42 42C78 42 65 85 104 85H143C181 85 174 42 207 42" stroke="#9dbbff" strokeWidth="2" fill="none"/>
      <path d="M245 24V104" stroke="#6ae9c8" strokeDasharray="4 4"/>
      <path d="M209 42C270 42 268 85 330 85" fill="none" stroke="#ffcb83" strokeDasharray="4 4"/>
      <circle cx="42" cy="42" r="6" fill="#6ae9c8"/>
      <circle cx="125" cy="85" r="6" fill="#9dbbff"/>
      <circle cx="207" cy="42" r="6" fill="#6ae9c8"/>
      <path d="M330 76l9 9-9 9-9-9z" fill="#111b24" stroke="#ffcb83" strokeWidth="2"/>
      <text x="15" y="24">main</text><text x="106" y="68">Filter</text>
      <text x="162" y="24">Merge</text><text x="225" y="15" fill="#6ae9c8">Today</text>
      <text x="298" y="68" fill="#ffcb83">Release</text>
    </svg>
  </div>,
  caption:'Follow a branch into a merge on the left. A dated release milestone sits to the right of Today.',
  steps:[
    <>Open <b>Timeline → Roadmap</b>. Choose <b>Day</b>, <b>Week</b>, <b>Month</b> or <b>All</b>. Drag the graph to pan. Scroll or pinch to zoom. Use <b>Fit roadmap</b> for the overview or click the percentage to reset. Long gaps are compressed.</>,
    <>Search for a feature, task or commit. Filter by activity, agent, branch or tag. Choose <b>Older commits</b> to extend the history when available.</>,
    <>Select a commit to inspect changed files and line counts. Follow <b>Task history</b> or an agent’s result to see linked work. In <b>Timeline → Execution</b>, replay saved events on the PC without changing files.</>,
  ]
}

const milestones:Lesson={
  name:'Milestones',title:'Plan the next release',
  picture:<Example label="Project roadmap">
    <Line><Chip><Bot/>Suggest milestones</Chip><Chip tone="active"><Flag/>Milestone</Chip></Line>
    <Line><b>Filter ready</b><small>Target · 14 May</small></Line>
    <Line><b>Publish recipe book</b><small>Upcoming · No date</small></Line>
  </Example>,
  caption:'A target date places a goal on the roadmap. It does not schedule an automatic start.',
  steps:[
    <>Choose <b>Timeline → Roadmap → Milestone</b> to add a goal. Set a <b>Target date</b> and select prerequisites under <b>Run after</b>. Undated plans appear under <b>Upcoming · No date</b>.</>,
    <>For help planning, choose <b>Suggest milestones</b> or open the coordinator’s map menu and choose <b>Create roadmap</b>. Review the draft, add dates and send it to the coordinator.</>,
    <>Filter the roadmap to <b>Upcoming</b>. Open a task to adjust its date or complete a milestone once the work is ready.</>,
  ]
}

const archive:Lesson={
  name:'Archive tasks',title:'Clear completed work from the map',
  picture:<Example label="History · Tasks">
    <Line><Archive/><b>Recipe filter</b><small>Archived</small></Line>
    <Line><Chip tone="active">Restore task</Chip><Chip>Duplicate as new task</Chip></Line>
    <Line><b>Auto-archive</b><Chip>After 7 days<ChevronDown/></Chip></Line>
  </Example>,
  caption:'Archiving keeps the original task and its evidence. Duplicating creates a new planned assignment.',
  steps:[
    <>Choose <b>Archive</b> in task details or <b>Archive completed</b> in <b>Mission Control → Task Board</b>. Finish active work, resolve approvals and clear any unmet prerequisites first.</>,
    <>Open <b>Timeline → History → Tasks</b>. Leave <b>Auto-archive</b> off or set it to 1, 7 or 30 days after completion. Bulk and automatic archiving skip pinned tasks.</>,
    <>Search for the original task. Choose <b>Restore task</b> to return it and any archived parents to the board. Choose <b>Duplicate as new task</b> for a fresh assignment and set its prerequisites.</>,
    <>On the PC, <b>Delete permanently</b> asks you to type DELETE for an eligible archived task or saved chat. This cannot be undone. Run evidence and timeline entries stay in the project.</>,
  ]
}

const evidence:Lesson={
  name:'Run history',title:'Find the evidence behind a change',
  picture:<Example label="History · Changes">
    <Line><GitMerge/><b>Recipe filter</b><small>Merged</small></Line>
    <Line><Chip tone="active"><Check/>Checks</Chip><Chip tone="active"><Check/>Review</Chip></Line>
    <Line><FileCode2/><b>src/filter.ts</b><small>Developer</small></Line>
  </Example>,
  caption:'History connects a task to its agent runs, reported results and changes.',
  steps:[
    <>Open <b>Timeline → History → Agent runs</b> to search by task, worker or model. Open a run and follow <b>View task</b> or <b>View conversation</b> when linked.</>,
    <>Choose <b>Changes</b> in History to look up a commit. On the PC, search for a filename or report text. Check the merge ID, tests and review status.</>,
    <>Choose <b>Inspect run evidence</b> on the PC to examine logs and diffs. From a map card, <b>View history</b> and <b>View changes</b> take you straight to the relevant records.</>,
  ]
}

const builtIns:Lesson={
  name:'Built-in teams',title:'Pick a team for the job',
  picture:<Example label="Team presets · Built-in">
    <Line><Chip tone="active"><Lock/>Default</Chip><Chip>Quick fixes</Chip><Chip>Feature development</Chip></Line>
    <Line><Chip>Complex engineering</Chip><Chip>UI &amp; design</Chip><Chip>Game development</Chip></Line>
    <Line><Chip>Debugging</Chip><Chip>Research &amp; planning</Chip></Line>
    <Line><Chip>Maximum quality</Chip><Chip>Economy</Chip><small>10 built-in</small></Line>
  </Example>,
  caption:'The ten built-in teams appear in this order. Preview any of them before applying it to a project.',
  steps:[
    <><b>Default</b> is your original setup, captured once and kept permanently. Apply it to return a project to the settings you started with.</>,
    <><b>Quick fixes</b> suits small, focused corrections. <b>Feature development</b> balances building and review for new functionality. <b>Complex engineering</b> spends more effort on changes that cross several parts of a project.</>,
    <><b>UI &amp; design</b> focuses on layout, styling and accessibility. <b>Game development</b> targets gameplay and engine code. Checks still must not launch games or interact with your desktop.</>,
    <><b>Debugging</b> reproduces a problem, finds the cause and confirms the fix. <b>Research &amp; planning</b> investigates and plans before anyone builds.</>,
    <><b>Maximum quality</b> uses the highest effort and strictest review and consumes the most quota. <b>Economy</b> keeps usage low for routine work.</>,
  ]
}

const manageTeams:Lesson={
  name:'Manage teams',title:'Save, share and reset a team',
  picture:<Example label="Team presets · This PC">
    <Line><Users/><b>Recipe book team</b><small>Custom</small></Line>
    <Line><Chip><RotateCcw/>Reset</Chip><Chip tone="active"><Check/>Save as team</Chip><Chip><Copy/>Duplicate</Chip></Line>
    <Line><Chip><Download/>Export</Chip><Chip><Upload/>Import</Chip><small>Library on This PC</small></Line>
  </Example>,
  caption:'Customizing a project changes only its working copy. Library teams change only when you save.',
  steps:[
    <>Choose <b>Reset</b> to discard the project’s customizations and restore the team it was based on. Other projects and the library are unaffected.</>,
    <>To keep a customized setup, choose <b>Save as team</b> and give it a name. <b>Duplicate</b> copies any team, including a built-in one, as a starting point for your own.</>,
    <>Use <b>Export</b> to save a team as a file and <b>Import</b> to add one from a file. Review imported instructions and restrictions before applying them.</>,
    <>Rename, update or delete custom teams on <b>This PC</b>. Built-in teams and the captured <b>Default</b> cannot be changed or deleted.</>,
  ]
}

const routing:Lesson={
  name:'Mixed & Reviewer',title:'Route builders and configure review',
  picture:<Example label="Team · Recipe book">
    <Line><Network/><b>Builders</b><Chip tone="active">Mixed</Chip></Line>
    <Line><ShieldCheck/><b>Reviewer</b><Chip>Configured separately</Chip></Line>
    <Line><Play/><b>2 running jobs</b><small>Keep their setup</small></Line>
  </Example>,
  caption:'A team sets builder routing and the Reviewer independently. Switching teams affects only new work.',
  steps:[
    <>With <b>Mixed</b> builder routing, the coordinator chooses a model and effort for each new builder step. A profile pin still takes priority. Open a task to check its choice before starting.</>,
    <>The <b>Reviewer</b> has its own model, effort and instructions. Changing builder routing never changes the Reviewer, so independent review stays consistent.</>,
    <>Switching teams leaves running jobs untouched. They finish with the model, effort and restrictions they started with. Work that starts after the switch uses the new team.</>,
  ]
}

const fable:Lesson={
  name:'Claude Fable',title:'Use Claude Fable through Claude Code',
  picture:<Example label="Model · Claude Fable">
    <Line><Sparkles/><b>Claude Fable</b><small>via Claude Code</small></Line>
    <Line><Chip>low</Chip><Chip>medium</Chip><Chip tone="active">high</Chip><Chip>xhigh</Chip><Chip>max</Chip></Line>
    <Line><Chip tone="warning">No model access</Chip><ArrowRight/><b>Run fails</b><small>No fallback</small></Line>
  </Example>,
  caption:'Claude Fable runs through the signed-in Claude Code installation on the PC and uses that account’s access and limits.',
  steps:[
    <>Your Claude Code account must have access to Claude Fable. Check the sign-in on the PC before choosing it for a profile, task or team.</>,
    <>Choose an effort of <b>low</b>, <b>medium</b>, <b>high</b>, <b>xhigh</b> or <b>max</b>. Higher effort can improve difficult work but takes longer and uses more quota.</>,
    <>Selecting Claude Fable asks for your consent to send instructions, conversations and project files to Anthropic. Keep secrets out of the project and prompts.</>,
    <>If access is missing or a request fails, the run stops with an explicit error. ORBIT never switches to another model on its own. Fix access or choose a different model, then retry.</>,
  ]
}

const lessons:Chapter[]=[
  {
    name:'Start here',label:'First plan',more:[navigation,search,appearance,conversations],title:'Plan your first change',
    picture:<Example label="Mission map">
      <Line><Chip><FolderGit2/>Recipe book<ChevronDown/></Chip><Chip tone="active">New task</Chip></Line>
      <Line><Bot/><b>Coordinator</b><small>Review before running</small></Line>
      <div className="lesson-input">Plan a filter for vegetarian recipes. Include tests.</div>
    </Example>,
    caption:'The coordinator plans the work. Workers carry out individual tasks.',
    steps:[
      <>Choose a project at the top, or select <b>+ Add project</b> in the same list.</>,
      <>Open <b>Mission Control → Map</b> and select <b>Coordinator</b>. Describe one outcome and how to check it. If chat is disabled, open <b>Settings → General</b> and check project verification.</>,
      <>Leave <b>Start proposed tasks automatically</b> off for your first plan. Send the message, then inspect each proposed task before running it. Agent requests use account quota.</>,
    ],
  },
  {
    name:'Add a project',label:'Projects',more:[files,storage],title:'Where is your project?',
    picture:<Example label="+ Add project">
      <Line><Chip tone="active"><FolderGit2/>Open local folder</Chip></Line>
      <Line><Chip><Import/>Import from GitHub</Chip></Line>
      <Line><Chip><GitBranch/>Create new project</Chip></Line>
    </Example>,
    caption:'Choose + Add project in the project list or Settings → General. Local folders require This PC mode.',
    steps:[
      <>Already have the code? <b>Open local folder</b> uses the folder you paste and detects its GitHub origin. Initialize Git only if needed. Commit the files agents should see.</>,
      <>Only on GitHub? <b>Import from GitHub</b> clones the HTTPS repository URL. Private repositories use the PC’s Git Credential Manager. Keep tokens out of URLs.</>,
      <>Starting from scratch? <b>Create new project</b> creates an empty Git repository at a new path. Both folder options can connect a GitHub URL or create a private repository. Make the first push before turning on automatic publishing.</>,
    ],
  },
  {
    name:'Deployments',title:'Publish a project on Cloudflare',
    picture:<Example label="Settings · Deployments">
      <Line><Chip><FolderGit2/>GitHub</Chip><ArrowRight/><Chip>orbit-deploy</Chip></Line>
      <Line><Chip tone="active"><Check/>Build passed</Chip><ArrowRight/><Chip>Worker</Chip></Line>
    </Example>,
    caption:'The production branch is orbit-deploy. A push to that branch can change the live site.',
    steps:[
      <>Open <b>Settings → Deployments</b> or select the setup option during GitHub import. Check the detected repository, template and commands. Only connect code you trust.</>,
      <>Choose a new or existing Worker. Review its domain, access and preview settings before connecting. A private GitHub repository can still publish a public site.</>,
      <>For ongoing updates, enable verified merging, then turn on both switches under <b>Automatic publishing</b>. Check deployment history and logs after a release.</>,
      <>In the owner’s Studio, open <b>Settings → Deployments</b> to see uptime and incidents. Choose a safe read-only path such as <b>/health</b> and a short piece of text a healthy response always contains. Check it before enabling automatic rollback.</>,
      <>If your PC is offline, open ORBIT in Studio to see cloud checks for all monitored projects. Rollback restores a previous Worker version. Database changes stay in place.</>,
    ],
  },
  {
    name:'Map & dependencies',label:'Links',more:[nodes,layout,templates],title:'Show what has to happen first',
    picture:<TaskGraph/>,
    caption:'Both tasks on the right depend on the filter definition. They can start together once it succeeds.',
    steps:[
      <>Choose <b>New task</b>. Give it a title, instructions and acceptance criteria. Use <b>Parent task</b> to group work. Under <b>Run after</b>, select every prerequisite that must succeed first.</>,
      <>Drag the middle connector on a task’s right edge to another card’s left edge to add a dependency. The lower connector makes a child instead. To create a follow-up, drop the middle connector on empty space.</>,
      <>For a menu instead of dragging, open the three dots on a card and choose <b>Link existing node</b>, <b>Add prerequisite</b> or <b>Add follow-up</b>.</>,
      <>Select a dependency line to insert a task, verification or decision between two steps. Choose <b>Disconnect</b> to remove the link while keeping both cards.</>,
    ],
  },
  {
    name:'Roles & assignment',title:'Choose who does the work',
    picture:<Example label="Task details">
      <Line><FileCode2/><b>Add filter control</b><small>Planned</small></Line>
      <Line><Chip><Users/>Developer</Chip><ArrowRight/><Chip tone="active">Deploy now</Chip></Line>
      <Line><ShieldCheck/><b>Reviewer</b><small>Read only</small></Line>
    </Example>,
    caption:'A builder edits a separate working copy. A reviewer can inspect those changes.',
    steps:[
      <>Use a researcher to investigate, a builder to edit files and a reviewer to check the result. Add conventions in <b>Project → Memory</b> on the PC so agents share context.</>,
      <>Drag an agent onto a task, or select a task and choose <b>Assign or deploy agent</b>. Check the profile and model. <b>Deploy now</b> starts work immediately. On the PC, <b>Assign only</b> saves a choice for later.</>,
      <>Give simultaneous builders separate tasks and file scopes. One builder works on a task at a time. Review scope and acceptance criteria before starting.</>,
    ],
  },
  {
    name:'Models & effort',title:'Separate planning from execution',
    picture:<Example label="Model choices">
      <Line><Bot/><b>Coordinator</b><Chip>Astra · Lite</Chip></Line>
      <Line><Network/><b>Mixed</b><Chip tone="active"><Check/>Enabled</Chip></Line>
      <Line><Users/><b>Reviewer</b><Chip>Claude Sonnet · Low</Chip></Line>
    </Example>,
    caption:'A pinned profile wins over the task’s model. Otherwise the worker uses the task choice or the header default.',
    steps:[
      <>Set worker defaults in the header. Open the globe’s three-dot menu and choose <b>Coordinator model and effort</b>. Changes save automatically across projects.</>,
      <>Turn on <b>Mixed</b> for per-task choices on new plans. The coordinator can choose the default, Astra, Claude Sonnet or Claude Opus. Pin a worker in <b>Agents → Profiles</b> to keep its choice fixed.</>,
      <>Claude or Mixed can send project files, instructions and conversation context to Anthropic. Keep secrets out of the project and prompts. Use Codex for command-line work or live guidance.</>,
    ],
  },
  {
    name:'Team presets',label:'Presets',more:[builtIns,manageTeams,routing,fable],title:'Apply a team to one project',
    picture:<Example label="Team presets · Preview">
      <Line><Users/><b>Debugging</b><Chip tone="active"><Eye/>Preview</Chip></Line>
      <Line><Settings2/><b>Builder effort</b><Chip>medium</Chip><ArrowRight/><Chip tone="active">high</Chip></Line>
      <Line><Lock/><b>Restrictions</b><small>+1 file scope</small></Line>
      <Line><FolderGit2/><b>Recipe book</b><small>Working copy</small></Line>
    </Example>,
    caption:'Preview lists every setting and restriction that will change. Applying a team affects only the selected project.',
    steps:[
      <>ORBIT captures your original setup once as <b>Default</b> and keeps it permanently. You can always return to it, whichever teams you try.</>,
      <>Open <b>Team presets</b> and choose a team. <b>Preview</b> shows each setting and restriction that would change before you apply it.</>,
      <>Applying a team creates a working copy for the current project. Other projects keep their own teams.</>,
      <>Customize the working copy as needed. Your edits stay with the project and never alter the library automatically. Save them as a team when you want to reuse them.</>,
    ],
  },
  {
    name:'Tests & setup',title:'Check a project before running it',
    picture:<Example label="Project verification">
      <Line><Chip>Detect tests</Chip><ArrowRight/><Chip tone="active">Configured</Chip></Line>
      <Line><b>Node built-in tests</b><ChevronDown/><Chip>Apply</Chip></Line>
      <Line><Chip><Play/>Test now</Chip><ArrowRight/><Chip tone="active"><Check/>Passed</Chip></Line>
    </Example>,
    caption:'Detection reads tracked files. Test now executes the configured checks in a sandbox.',
    steps:[
      <>Open <b>Settings → General → Project verification</b>. New projects use a recommended test suite when detected. Use <b>Detect tests</b> after changing the project. Read the reason for a recommendation before using <b>Apply</b> to replace a configuration.</>,
      <>Choose <b>Test now</b> on a clean, committed revision. In an isolated worktree, ORBIT tries offline setup first, then public npm or Python package sources for supported projects. Private registries, native builds and missing runtimes may need manual setup on the PC.</>,
      <>Read the result. A passing test run checks the current revision. Verified merges still test the combined changes and require independent review.</>,
    ],
  },
  {
    name:'First tests',title:'When no supported suite is found',
    picture:<Example label="First test plan">
      <Line><Chip tone="warning">No suite detected</Chip><ArrowRight/><Chip><Bot/>Ask coordinator</Chip></Line>
      <div className="lesson-input">Add a test for an empty recipe list and one for the vegetarian filter.</div>
      <Line><FileCode2/><b>orbit.verify.test.cjs</b><small>2 tests</small></Line>
    </Example>,
    caption:'A starter suite defines how to run tests. It cannot pass until there are real tests to run.',
    steps:[
      <>When an imported code project has no recognized suite, ORBIT asks the coordinator whether Node built-in tests or Python unittest fit. For an existing project, open <b>Settings → General → Project verification</b> and choose <b>Ask coordinator</b> when offered.</>,
      <>If a runner fits, review the proposed <b>Developer</b> task on the mission map. Choose <b>Create &amp; verify tests</b> in <b>Settings → General</b> to run it. The change must pass tests and independent review before merging.</>,
      <>If neither runner fits, inspect the project on the PC. Configure a trusted, noninteractive check there or add a supported suite, commit it and detect again. Studio only offers approved choices.</>,
    ],
  },
  {
    name:'Run the plan',title:'Schedule one task or several',
    picture:<Example label="Mission map">
      <Line><Chip><ListChecks/>Run in order</Chip><small>01 → 02 → 03</small></Line>
      <Line><Chip tone="active"><Play/>Run parallel</Chip><small>01 → 02 + 03</small></Line>
      <Line><Pause/><b>Pause queue</b><small>2 running</small></Line>
    </Example>,
    caption:'Workers can run together. On Windows, npm installs take turns and temporary file locks retry automatically.',
    steps:[
      <>Check the active project, planned tasks and merge mode. Choose <b>Run in order</b> for one worker at a time or <b>Run parallel</b> for independent work.</>,
      <>Higher priority numbers go first among ready tasks. On the PC, drag cards in <b>Mission Control → Task Board</b> to order equal priorities. If a decision blocks work, inspect it before choosing <b>Approve decision</b>.</>,
      <>Use <b>Pause queue</b> to prevent new starts while current workers finish. Resume when ready. To interrupt an active worker, open its run and choose Stop.</>,
    ],
  },
  {
    name:'Review & merge',title:'Decide what reaches the branch',
    picture:<Example label="Verified automatic">
      <Line><GitBranch/><b>Combined changes</b><small>Candidate</small></Line>
      <Line><Chip tone="active"><Check/>Tests</Chip><span>+</span><Chip tone="active"><Check/>Review</Chip><ArrowRight/><GitMerge/></Line>
      <Line><Chip tone="warning">Failed check</Chip><ArrowRight/><b>Merge blocked</b></Line>
    </Example>,
    caption:'A verified merge needs both checks. A request to allow a command is a separate decision.',
    steps:[
      <>On the PC, choose a merge mode in <b>Settings → General</b>. <b>Verified automatic</b> tests the combined revision and requires an independent reviewer. <b>Direct automatic</b> skips those safeguards.</>,
      <>For <b>Manual approval</b>, open <b>Review → Changes</b> on the PC and inspect the diff. Choose <b>Approve and merge</b> or <b>Decline</b>. Review again if the candidate changes.</>,
      <>Open <b>Review → Attention</b> for blocked work and permission requests. Read the command and its scope before allowing any one-time exception.</>,
    ],
  },
  {
    name:'Trace & recovery',label:'Live runs',more:[evidence],title:'Follow a run and recover safely',
    picture:<Example label="Execution trace">
      <Line><Terminal/><small>09:42</small><b>Developer</b><span>Implementing</span></Line>
      <Line><Activity/><small>09:45</small><b>Check</b><span className="gold">Failed</span></Line>
      <Line><Chip><Square/>Stop run</Chip><ArrowRight/><Chip>Resume</Chip></Line>
    </Example>,
    caption:'The trace records events. The run list shows individual agents and attempts.',
    steps:[
      <>Open <b>Agents → Active Runs</b> to see who is working. Select a run or follow the event log under <b>Timeline → Execution</b>. On the PC, inspect changes and send guidance when the live run supports it.</>,
      <>Use the stop control for an active run. Stopping a builder keeps its working copy. On the PC, open the retained run, describe what to fix and choose <b>Resume</b> when offered.</>,
      <>If integration failed, address the reported cause first. <b>Retry integration</b> can merge automatically after success. For manual review use <b>Refresh candidate</b> and inspect the new diff.</>,
    ],
  },
  {
    name:'Git & sync',label:'Sync',more:[roadmap,milestones],title:'Know where changes are saved',
    picture:<Example label="Local Git sync">
      <Line><GitBranch/><b>Current branch</b><small>a1c923fe</small></Line>
      <Line><Chip><GitMerge/>Sync now</Chip><ArrowRight/><Chip tone="active">Synced</Chip></Line>
      <Line><GitBranch/><b>Paired branch</b><small>a1c923fe</small></Line>
    </Example>,
    caption:'Local sync shares commits between paired branches. GitHub publishing is a separate action.',
    steps:[
      <>Commit your work on the PC. A new worktree is a separate folder based on committed files. Save or commit local edits before starting workers.</>,
      <>If the project has a local pair, open <b>Settings → General → Local Git sync</b>. Check both branch names and commit IDs. Choose <b>Sync now</b> and read any blocked status before trying again.</>,
      <>To inspect GitHub on the PC, choose <b>Detect GitHub origin</b>, then <b>Sync pull requests</b>. This reads pull requests, checks and reviews. It does not push your work.</>,
    ],
  },
  {
    name:'Budget & history',label:'Budget',more:[archive,conversations,evidence],title:'Keep track of usage and progress',
    picture:<BudgetChart/>,
    caption:'This sample project has used 18,000 of its 30,000 reported tokens. Active runs may still consume more.',
    steps:[
      <>Open <b>Project → Resources</b> or select a performance graph in the header to inspect usage, available slots and PC load. A slot allows a worker to run. Check project and global slot limits if work is queued.</>,
      <>On the PC, set a project token limit in <b>Settings → General → Scheduling</b>. Zero means unlimited. Reaching the limit blocks new starts. Active runs can exceed the limit.</>,
      <>Open <b>Timeline → History</b> for archived work or <b>Review → Merged</b> for integrated changes. To undo a merge on the PC, <b>Prepare rollback</b> creates a separate change for review.</>,
    ],
  },
  {
    name:'Studio & the PC',title:'Work from the owner dashboard',
    picture:<Example label="Studio">
      <Line><Chip tone="active">ORBIT</Chip><ArrowRight/><b>Studio navigation</b></Line>
      <Line><Settings2/><b>Settings · General</b><small>Approved test suites</small></Line>
      <Line><ShieldCheck/><b>On the PC</b><small>Commands &amp; diffs</small></Line>
    </Example>,
    caption:'Studio sends owner actions to ORBIT on the PC. The PC runs the work.',
    steps:[
      <>Keep ORBIT running on the PC. Open <b>ORBIT</b> in Studio. Select the ORBIT logo at the top left to bring back the Studio navigation.</>,
      <>Add tasks before setup is finished. When chat or deployment is disabled, open <b>Settings → General</b> and configure verified merges. Use the approved test choices there.</>,
      <>Use the PC for local folders, custom commands, detailed patches, permission decisions and manual approvals. Studio shows a limited activity summary.</>,
    ],
  },
  {
    name:'Troubleshooting',title:'Find the next useful action',
    picture:<Example label="Where to look">
      <Line><Bell/><b>Blocked task</b><ArrowRight/><Chip>Review · Attention</Chip></Line>
      <Line><History/><b>Queued task</b><ArrowRight/><Chip>Project · Resources</Chip></Line>
      <Line><ShieldCheck/><b>Failed check</b><ArrowRight/><Chip>Settings · General</Chip></Line>
    </Example>,
    caption:'Start with the exact project, task and run that reported the problem.',
    steps:[
      <>If Studio shows <b>Reconnecting</b>, check the PC and its connection. After a delayed response, check recent imports or the run list before submitting again.</>,
      <>For a waiting task, check <b>Run after</b>, file overlap, a paused queue, slot limits and the token budget. Check <b>Review → Attention</b> for decisions waiting on you.</>,
      <>If tests fail, read the verification message and inspect the detailed output on the PC. Check the installed tools, dependencies and committed test files, then use <b>Test now</b>.</>,
    ],
  },
]

type Page={index:number,section:number}
function Guide({close,start}:{close:()=>void,start:Page}){
  const [{index,section},setPage]=useState(start)
  const go=(index:number,section=0)=>setPage({index,section})
  function jump(lesson:Lesson){
    const index=lessons.findIndex(page=>page.more?.includes(lesson))
    go(index,lessons[index].more.indexOf(lesson)+1)
  }
  const ref=useRef<HTMLDialogElement>(null)
  const body=useRef<HTMLElement>(null)
  const chapter=lessons[index]
  const pages=[chapter,...chapter.more||[]]
  const topic=pages[section]
  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  useEffect(()=>{
    body.current!.scrollTop=0
    ref.current!.querySelector('nav [aria-current]')?.scrollIntoView({block:'nearest'})
  },[index,section])
  return <dialog id="orbit-tutorial" aria-labelledby="guide-label" ref={ref} onCancel={close}>
    <header>
      <CircleHelp/><h2 id="guide-label">Help &amp; Tutorial <span className="guide-version">3.5</span></h2>
      <small>{studio?'Studio':'Local dashboard'}</small>
      <button id="tutorial-close" aria-label="Close tutorial" onClick={close}><X/></button>
    </header>
    <div className="guide-layout">
      <nav aria-label="Tutorial contents">
        {lessons.map(({name},i)=><button key={name} onClick={()=>go(i)} aria-current={index===i?'step':undefined}>
          <span>{String(i+1).padStart(2,'0')}</span>{name}
        </button>)}
      </nav>
      <select id="tutorial-contents" aria-label="Tutorial contents" value={index} onChange={event=>go(Number(event.target.value))}>
        {lessons.map(({name},i)=><option key={name} value={i}>{i+1}. {name}</option>)}
      </select>
      <article ref={body} tabIndex={0} aria-labelledby="tutorial-title">
        {chapter.more&&<div className="guide-pages" role="group" aria-label={chapter.name+' topics'}>
          {pages.map((page,i)=><button key={page.name} aria-pressed={i===section} onClick={()=>go(index,i)}>
            {i===0?chapter.label:page.name}
          </button>)}
        </div>}
        <h2 id="tutorial-title" aria-live="polite">{topic.title}</h2>
        <figure>
          <div className="lesson-scene" aria-hidden="true">{topic.picture}</div>
          <figcaption>{topic.caption}</figcaption>
        </figure>
        <ol>{topic.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>
        {index===0&&section===0&&<div className="guide-jump">
          <h3>Explore ORBIT 3.5</h3>
          <p>Open stats.liquidbrain.games/orbit each day. This PC gives you full controls. If you see Remote on the paired computer, choose Remote → Connect this PC. If the engine is offline, use Start ORBIT on this PC or double-click Start Dashboard.cmd in the AgentDashboard folder.</p>
          <div className="guide-pages">{[navigation,appearance,builtIns,manageTeams,fable,nodes,layout,templates,archive,roadmap,files].map(page=>
            <button key={page.name} onClick={()=>jump(page)}>{page.name}<ChevronRight/></button>)}
          </div>
        </div>}
      </article>
    </div>
    <footer>
      <button id="tutorial-previous" disabled={index===0} onClick={()=>go(index-1)}><ChevronLeft/>Previous</button>
      <small>{index+1} of {lessons.length}</small>
      <button id="tutorial-next" className="primary" onClick={index===lessons.length-1?close:()=>go(index+1)}>
        {index===lessons.length-1?'Done':'Next'}<ChevronRight/>
      </button>
    </footer>
  </dialog>
}

// Build the index from the guide itself. A few lessons are shared between chapters.
function lessonText(node:ReactNode):string{
  if(typeof node==='string')return node
  if(Array.isArray(node))return node.map(lessonText).join(' ')
  if(isValidElement<{children?:ReactNode}>(node))return lessonText(node.props.children)
  return ''
}
const topics=lessons.flatMap((chapter,index)=>[chapter,...chapter.more||[]].map((lesson,section)=>({
  index,section,lesson,
  text:[lesson.name,lesson.title,lesson.caption,lessonText(lesson.steps)].join(' ').toLowerCase()
}))).filter((entry,i,all)=>all.findIndex(other=>other.lesson===entry.lesson)===i)

export default function Tutorial(){
  const [start,open]=useState<Page|null>(null)
  const [query,searchTopics]=useState('')
  const trigger=useRef<HTMLButtonElement>(null)
  const words=query.trim().toLowerCase().split(/\s+/)
  const results=topics.filter(topic=>words.every(word=>topic.text.includes(word)))
  function show(button:HTMLButtonElement,index=0,section=0){
    trigger.current=button
    open({index,section})
  }
  function close(){
    open(null)
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}))
  }
  return <section className="help-hub">
    <Heading caption="Follow the illustrated walkthrough or look up a specific step.">Help &amp; Tutorial</Heading>
    <div className="panel help-intro">
      <div>
        <h2>Plan your first change</h2>
        <p>Turn a request into tasks, connect the steps and review the result.</p>
        <button id="tutorial-open" className="primary" aria-haspopup="dialog"
          onClick={e=>show(e.currentTarget)}><Play/>Start tutorial</button>
      </div>
      <div className="help-preview" aria-hidden="true"><TaskGraph/></div>
    </div>
    <div className="help-search">
      <h2>Browse topics</h2>
      <label className="row"><Search/><input type="search" aria-label="Search help topics"
        placeholder="Search help topics" value={query} onChange={e=>searchTopics(e.target.value)}/></label>
    </div>
    <div role="status">{query.trim()&&<small>{results.length===0?'No matching topics. Try “tests”, “agent” or “roadmap”.':results.length+(results.length===1?' topic':' topics')}</small>}</div>
    <div className="help-list">
      {results.map(({index,section,lesson})=>
        <button key={lesson.name} aria-haspopup="dialog" onClick={e=>show(e.currentTarget,index,section)}>
          <span><b>{lesson.name}</b><small>{lesson.title}</small></span><ChevronRight/>
        </button>
      )}
    </div>
    {start&&createPortal(<Guide start={start} close={close}/>,document.body)}
  </section>
}
