// Run after npm run build and node studio-build.mjs --worker.
// Exercise both shipped bundles, with no external requests, workspace writes or real agents.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {ownerPayload,restore} from './store.ts'
import {makeTask} from './core.ts'
import {remoteRequest} from './remote-bridge.mjs'
import service from './orbit-worker.mjs'

const dist=process.env.ORBIT_TEST_DIST||'dist'
const local='http://127.0.0.1:4782',studio='https://stats.liquidbrain.games'
const marker='PRIVATE_WORKTREE'
function fixture(){
  const db=restore(null,import.meta.dirname)
  const [b]=db.boards
  // Use only an in-memory pairing, including on machines with no local project checkouts.
  for(const p of db.boards)p.ownerProject={name:p.name,root:p.root}
  const choices=[{name:db.model,levels:[db.effort]}]
  const now=Date.now(),at=delta=>now-delta*1000
  b.mode='verified';b.check='fixture'
  b.tasks=[
    ['Layout','Route layout','Architect','Succeeded',[]],
    ['Track','Track geometry','Developer','Running',['Layout']],
    ['Lights','Lighting and effects','Frontend','Running',['Layout']],
    ['Tests','Collision tests','Integrator','Running',['Layout']],
    ['Ship','Final integration','Integrator','Planned',['Tests','Track','Lights']]
  ].map(([id,title,profile,status,depends])=>({...makeTask(title),id,created:at(300),profile,status,depends}))
  function run(task,age,phase,end=0,files=[]){
    const t=b.tasks.find(t=>t.id===task)
    return {task,id:'run-'+task,role:'Builder',profile:t.profile,phase,main:true,live:!end,
      status:end?'Succeeded':'Running',time:at(age),created:at(age),finished:end?at(end):null,last:at(end||1),
      approvals:[],attempt:1,tokens:450,workingFiles:files.map(([path])=>path),
      fileStats:files.map(([path,added,removed])=>({path,added,removed}))}
  }
  const shared='src/'+marker+'/course.ts'
  b.runs=[run('Track',195,'Implementing',0,[[shared,134,32],['src/mesh.ts',70,11],['src/barriers.ts',62,12]]),
    run('Lights',186,'Implementing',0,[[shared,12,8],['shaders/sky.glsl',54,12]]),
    run('Tests',155,'Independent review',0,[['tests/course.test.ts',50,9],['tests/race.test.ts',38,7]]),
    run('Layout',255,'Succeeded',210,[['docs/layout.md',70,14]])]
  b.runs.push({...run('Tests',23,'Inspecting'),profile:'Reviewer',id:'review',main:false,role:'Reviewer',parentRun:'run-Tests'})
  let seq=0
  const log=(r,age,type,msg)=>b.events.push({time:at(age),seq:++seq,type,title:r.profile,msg,task:r.task,run:r.id})
  for(const r of b.runs){
    const age=(now-r.time)/1000,end=r.finished?210:0
    log(r,age,'state','Started')
    log(r,age-1,'phase',r.role==='Reviewer'?'Inspecting':'Implementing')
    for(let i=1;i<Math.min(age-2,60);i+=r.task==='Track'?4:9)log(r,end+i,'command','Command activity')
    if(r.workingFiles.length)log(r,end+3,'file',r.workingFiles.join('\n'))
    if(r.finished)log(r,end,'state','Succeeded')
  }
  log(b.runs[2],24,'phase','Independent review')
  b.events.sort((a,b)=>b.time-a.time).forEach((e,i,list)=>{e.seq=list.length-i})
  const payload=()=>ownerPayload(db,choices,{at:now,history:[],total:1})
  return {db,choices,payload}
}

