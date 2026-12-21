import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {migrate,models} from './core.ts'
import os from 'node:os'

export function openStore(base:string){
 // Hold the lock on a separate DB so the WAL remains readable for local diagnostics.
 const owner=new DatabaseSync('.state-orbit-owner.sqlite')
 try{owner.exec('BEGIN EXCLUSIVE')}catch{
  owner.close()
  throw Error('This ORBIT workspace already has an active server.')
 }
 const sql=new DatabaseSync('.state-orbit.sqlite')
 sql.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY,doc TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,board TEXT NOT NULL,doc TEXT NOT NULL); CREATE INDEX IF NOT EXISTS board_events ON events(board,seq)')
 const row:any=sql.prepare('SELECT doc FROM workspace WHERE id=1').get()
 const raw=row?JSON.parse(row.doc):fs.existsSync('.state.json')?JSON.parse(fs.readFileSync('.state.json','utf8')):null
 const db=migrate(raw,base)
 const insert=sql.prepare('INSERT INTO events(board,doc) VALUES(?,?)')
 const save=sql.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)')
 const listeners=new Set<()=>void>()
 const choices=models()
 const cpus=()=>os.cpus().reduce((a,c)=>({idle:a.idle+c.times.idle,total:a.total+Object.values(c.times).reduce((n,t)=>n+t,0)}),{idle:0,total:0})
 let prior=cpus(),cpu=0,timer:any=null
 function flush(){
  if(timer)clearTimeout(timer)
  timer=null
  save.run(JSON.stringify({...db,boards:db.boards.map(b=>({...b,events:[]}))}))
  for(const send of listeners)send()
 }
 function history(b:any,before=Number.MAX_SAFE_INTEGER,count=250){
  return sql.prepare('SELECT seq,doc FROM events WHERE board=? AND seq<? ORDER BY seq DESC LIMIT ?').all(b.name,before,count).map((row:any)=>({...JSON.parse(row.doc),seq:row.seq}))
 }
 function log(b:any,title:string,msg:string,r?:any,type='info',task?:string){
  const ev:any={time:Date.now(),title,msg:String(msg).slice(-6000),task:task||r?.task,run:r?.id,type}
  if(['state','task','queue','merge'].includes(type))ev.frame=b.tasks.map(t=>[t.id,t.title,t.status,t.depends])
  ev.seq=Number(insert.run(b.name,JSON.stringify(ev)).lastInsertRowid)
  const {frame,...compact}=ev
  b.events.unshift(compact);b.events.length=Math.min(300,b.events.length)
  if(['state','merge','task','queue'].includes(type))flush()
  else if(!timer)timer=setTimeout(flush,150)
 }
 for(const b of db.boards){
  if(!row)for(const e of [...b.events].reverse())insert.run(b.name,JSON.stringify(e))
  b.events=history(b,undefined,300).map(({frame,...e}:any)=>e)
 }
 flush()
 function payload(){
  // Long evidence is fetched per run. Keep broadcasts bounded as histories grow.
  const boards=db.boards.map(b=>({...b,events:b.events.slice(0,100),runs:b.runs.map(({checkOutput,result,action,diffText,report,message,setupLog,...r})=>({...r,action:action?.slice(-500),result:result?.slice(0,600)}))}))
  return JSON.stringify({...db,boards,models:choices,resources:{cpu,ram:os.totalmem()-os.freemem(),total:os.totalmem(),rss:process.memoryUsage().rss,at:Date.now()}})
 }
 const tick=setInterval(()=>{
  const now=cpus()
  cpu=Math.max(0,Math.round(100*(1-(now.idle-prior.idle)/Math.max(1,now.total-prior.total))))
  prior=now
  if(listeners.size)for(const fn of listeners)fn()
 },4000)
 tick.unref()
 return {db,choices,log,listeners,flush,history,payload,close(){clearInterval(tick);flush();sql.close();owner.close()}}
}
