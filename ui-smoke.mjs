// After npm run build, run with node ui-smoke.mjs. No Codex installation or
// credentials are copied. The fixture and its SQLite database stay in TEMP.
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {chromium} from 'playwright-core'
import {remoteRequest} from './remote-bridge.mjs'
const liveGitHub=process.argv.includes('--github')

const origin = 'http://127.0.0.1:15782'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-test-'))
const app = path.join(tmp, 'AgentDashboard')
const repo = path.join(tmp, 'Kugelbrause')
const extra = path.join(tmp, 'Extra project')
console.log('Fixture:', tmp)
for (const dir of [app, repo, extra]) fs.mkdirSync(dir)
for (const file of ['server.mjs','performance.ts','remote-bridge.mjs','sync.ts','git2.ts','github.ts','core.ts','store.ts','control.ts','runtime.ts','codex.mjs','claude.ts','projects.ts','import-github.ts','verification.ts','verification-detect.ts','dependencies.ts','dependencies-npm.ts','dependencies-python.ts','graph.ts','orbit-actions.js','archive.ts','project-files.ts','roadmap.ts']) {
  fs.copyFileSync(path.join(import.meta.dirname, file), path.join(app, file))
}
for (const dir of ['dist','node_modules/ws']) {
  fs.cpSync(path.join(import.meta.dirname, dir), path.join(app, dir), {recursive:true})
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)))
Object.assign(env, {
  ORBIT_PORT:'15782', GIT_CONFIG_GLOBAL:path.join(tmp,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:'UI Test', GIT_AUTHOR_EMAIL:'ui@example.invalid',
  GIT_COMMITTER_NAME:'UI Test', GIT_COMMITTER_EMAIL:'ui@example.invalid',
})
function git(cwd, ...args) {
  return execFileSync('git.exe', args, {cwd, env, windowsHide:true, encoding:'utf8'}).trim()
}
git(repo, 'init', '-b', 'main')
git(repo, 'commit', '--allow-empty', '-m', 'Fixture')
git(repo, 'remote', 'add', 'origin', 'git@github.com:orbit-smoke/example.git')
fs.writeFileSync(path.join(extra, 'keep.txt'), 'untracked\n')

let server, browser, page
const failures = []
async function start() {
  server = spawn(process.execPath, ['server.mjs'], {cwd:app, env, windowsHide:true, stdio:['ignore','pipe','inherit']})
  const [message] = await Promise.race([
    once(server.stdout,'data'),
    once(server,'exit').then(([code])=>{throw Error('Server exited at startup: '+code)}),
  ])
  assert.equal(String(message).trim(), origin)
  const health = await (await fetch(origin+'/health')).json()
  assert.equal(health.pid, server.pid)
  assert.equal(health.active, 0)
}
async function stop() {
  if (!server || server.exitCode!==null || server.signalCode!==null) return
  const ended = once(server,'exit')
  server.kill()
  await ended
}
const button = name => page.getByRole('button',{name,exact:true})
const click = name => button(name).click()
const view = key => page.locator('.rail .'+key).click()
const task = title => page.locator('.step-body').filter({hasText:title})
const status = text => page.locator('#stats').filter({hasText:text})
async function act(op, action, error) {
  const [res] = await Promise.all([
    page.waitForResponse(r=>r.url()===origin+'/api' && r.request().postDataJSON().op===op),
    action(),
  ])
  const result = await res.json()
  assert.equal(res.status(), error ? 400 : 200, op+' '+JSON.stringify(result))
  if (error) {
    assert.match(result.error, error)
    await page.getByRole('alert').filter({hasText:error}).click()
  }
  return result
}
async function confirmAction(pattern, action, accept=true) {
  let message
  page.once('dialog', async d=>{
    message=d.message()
    if (accept && pattern.test(message)) await d.accept()
    else await d.dismiss()
  })
  await action()
  assert.match(message,pattern)
}
async function saveTask(title, op='add') {
  await page.fill('#title',title)
  const result = await act(op,()=>page.click('#editor .primary'))
  await page.locator('#modal').waitFor({state:'hidden'})
  await page.locator('.task-info h2').filter({hasText:title}).waitFor()
  return result.id
}
async function dragAndUndo(node, steps) {
  // Fast input can deliver the entire drag in one mousemove. Check the actual
  // displacement as well as the save so dropping the first delta fails the test.
  await node.hover()
  const p=await node.boundingBox()
  const x=p.x+p.width/2,y=p.y+p.height/2
  await act('graph',async()=>{
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+42,y+10,{steps})
    await page.mouse.up()
  })
  const end=await node.boundingBox()
  assert(Math.abs(end.x-p.x-42)<2 && Math.abs(end.y-p.y-10)<2, JSON.stringify({p,end,steps}))
  await act('graph',()=>page.locator('button[title^="Undo layout"]').click())
}
async function taskChecks() {
  assert.equal(await page.inputValue('#model'),'gpt-6.3-astra')
  assert.equal(await page.inputValue('#effort'),'low')
  await act('settings',()=>page.selectOption('#effort','medium'))
  assert.equal(await page.inputValue('#coordinator-effort'),'low')
  await dragAndUndo(page.locator('.graph-action').first(),1)
  await dragAndUndo(page.locator('.hub'),10)
  await page.locator('[aria-label="Actions for Coordinator"]').click()
  await page.getByText('Coordinator model and effort',{exact:true}).click()
  const options=page.locator('dialog#coordinator-options')
  await options.waitFor()
  assert.equal(await options.locator('#map-coordinator-model').inputValue(),'gpt-6.3-astra')
  await act('coordinator',()=>options.locator('#map-coordinator-effort').selectOption('high'))
  await options.getByText('Done',{exact:true}).click()
  assert.equal(await page.inputValue('#coordinator-effort'),'high')
  assert.equal(await page.inputValue('#effort'),'medium')
  await act('coordinator',()=>page.selectOption('#coordinator-effort','low'))
  const sonnet=()=>page.selectOption('#coordinator-model','claude-sonnet')
  await confirmAction(/Anthropic/,sonnet,false)
  assert.equal(await page.inputValue('#coordinator-model'),'gpt-6.3-astra')
  await act('coordinator',()=>confirmAction(/Anthropic/,sonnet))
  await act('coordinator',()=>page.selectOption('#coordinator-effort','high'))
  await act('coordinator',()=>confirmAction(/Anthropic/,()=>page.check('#coordinator-mixed')))
  assert.equal(await page.inputValue('#model'),'gpt-6.3-astra')
  assert.equal(await page.inputValue('#effort'),'medium')
  await act('settings',()=>confirmAction(/Anthropic/,()=>page.selectOption('#model','claude-opus')))
  await act('settings',()=>page.selectOption('#effort','max'))
  assert.equal(await page.inputValue('#coordinator-model'),'claude-sonnet')
  assert.equal(await page.inputValue('#coordinator-effort'),'high')
  assert(await page.isChecked('#coordinator-mixed'))
  await act('settings',()=>page.selectOption('#effort','medium'))
  await act('settings',()=>page.selectOption('#model','gpt-6.3-astra'))
  await page.locator('.graph-action').first().click()
  // The graph opens the coordinator and focuses it on the next animation frame.
  await page.waitForFunction(()=>document.activeElement?.id==='message',null,{timeout:3000})
  await click('Plan a new feature')
  assert.match(await page.inputValue('#message'),/Plan/)
  await page.fill('#message','')
  await page.click('[data-op=new]')
  await page.fill('#detail','Initial requirements')
  const first = await saveTask('Design')
  await dragAndUndo(task('Design'),1)
  await click('Add subtask')
  assert.equal(await page.inputValue('[name=parent]'),first)
  await page.check('[name=depends][value="'+first+'"]')
  const second = await saveTask('Implement')
  await click('Edit')
  await page.fill('[name=scope]','src/web')
  await page.fill('[name=criteria]','All tests pass')
  await saveTask('Build interface','edit')
  await page.getByText('All tests pass',{exact:true}).waitFor()
  await page.locator('.fold').click()
  await task('Build interface').waitFor({state:'hidden'})
  await click('Expand all')
  await task('Build interface').waitFor()
  await task('Design').click()
  await click('Edit')
  await page.check('[name=depends][value="'+second+'"]')
  await act('edit',()=>page.click('#editor .primary'),/Circular/)
  await page.uncheck('[name=depends][value="'+second+'"]')
  await page.selectOption('[name=parent]',second)
  await act('edit',()=>page.click('#editor .primary'),/Circular/)
  await click('Cancel')
  await act('remove',()=>confirmAction(/Remove this task/,()=>page.getByTitle('Remove task').click()),/references/)
  await act('move',()=>page.getByTitle('Move later').click())
  await view('tasks')
  const cards = page.locator('.lane .panel')
  await cards.first().filter({hasText:'Build interface'}).waitFor()
  await page.getByText('Waiting for Design').waitFor()
  await page.getByPlaceholder('Filter by title or agent').fill('interface')
  assert.equal(await cards.count(),1)
  await page.getByPlaceholder('Filter by title or agent').fill('')
  await act('move',()=>cards.first().dragTo(cards.last()))
  await cards.first().filter({hasText:'Design'}).waitFor()
  await click('Design')
  await act('done',()=>click('Mark done'))
  await status('1 / 2 completed').waitFor()
  await page.selectOption('[aria-label="Filter map by status"]','Succeeded')
  await task('Build interface').waitFor({state:'hidden'})
  await page.selectOption('[aria-label="Filter map by status"]','All')
  await act('reset',()=>click('Reopen'))
  await status('0 / 2 completed').waitFor()
  await page.click('[data-op=new]')
  await saveTask('Discard')
  await act('remove',()=>confirmAction(/Remove this task/,()=>page.getByTitle('Remove task').click()))
  await task('Discard').waitFor({state:'hidden'})
  await confirmAction(/Run independent/,()=>click('Run parallel'),false)
  await confirmAction(/Run planned/,()=>click('Run in order'),false)
  console.log('PASS tasks, references, cycle rejection, drag reorder, filters and canceled launches')
}

