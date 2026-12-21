// Build the actual ORBIT web client for Studio without publishing the local server,
// source maps, user data or any file supplied by the paired device.
import {build} from 'vite'
import {gzipSync} from 'node:zlib'
import {readFileSync,writeFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
const target=resolve(process.argv[2]||'../liquidbrain-start')
assert.equal(JSON.parse(readFileSync(join(target,'package.json'),'utf8')).name,'liquidbrain-start')
const result=await build({root:import.meta.dirname,mode:'studio',base:'/orbit/',logLevel:'error',publicDir:false,
 build:{write:false,sourcemap:false}})
const assets={}
let html
for(const file of result.output){
 if(file.fileName==='index.html'){html=String(file.source);continue}
 assert(/^assets\/[\w.-]+\.(js|css)$/.test(file.fileName),file.fileName)
 const bytes=file.type==='chunk'?file.code:file.source
 assets['/orbit/'+file.fileName]=gzipSync(bytes,{level:9}).toString('base64')
}
assert(html?.includes('src="/orbit/assets/'))
assert(Object.keys(assets).length>2)
const output='// Generated from AgentDashboard by node studio-build.mjs. No runtime data.\n'+
 'export const html = '+JSON.stringify(html)+';\nexport const assets = '+JSON.stringify(assets,null,2)+';\n'
writeFileSync(join(target,'orbit-bundle.js'),output)
console.log('Studio release built with',Object.keys(assets).length,'assets and',output.length,'bytes')
