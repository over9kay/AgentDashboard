import {useEffect,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {
  Activity,ArrowRight,Bell,Bot,Check,ChevronDown,ChevronLeft,ChevronRight,
  CircleHelp,FileCode2,FolderGit2,GitBranch,GitMerge,History,Import,
  ListChecks,Network,Pause,Play,Settings2,ShieldCheck,Square,Terminal,Users,X,
} from 'lucide-react'
import {studio} from './studio'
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
const lessons:Lesson[]=[
  {
    name:'Start here',title:'Plan your first change',
    picture:<Example label="Mission map">
      <Line><Chip><FolderGit2/>Recipe book<ChevronDown/></Chip><Chip tone="active">New task</Chip></Line>
      <Line><Bot/><b>Coordinator</b><small>Review before running</small></Line>
      <div className="lesson-input">Plan a filter for vegetarian recipes. Include tests.</div>
    </Example>,
    caption:'The coordinator plans the work. Workers carry out individual tasks.',
    steps:[
      <>Choose a project at the top. To bring in a repository, open <b>Import from GitHub</b> in the same list.</>,
      <>Open <b>Coordinator</b> on the mission map. Describe one outcome and how to check it. If chat is disabled, open <b>Settings</b> and check project verification.</>,
      <>Leave <b>Start proposed tasks automatically</b> off for your first plan. Send the message, then inspect each proposed task before running it. Agent requests use account quota.</>,
    ],
  },
  {
    name:'Add a project',title:'Bring a repository into ORBIT',
    picture:<Example label="Import from GitHub">
      <div className="lesson-input">https://github.com/example/recipe-book</div>
      <Line><Chip tone="active"><Import/>Import repository</Chip><ArrowRight/><Chip><Check/>Ready</Chip></Line>
    </Example>,
    caption:'An import makes a local copy on the PC. New projects appear in the owner’s Studio project list.',
    steps:[
      <>Choose <b>Import from GitHub</b> in Settings or the project list. Paste the HTTPS repository address, optionally name it, then choose <b>Import repository</b>. ORBIT opens it when ready.</>,
      <>For a private repository, sign in through Git Credential Manager on the PC first. Keep passwords and tokens out of URLs, names and messages.</>,
      <>Already have a folder? On the PC, use <b>Settings → Add local project</b>. Initialize Git only if needed. Commit the files you want agents to see and start with a clean branch.</>,
    ],
  },
  {
    name:'Map & dependencies',title:'Show what has to happen first',
    picture:<TaskGraph/>,
    caption:'Both tasks on the right depend on the filter definition. They can start together once it succeeds.',
    steps:[
      <>Choose <b>New task</b>. Give it a short title, instructions and acceptance criteria. For example, “Hide recipes containing meat when the filter is on.”</>,
      <>Use <b>Parent task</b> to group related work. Use <b>Run after</b> for a real prerequisite. Select every task that must succeed first, then save.</>,
      <>Select a card to read its details. Pan or zoom the map, use <b>Fit map</b> to recover the view, or clear filters and expand folded tasks to find missing steps.</>,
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
      <>Use a researcher to investigate, a builder to edit files and a reviewer to check the result. Add conventions in <b>Memory</b> on the PC so agents share context.</>,
      <>Select a task and choose <b>Assign or deploy agent</b>. Check the profile and model. <b>Deploy now</b> starts work immediately. On the PC, <b>Assign only</b> saves a choice for later.</>,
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
      <>Set worker defaults in the header. Choose the planner’s model and reasoning effort separately in <b>Coordinator</b>. Model settings apply across projects.</>,
      <>Turn on <b>Mixed</b> for per-task choices on new plans. The coordinator can choose the default, Astra, Claude Sonnet or Claude Opus. Pin a worker in <b>Agents</b> to keep its choice fixed.</>,
      <>Claude or Mixed can send project files, instructions and conversation context to Anthropic. Keep secrets out of the project and prompts. Use Codex for command-line work or live guidance.</>,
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
      <>Open <b>Settings → Project verification</b>. New projects use a recommended test suite when detected. Use <b>Detect tests</b> after changing the project. Read the reason for a recommendation before using <b>Apply</b> to replace a configuration.</>,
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
      <>When an imported code project has no recognized suite, ORBIT asks the coordinator whether Node built-in tests or Python unittest fit. For an existing project, open <b>Settings → Project verification</b> and choose <b>Ask coordinator</b> when offered.</>,
      <>If a runner fits, review the proposed <b>Developer</b> task on the mission map. Choose <b>Create &amp; verify tests</b> in Settings to run it. The change must pass tests and independent review before merging.</>,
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
    caption:'Parallel workers still wait for prerequisites, available slots and compatible file scopes.',
    steps:[
      <>Check the active project, planned tasks and merge mode. Choose <b>Run in order</b> for one worker at a time or <b>Run parallel</b> for independent work.</>,
      <>Higher priority numbers go first among ready tasks. On the PC, drag cards in <b>Tasks</b> to order tasks with equal priority.</>,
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
      <>On the PC, choose a merge mode in <b>Settings</b>. <b>Verified automatic</b> tests the combined revision and requires an independent reviewer. <b>Direct automatic</b> skips those safeguards.</>,
      <>For <b>Manual approval</b>, open <b>Review</b> on the PC and inspect the diff. Choose <b>Approve and merge</b> or <b>Decline</b>. Review again if the candidate changes.</>,
      <>Open <b>Attention</b> for blocked work and permission requests. Read the command and its scope before allowing any one-time exception.</>,
    ],
  },
  {
    name:'Trace & recovery',title:'Follow a run and recover safely',
    picture:<Example label="Execution trace">
      <Line><Terminal/><small>09:42</small><b>Developer</b><span>Implementing</span></Line>
      <Line><Activity/><small>09:45</small><b>Check</b><span className="gold">Failed</span></Line>
      <Line><Chip><Square/>Stop run</Chip><ArrowRight/><Chip>Resume</Chip></Line>
    </Example>,
    caption:'The trace records events. The run list shows individual agents and attempts.',
    steps:[
      <>Open a row in <b>Execution trace</b> or <b>Agent runs</b> below the map. On the PC, inspect changes and send guidance when the live run supports it.</>,
      <>Use the stop control for an active run. Stopping a builder keeps its working copy. On the PC, open the retained run, describe what to fix and choose <b>Resume</b> when offered.</>,
      <>If integration failed, address the reported cause first. <b>Retry integration</b> can merge automatically after success. For manual review use <b>Refresh candidate</b> and inspect the new diff.</>,
    ],
  },
  {
    name:'Git & sync',title:'Know where changes are saved',
    picture:<Example label="Local Git sync">
      <Line><GitBranch/><b>Current branch</b><small>a1c923fe</small></Line>
      <Line><Chip><GitMerge/>Sync now</Chip><ArrowRight/><Chip tone="active">Synced</Chip></Line>
      <Line><GitBranch/><b>Paired branch</b><small>a1c923fe</small></Line>
    </Example>,
    caption:'Local sync shares commits between paired branches. GitHub publishing is a separate action.',
    steps:[
      <>Commit your work on the PC. A new worktree is a separate folder based on committed files. Save or commit local edits before starting workers.</>,
      <>If the project has a local pair, open <b>Settings → Local Git sync</b>. Check both branch names and commit IDs. Choose <b>Sync now</b> and read any blocked status before trying again.</>,
      <>To inspect GitHub on the PC, choose <b>Detect GitHub origin</b>, then <b>Sync pull requests</b>. This reads pull requests, checks and reviews. It does not push your work.</>,
    ],
  },
  {
    name:'Budget & history',title:'Keep track of usage and progress',
    picture:<BudgetChart/>,
    caption:'This sample project has used 18,000 of its 30,000 reported tokens. Active runs may still consume more.',
    steps:[
      <>Open <b>Resources</b> to inspect usage, available slots and PC load. A slot allows a worker to run. Check project and global slot limits if work is queued.</>,
      <>On the PC, set a project token limit in <b>Settings → Scheduling</b>. Zero means unlimited. Reaching the limit blocks new starts. Active runs can exceed the limit.</>,
      <>Open <b>Timeline</b> to revisit recorded events. On the PC, replay task snapshots without changing files. To undo a merge, <b>Prepare rollback</b> creates a separate change for review.</>,
    ],
  },
  {
    name:'Studio & the PC',title:'Work from the owner dashboard',
    picture:<Example label="Studio">
      <Line><Chip tone="active">ORBIT</Chip><ArrowRight/><b>Studio navigation</b></Line>
      <Line><Settings2/><b>Settings</b><small>Approved test suites</small></Line>
      <Line><ShieldCheck/><b>On the PC</b><small>Commands &amp; diffs</small></Line>
    </Example>,
    caption:'Studio sends owner actions to ORBIT on the PC. The PC runs the work.',
    steps:[
      <>Keep ORBIT running on the PC. Open <b>ORBIT</b> in Studio. Select the ORBIT logo at the top left to bring back the Studio navigation.</>,
      <>Add tasks before setup is finished. When chat or deployment is disabled, open <b>Settings</b> and configure verified merges. Use the approved test choices there.</>,
      <>Use the PC for local folders, custom commands, detailed patches, permission decisions and manual approvals. Studio shows a limited activity summary.</>,
    ],
  },
  {
    name:'Troubleshooting',title:'Find the next useful action',
    picture:<Example label="Where to look">
      <Line><Bell/><b>Blocked task</b><ArrowRight/><Chip>Attention</Chip></Line>
      <Line><History/><b>Queued task</b><ArrowRight/><Chip>Resources</Chip></Line>
      <Line><ShieldCheck/><b>Failed check</b><ArrowRight/><Chip>Settings</Chip></Line>
    </Example>,
    caption:'Start with the exact project, task and run that reported the problem.',
    steps:[
      <>If Studio shows <b>Reconnecting</b>, check the PC and its connection. After a delayed response, check recent imports or the run list before submitting again.</>,
      <>For a waiting task, check <b>Run after</b>, file overlap, a paused queue, slot limits and the token budget. Check <b>Attention</b> for decisions waiting on you.</>,
      <>If tests fail, read the verification message and inspect the detailed output on the PC. Check the installed tools, dependencies and committed test files, then use <b>Test now</b>.</>,
    ],
  },
]

function Guide({close}:{close:()=>void}){
  const [index,go]=useState(0)
  const ref=useRef<HTMLDialogElement>(null)
  const body=useRef<HTMLElement>(null)
  const topic=lessons[index]
  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  useEffect(()=>{
    body.current!.scrollTop=0
    ref.current!.querySelector('nav [aria-current]')?.scrollIntoView({block:'nearest'})
  },[index])
  return <dialog id="orbit-tutorial" aria-labelledby="guide-label" ref={ref} onCancel={close}>
    <header>
      <CircleHelp/><h2 id="guide-label">Help &amp; tutorial</h2>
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
        <h2 id="tutorial-title" aria-live="polite">{topic.title}</h2>
        <figure>
          <div className="lesson-scene" aria-hidden="true">{topic.picture}</div>
          <figcaption>{topic.caption}</figcaption>
        </figure>
        <ol>{topic.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>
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

export default function Tutorial(){
  const [open,setOpen]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  function close(){
    setOpen(false)
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}))
  }
  return <>
    <button id="tutorial-open" ref={trigger} className="icon" data-label="Help & tutorial" aria-label="Help & tutorial"
      aria-haspopup="dialog" onClick={()=>setOpen(true)}><CircleHelp/><b>Help</b></button>
    {open&&createPortal(<Guide close={close}/>,document.body)}
  </>
}