async function agentChecks() {
  await view('agents')
  await click('New profile')
  await page.fill('[name=name]','Inspector')
  await page.selectOption('[name=role]','Reviewer')
  await page.fill('[name=prompt]','Check for regressions')
  await page.fill('[name=scope]','tests')
  await page.fill('[name=minutes]','12')
  await confirmAction(/Anthropic/,()=>page.locator('.pair select').first().selectOption('claude-opus'))
  await page.selectOption('[name=effort]','medium')
  await act('profile',()=>click('Save profile'))
  await page.locator('.role-line').filter({hasText:'Inspector'}).waitFor()
  await page.fill('[name=prompt]','Check for accessibility regressions')
  await act('profile',()=>click('Save profile'))
  await view('map')
  await page.locator('.profile-list button').filter({hasText:'Inspector'}).dragTo(task('Build interface'))
  assert.equal(await page.locator('#deploy select').last().inputValue(),'Inspector')
  await act('assign',()=>click('Assign only'))
  await task('Build interface').filter({hasText:'Inspector'}).waitFor()
  await view('memory')
  for (const note of ['First note','Revised note']) {
    await page.fill('.views textarea',note)
    await act('memory',()=>click('Save notes'))
    await page.getByRole('alert').filter({hasText:'Project memory saved'}).click()
  }
  await page.locator('.views summary').first().click()
  await click('Restore to editor')
  assert.equal(await page.inputValue('.views textarea'),'First note')
  console.log('PASS agent creation, editing and assignment, memory and restore preview')
}
async function tutorialChecks(mobile) {
  const help=page.getByRole('button',{name:'Help & tutorial',exact:true})
  const guide=page.locator('dialog#orbit-tutorial')
  await help.click()
  await guide.waitFor()
  assert.match(await guide.locator('#tutorial-title').innerText(),/first change/)
  const picker=guide.locator('#tutorial-contents')
  assert.equal(await picker.isVisible(),mobile)
  const topics=await picker.locator('option').allTextContents()
  const areas=['Add a project','Map & dependencies','Roles & assignment','Models & effort','Tests & setup',
    'First tests','Run the plan','Review & merge','Trace & recovery','Git & sync','Budget & history','Studio & the PC','Troubleshooting']
  for(const name of areas) {
    const index=topics.findIndex(text=>text.endsWith('. '+name))
    assert(index>=0,name)
    if(mobile)await picker.selectOption(String(index))
    else await guide.locator('nav button').filter({hasText:name}).click()
    assert.equal(await picker.inputValue(),String(index))
    assert(await guide.locator('figure .lesson-scene').isVisible())
    assert((await guide.locator('ol li').count())>=2)
    assert(await guide.evaluate(el=>[el,el.querySelector('article'),el.querySelector('figure')]
      .every(node=>node.scrollWidth<=node.clientWidth+1)),name)
    if(name==='Map & dependencies')assert.match(await guide.innerText(),/Run after/)
    if(name==='Tests & setup')assert.match(await guide.innerText(),/public npm or Python/)
    if(name==='First tests')assert.match(await guide.innerText(),/Ask coordinator/)
    if(name==='Budget & history')assert(await guide.locator('figure svg').isVisible())
  }
  await guide.locator('#tutorial-previous').click()
  assert.match(await guide.locator('#tutorial-title').innerText(),/owner dashboard/)
  await guide.locator('#tutorial-next').click()
  assert.equal(await guide.locator('#tutorial-next').innerText(),'Done')
  await guide.locator('#tutorial-next').click()
  await page.locator('#tutorial-open:focus').waitFor()
  await help.press('Enter')
  await guide.waitFor()
  if(mobile)await guide.locator('#tutorial-close').click()
  else await page.keyboard.press('Escape')
  await guide.waitFor({state:'detached'})
  await page.locator('#tutorial-open:focus').waitFor()
}
async function projectChecks() {
  await view('review')
  await page.locator('.rv-filters button').filter({hasText:'Merged'}).click()
  await page.fill('[aria-label="Search reviews"]','missing')
  assert.equal(await page.locator('.rv-record').count(),0)
  await view('attention')
  await page.getByText('No outstanding run decisions.').waitFor()
  await view('resources')
  await page.locator('.metrics .panel').first().waitFor()
  assert.equal(await page.locator('.metrics .panel').count(),6)
  const strip=page.locator('.performance-strip')
  assert.equal(await strip.locator('svg').count(),3)
  assert.deepEqual(await strip.locator('b').allTextContents(),['CPU','GPU','RAM'])
  await strip.locator('svg[aria-label^="CPU"][aria-label*="%"] g').first().waitFor({state:'attached'})
  const readings=await strip.locator('svg').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))
  assert.match(readings[0],/^CPU, \d+%/)
  assert.match(readings[1],/^GPU, (\d+%|unavailable)/)
  assert.match(readings[2],/^RAM, \d+%, \d+\.\d GB/)
  for(const width of [360,390,512,768,775,930,1024,1135,1440]){
    await page.setViewportSize({width,height:940})
    if(width===360||width===1440)await tutorialChecks(width===360)
    assert(await strip.evaluate(el=>[el,...el.children].every(box=>box.scrollWidth<=box.clientWidth)
      && el.closest('.topbar') && el.getBoundingClientRect().right<=innerWidth
      && el.previousElementSibling.matches('.project') && el.nextElementSibling.matches('.online')
      && el.clientHeight<=44), 'Compact header at '+width)
  }
  await act('resetBudget',()=>confirmAction(/Reset the local/,()=>click('Reset project counter')))
  await click('Configure limits')
  await page.selectOption('[name=mode]','verified')
  assert(await page.locator('[name=check]').evaluate(el=>!el.checkValidity()))
  await page.fill('[name=check]','node --version')
  await page.fill('[name=budget]','9700')
  await page.fill('[name=slots]','2')
  await page.fill('[name=globalSlots]','3')
  await page.uncheck('[name=autoRepair]')
  await act('config',()=>confirmAction(/Trust these/,()=>click('Save execution settings')))
  await act('github',()=>click('Detect GitHub origin'))
  await page.locator('a[href="https://github.com/orbit-smoke/example"]').waitFor()
  await page.fill('[name=root]',repo)
  await act('project',()=>click('Add project'),/already added/)
  await page.fill('[name=root]',extra)
  await page.fill('[name=name]','Scratch')
  await act('project',()=>click('Add project'),/initialize/i)
  await page.check('[name=init]')
  await act('project',()=>confirmAction(/If Git is absent/,()=>click('Add project')))
  await status('0 / 0 completed').waitFor()
  assert.equal(await page.inputValue('#project'),'Scratch')
  assert.equal(git(extra,'ls-files'),'')
  assert.equal(git(extra,'status','--porcelain'),'?? keep.txt')
  await page.selectOption('#project','Kugelbrause')
  await status('0 / 2 completed').waitFor()
  console.log('PASS resources, review and attention, settings, origin detection, local project creation and isolation')
  await page.selectOption('#project',{label:'Import from GitHub'})
  await page.fill('#github-url','https://github.com/octocat/Hello-World?token=forbidden')
  await click('Import repository')
  await page.locator('#github-import [role=alert]').filter({hasText:'HTTPS'}).waitFor()
  if(liveGitHub){
    await page.fill('#github-url','https://github.com/octocat/Hello-World.git')
    const result=await act('importGitHub',()=>click('Import repository'))
    assert.match(result.id,/^[a-f0-9-]{36}$/)
    await page.waitForFunction(()=>document.querySelector('#project')?.value==='Hello-World'||document.querySelector('#github-import [role=alert]'),null,{timeout:85000})
    const alerts=await page.locator('#github-import [role=alert]').allTextContents()
    assert.equal(await page.inputValue('#project'),'Hello-World',alerts.join(' '))
    const root=path.join(tmp,'GitHub','octocat','Hello-World')
    assert.equal(git(root,'remote','get-url','origin'),'https://github.com/octocat/Hello-World.git')
    assert.equal(git(root,'status','--porcelain'),'')
    assert.match(git(root,'rev-parse','HEAD'),/^[a-f0-9]{40}$/)
    await page.selectOption('#project','Kugelbrause')
    console.log('PASS real GitHub URL import, automatic selection and clean default checkout')
  }else await page.locator('#github-url').press('Escape')
}

