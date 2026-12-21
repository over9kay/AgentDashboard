import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {WebSocketServer} from 'ws'
import {openStore} from './store.ts'
import {controller} from './control.ts'
import {startRemote} from './remote-bridge.mjs'
import {startLocalSync} from './sync.ts'

process.chdir(import.meta.dirname)
const port=Number(process.env.ORBIT_PORT||4782)
const host='127.0.0.1:'+port
const same=req=>req.headers.host===host&&req.headers.origin==='http://'+host
const sockets=new WebSocketServer({noServer:true,maxPayload:128000})
let store,engine,stopSync,remote
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' ws://"+host+"; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
 try{
  if(req.headers.host!==host||!engine)throw Error('Use http://'+host)
  if(req.method==='GET'&&req.url==='/health'){
   res.setHeader('Content-Type','application/json')
   return res.end(JSON.stringify({version:3,active:engine.active.size,imports:engine.imports.size,verifications:engine.verifications.size,pid:process.pid,remote:remote?.online()??false}))
  }
  if(req.method==='GET'&&req.url==='/events'){
   res.writeHead(200,{'Content-Type':'text/event-stream','Cross-Origin-Resource-Policy':'same-origin'})
   const send=()=>{if(res.writableLength<1000000)res.write('data: '+store.payload()+'\n\n')}
   store.listeners.add(send);res.on('close',()=>store.listeners.delete(send));send()
   return
  }
  if(req.method==='POST'&&req.url==='/api'&&same(req)&&req.headers['content-type']==='application/json'){
   let body='';req.setEncoding('utf8')
   for await(const part of req){body+=part;if(body.length>128000)throw Error('Request too large')}
   const result=await engine.handle(JSON.parse(body))
   res.setHeader('Content-Type','application/json')
   return res.end(JSON.stringify(result))
  }
  const route=req.url.split('?')[0]
  if(req.method!=='GET'||!(route==='/'||/^\/assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(route)))throw Error('Unknown route')
  const file=path.join('dist',route==='/'?'index.html':route)
  const data=await fs.promises.readFile(file)
  res.setHeader('Content-Type',({'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml'})[path.extname(file)])
  res.end(data)
 }catch(e){if(!res.headersSent)res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}))}
})
server.on('upgrade',(req,socket,head)=>{
 if(!same(req)||req.url!=='/control')return socket.destroy()
 sockets.handleUpgrade(req,socket,head,ws=>{
  ws.on('error',()=>ws.close())
  ws.on('message',async data=>{
   let key
   try{
    const msg=JSON.parse(data.toString());key=msg.key
    if(!['steer','stop','permit'].includes(msg.request?.op))throw Error('Unknown control')
    const result=await engine.handle(msg.request)
    ws.send(JSON.stringify({key,result}))
   }catch(e){ws.send(JSON.stringify({key,error:e.message}))}
  })
 })
})
server.listen(port,'127.0.0.1',()=>{
 store=openStore(import.meta.dirname)
 stopSync=startLocalSync(store)
 engine=controller(store)
 if(port===4782&&process.cwd().toLowerCase()==='c:\\aiprojects\\agentdashboard')remote=startRemote(store,engine)
 console.log('http://'+host)
})
async function shutdown(){
 server.close()
 remote?.stop()
 stopSync?.()
 engine?.shutdown()
 for(const ws of sockets.clients)ws.close()
 const deadline=Date.now()+12000
 while((engine?.active.size||engine?.imports.size||engine?.verifications.size)&&Date.now()<deadline)await new Promise(ok=>setTimeout(ok,150))
 store?.close()
 process.exit()
}
process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown)