async function setup(browser,remote){
  const store=fixture(),origin=remote?studio:local
  const errors=[]
  const context=await browser.newContext({viewport:{width:1540,height:960},serviceWorkers:'block',reducedMotion:remote?'reduce':'no-preference'})
  await context.addInitScript(()=>{
    Element.prototype.requestPointerLock=()=>Promise.reject(Error('Pointer lock disabled'))
    window.EventSource=class{
      constructor(){window.pushBoard=value=>this.onmessage({data:value})}
      close(){window.pushBoard=null}
    }
  })
  await context.routeWebSocket('**/*',ws=>ws.onMessage(()=>errors.push('Unexpected WebSocket write')))
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    if(req.method()!=='GET'||url.origin!==origin){
      errors.push(req.method()+' '+path)
      return route.abort()
    }
    if(!remote&&(path==='/'||/^\/assets\/[\w.-]+$/.test(path)))return route.fulfill({path:join(dist,path==='/'?'index.html':path)})
    if(remote&&path==='/orbit/data'){
      const json=await remoteRequest(store,{}, {op:'dashboard',board:url.searchParams.get('board')})
      if(!json.dashboard||JSON.stringify(json).includes(marker))errors.push('Invalid remote projection')
      return route.fulfill({json})
    }
    if(remote&&path==='/orbit/monitor')return route.fulfill({json:{events:[]}})
    if(remote&&/^\/orbit\/(app|assets\/)/.test(path)){
      const res=await service.fetch(new Request(url))
      return route.fulfill({status:res.status,contentType:res.headers.get('content-type'),body:Buffer.from(await res.arrayBuffer())})
    }
    return route.fulfill({status:404,body:''})
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(7500)
  async function push(){
    await page.waitForFunction(()=>typeof window.pushBoard==='function')
    await page.evaluate(data=>window.pushBoard(data),store.payload())
  }
  async function load(){
    await page.goto(origin+(remote?'/orbit/app':'/'))
    if(!remote)await push()
    await page.locator('.step-body[title="Track geometry"]').waitFor()
    await page.locator('.react-flow__edge-path').first().waitFor()
  }
  await load()
  return {page,context,errors,store,load,push}
}

async function menu(page,target){
  const area=page.locator('.orbit-map')
  if(target==='task')await page.locator('.step-body[title="Track geometry"]').click({button:'right'})
  else if(target==='hub')await page.locator('.react-flow__node-hub').click({button:'right'})
  else if(target==='keyboard')await page.locator('.step-body[title="Lighting and effects"]').press('Shift+F10')
  else {
    const point=await area.evaluate((el,target)=>{
      const r=el.getBoundingClientRect()
      if(target==='edge'){
        for(const path of el.querySelectorAll('.react-flow__edge-path')){
          const edge=path.closest('.react-flow__edge')
          if(!edge.dataset.id.includes('Track')||edge.dataset.id.includes('coordinator'))continue
          for(const ratio of [.55,.35,.7]){
            const p=path.getPointAtLength(path.getTotalLength()*ratio).matrixTransform(path.getScreenCTM())
            if(document.elementFromPoint(p.x,p.y)?.closest('.react-flow__edge')===edge)return [p.x,p.y]
          }
        }
      }else{
        for(let x=r.right-24;x>r.left;x-=25)for(let y=r.top+60;y<r.bottom;y+=30){
          if(document.elementFromPoint(x,y)?.matches('.react-flow__pane'))return [x,y]
        }
      }
    },target)
    assert(point,'No visible '+target+' target')
    await page.mouse.click(...point,{button:'right'})
  }
  await page.getByRole('menuitem').first().waitFor()
}