async function workspaceChecks(){
  await page.locator('.road-graph').waitFor()
  await page.locator('.road-dot').first().click()
  await page.locator('.road-details').waitFor()
  await view('map')
  await task('Build interface').click({button:'right'})
  const menu=name=>page.getByRole('menuitem',{name,exact:true}).click()
  await menu('Add linked note')
  assert.equal(await page.inputValue('#node-kind'),'note')
  await saveTask('Consider narrow layouts','graph')
  await task('Consider narrow layouts').click({button:'right'})
  await menu('Pin node')
  await page.keyboard.press('Control+k')
  await page.locator('.tool-choice').filter({hasText:'Consider narrow layouts'}).first().click()
  await page.locator('.task-info h2').filter({hasText:'Consider narrow layouts'}).waitFor()
  await task('Consider narrow layouts').click({button:'right'})
  await act('archive',()=>confirmAction(/Archive this node/,()=>menu('Archive node')))
  await task('Consider narrow layouts').waitFor({state:'hidden'})
  await view('history')
  await page.locator('.history-row').filter({hasText:'Consider narrow layouts'}).click()
  await act('archive',()=>click('Restore task'))
  await view('map')
  await task('Consider narrow layouts').waitFor()
  await task('Design').click({button:'right'})
  await menu('Save as template')
  await page.locator('#workspace-tools input').fill('Study design')
  await act('graph',()=>click('Save template'))
  await page.click('#command-search')
  await page.locator('.tool-choice').filter({hasText:'Use a workflow template'}).click()
  await page.locator('.tool-template').filter({hasText:'Study design'}).waitFor()
  await page.keyboard.press('Escape')
  await page.selectOption('#project','Scratch')
  await view('files')
  const tile=page.locator('.files-tile').filter({hasText:'keep.txt'}).first()
  await tile.click({button:'right'})
  await act('graph',()=>click('Bookmark file'))
  await page.click('#command-search')
  await page.locator('.tool-choice').filter({hasText:'keep.txt'}).first().waitFor()
  await page.keyboard.press('Escape')
  await page.selectOption('#project','Kugelbrause')
  console.log('PASS roadmap, menus, connected note, pin, archive, restore, templates and Files')
}

async function historyChecks() {
  const history=await act('history',()=>view('timeline'))
  assert(history.events.some(e=>e.frame?.some(t=>t[2]==='Succeeded')))
  const slider=page.getByLabel('Select checkpoint')
  const firstTask=history.events.filter(e=>e.frame).reverse().findIndex(e=>e.frame.length)
  await page.locator('input[type=range]:enabled').waitFor()
  await slider.press('Home')
  for(let i=0;i<firstTask;i++) await slider.press('ArrowRight')
  await page.locator('.chip').filter({hasText:'Design / Planned'}).waitFor()
  await click('Replay')
  await page.waitForFunction(i=>Number(document.querySelector('input[type=range]').value)>i,firstTask)
  await act('history',()=>click('Live'))
  await page.locator('.chip').first().waitFor({state:'hidden'})
  await page.fill('[placeholder="Filter events"]','Build interface')
  await page.locator('details summary').first().click()
  assert.match(await page.locator('details pre').first().innerText(),/Build interface/)
  await act('history',()=>click('Load older'))
  console.log('PASS timeline checkpoints, playback, live view, filtering and pagination request')
}

try {
  await start()
  browser=await chromium.launch({channel:'msedge',headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:940},reducedMotion:'reduce'})
  await context.addInitScript(()=>{
    Element.prototype.requestPointerLock=()=>Promise.resolve()
    Document.prototype.exitPointerLock=()=>{}
    Object.defineProperty(Document.prototype,'pointerLockElement',{get:()=>null})
  })
  // Pass through real calls, but fail closed if a control starts an agent.
  await context.route(origin+'/api',route=>{
    const op=route.request().postDataJSON().op
    if (op==='importGitHub'&&liveGitHub) return route.continue()
    if (['graph','archive','files','roadmap','add','assign','config','coordinator','done','edit','github','history','memory','move','profile','project','remove','reset','resetBudget','settings'].includes(op)) {
      return route.continue()
    }
    failures.push('Unexpected request: '+op)
    return route.abort()
  })
  page=await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>failures.push(e.message))
  await page.goto(origin)
  await taskChecks()
  await agentChecks()
  await projectChecks()
  await historyChecks()
  await page.goto('about:blank')
  await stop()
  await start()
  await page.goto(origin)
  await status('0 / 2 completed').waitFor()
  assert.equal(await page.inputValue('#effort'),'medium')
  assert.equal(await page.inputValue('#coordinator-model'),'claude-sonnet')
  assert.equal(await page.inputValue('#coordinator-effort'),'high')
  assert(await page.isChecked('#coordinator-mixed'))
  assert.equal(await page.inputValue('#model'),'gpt-6.3-astra')
  assert.deepEqual(await page.locator('.step-body b').allTextContents(),['Design','Build interface'])
  await task('Build interface').filter({hasText:'Inspector'}).waitFor()
  await view('settings')
  assert.equal(await page.inputValue('[name=mode]'),'verified')
  assert.equal(await page.inputValue('[name=budget]'),'9700')
  assert.equal(await page.inputValue('[name=globalSlots]'),'3')
  assert(!await page.isChecked('[name=autoRepair]'))
  await view('memory')
  assert.equal(await page.inputValue('.views textarea'),'Revised note')
  await view('agents')
  await page.locator('.role-line').filter({hasText:'Inspector'}).click()
  assert.equal(await page.locator('.pair select').first().inputValue(),'claude-opus')
  assert.equal(await page.inputValue('[name=effort]'),'medium')
  assert.equal(await page.inputValue('[name=prompt]'),'Check for accessibility regressions')
  await historyChecks()
  await workspaceChecks()
  const sql=new DatabaseSync(path.join(app,'.state-orbit.sqlite'),{readOnly:true})
  try {
    const db=JSON.parse(sql.prepare('SELECT doc FROM workspace WHERE id=1').get().doc)
    assert(db.boards.every(b=>!b.runs.length&&!b.auto.length))
    assert(db.boards.some(b=>b.name==='Scratch' && b.tasks.length===0))
    const store={db,payload:()=>JSON.stringify({resources:{history:[]}})}
    for(const board of liveGitHub?['Scratch','Hello-World']:['Scratch']){
      const {dashboard}=await remoteRequest(store,{}, {op:'dashboard',board})
      assert.equal(dashboard.board,board)
      assert.equal(dashboard.boards.find(b=>b.name===board).canRun,false)
      assert(!JSON.stringify(dashboard).includes('orbit-ui-test-'))
    }
    if(liveGitHub)assert.equal(db.imports[0].status,'ready')
    console.log('PASS newly added projects still visible to Studio after restart')
    assert.deepEqual(db.boards[0].tasks[1].depends,[db.boards[0].tasks[0].id])
    assert.equal(db.boards[0].tasks[1].parent,db.boards[0].tasks[0].id)
  } finally { sql.close() }
  assert.deepEqual(failures,[])
  console.log('PASS restart persistence and zero agent runs')
} catch (error) {
  console.error(failures)
  await page?.screenshot({path:path.join(tmp,'failure.png')}).catch(()=>{})
  throw error
} finally {
  try { await browser?.close() } finally { await stop() }
}