async function verify(browser,remote){
 const {page,context,store,errors,load,push}=await setup(browser,remote)
 try{
  const area=page.locator('.orbit-map'),win=area.locator('[data-vdock-window]').last()
  const scope=win.getByLabel('Visualizer scope')
  const tab=name=>win.getByRole('tab',{name,exact:true})
  const press=label=>win.getByRole('button',{name:label,exact:true}).click()
  const close=async()=>{
    await press('Close visualizer')
    // Let the dock restore keyboard focus before opening the next context menu.
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  }
  const add=async target=>{
   const n=await area.locator('[data-vdock-window]').count()
   await menu(page,target)
   await page.getByRole('menuitem',{name:/Activity visualizer/i}).first().click()
   await area.locator('[data-vdock-window]').nth(n).waitFor()
   await win.locator('.vc-view-flow').waitFor()
  }
  const task=name=>area.locator('.step-body[title="'+name+'"]').locator('xpath=..')
  await page.waitForTimeout(500)
  assert.equal(await area.locator('.node-activity').count(),5)
  assert.equal(await task('Route layout').locator('.node-activity').getAttribute('data-frozen'),'true')
  assert.match(await task('Final integration').innerText(),/waiting/i)
  const trace=name=>task(name).locator('.node-activity').getAttribute('aria-label')
  if(!remote){
    const fixed=await trace('Route layout'),before=await trace('Track geometry')
    const board=store.db.boards[0]
    for(let i=0;i<5;i++)board.events.unshift({time:Date.now(),seq:800+i,run:'run-Track',task:'Track',type:'file',title:'Developer',msg:'Edited'})
    await push()
    await page.waitForFunction(old=>document.querySelector('[data-id="Track"] .node-activity')?.getAttribute('aria-label')!==old,before)
    assert.notEqual(await trace('Track geometry'),before)
    assert.equal(await trace('Route layout'),fixed)
    assert(await area.locator('.traveler').count()>0)
  }else assert.equal(await area.locator('.traveler').count(),0)
  for(const key of ['task','hub','edge','keyboard']){
    await add(key)
    const selection=await scope.inputValue()
    if(key==='edge')assert.equal(selection,'~')
    if(key==='keyboard'||key==='task')assert.notEqual(selection,'*')
    await close()
  }
  await add('canvas')
  assert.equal(await scope.inputValue(),'*')
  const checkBounds=async()=>{
    const [frame,pane,head]=await Promise.all([win.boundingBox(),area.boundingBox(),win.locator('.vdock-head').boundingBox()])
    assert(head.x>=0&&head.x+head.width<=page.viewportSize().width+2,'unreachable title bar')
    assert(frame.x>=pane.x-2&&frame.y>=pane.y-2&&frame.x+frame.width<=pane.x+pane.width+2&&frame.y+frame.height<=pane.y+pane.height+2,'window outside map')
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2))
  }
  await checkBounds()
  if(remote)await win.locator('.vc-still').waitFor()
  await win.locator('.vc-stage svg').first().waitFor()
  const original=await win.locator('.vc-inspect').innerText()
  await press('Next item')
  assert.notEqual(await win.locator('.vc-inspect').innerText(),original)
  await press('Previous item')
  await tab('Run timeline').click()
  await win.locator('.vc-view-timeline').waitFor()
  assert.match(await win.locator('.vc-stage').innerText(),/Developer|Track geometry/i)
  await tab('File activity').click()
  await win.locator('.vc-view-files').waitFor()
  if(remote){
    assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_WORKTREE|course\.ts/)
    assert.match(await win.innerText(),/This PC/i)
  }else{
    assert.match(await win.innerText(),/course\.ts/)
    assert.match(await win.innerText(),/shared|overlap|worktrees/i)
  }
  await scope.selectOption('Lights')
  await tab('Run timeline').click()
  assert.equal(await scope.inputValue(),'Lights')
  await scope.selectOption('*')
  await press('Expand window')
  await checkBounds()
  await press('Restore window')
  const mapTransform=()=>area.locator('.react-flow__viewport').evaluate(el=>el.style.transform)
  const previous=await mapTransform()
  const drag=async()=>{
    const head=await win.locator('.vdock-title').boundingBox()
    const x=head.x+10,y=head.y+10
    await page.mouse.move(x,y);await page.mouse.down()
    await page.mouse.move(x-100,y+15,{steps:10});await page.mouse.up()
  }
  const start=await win.boundingBox()
  await drag()
  const moved=await win.boundingBox()
  assert(moved.x<start.x-10,'title drag should move window')
  assert.equal(await mapTransform(),previous)
  await press('Pin window')
  await drag()
  assert.equal((await win.boundingBox()).x,moved.x)
  assert(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes(marker))
  await load()
  await win.locator('.vc-view-timeline').waitFor()
  assert.equal(await win.getByLabel('Pin window').getAttribute('aria-pressed'),'true')
  assert(Math.abs((await win.boundingBox()).x-moved.x)<2)
  await press('Pin window')
  await add('canvas')
  assert.equal(await area.locator('[data-vdock-window]').count(),2)
  await close()
  for(const width of [1366,1024,930,770,360]){
    await page.setViewportSize({width,height:width===1366?768:842})
    await page.waitForTimeout(200)
    await checkBounds()
    for(const name of ['Thread flow','Run timeline','File activity']){
      await tab(name).click()
      assert.equal(await tab(name).getAttribute('aria-selected'),'true')
    }
  }
  await close()
  assert.equal(await area.locator('.node-activity').count(),5)
  assert.deepEqual(errors,[])
  console.log('PASS',remote?'Remote':'This PC','activity, scopes, motion, three charts, persistence, gestures and mobile bounds')
 }finally{await context.close()}
}

const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio']})
try{
  await verify(browser,false)
  await verify(browser,true)
}finally{await browser.close()}
