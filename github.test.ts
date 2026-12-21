import {test} from 'node:test'
import assert from 'node:assert/strict'
import {githubStatus} from './github.ts'

const repo='https://github.com/orbit-fixture/demo'
const origin=async()=>repo

test('no CLI calls for missing, undetected or changed origins',async()=>{
  let calls=0
  const cli=async()=>{calls++;return '[]'}
  await assert.rejects(githubStatus('.',repo,{origin:async()=>'',cli}),/No GitHub origin/)
  await assert.rejects(githubStatus('.','',{origin,cli}),/Detect/)
  await assert.rejects(githubStatus('.',repo+'-other',{origin,cli}),/Detect/)
  assert.equal(calls,0)
})

test('one read-only query returns bounded pull requests, CI and review decisions',async()=>{
  const fixture=[
    {number:3,title:'Mixed checks',reviewDecision:'CHANGES_REQUESTED',statusCheckRollup:[{status:'IN_PROGRESS'},{state:'FAILURE'}]},
    {number:4,title:'Ready',reviewDecision:'APPROVED',statusCheckRollup:[{state:'SUCCESS'},{conclusion:'SKIPPED'}]},
    {number:7,title:'WIP',isDraft:true,latestReviews:[{state:'APPROVED'}],statusCheckRollup:[{conclusion:'',status:'QUEUED'}]},
    {number:9,title:'Initial',url:'https://invalid.example/',author:{login:'sensitive'}}
  ]
  const requests:string[][]=[]
  const cli=async(args:string[])=>{requests.push(args);return JSON.stringify(fixture)}
  const data=await githubStatus('.',repo,{origin,cli})
  assert.equal(requests.length,1)
  assert.deepEqual(requests[0].slice(0,9),['pr','list','--repo','github.com/orbit-fixture/demo','--state','open','--limit','20','--json'])
  assert.equal(data.url,repo)
  assert.deepEqual(data.pulls.map(p=>[p.ci,p.review]),[
    ['Failed','Changes requested'],['Passed','Approved'],['Pending','1 approval'],['No checks','No reviews']
  ])
  assert.equal(data.pulls[2].draft,true)
  assert.doesNotMatch(JSON.stringify(data),/sensitive|invalid\.example/)
  const empty=await githubStatus('.',repo,{origin,cli:async()=> '[]'})
  assert.deepEqual(empty.pulls,[])
})

test('CLI failures are actionable without exposing diagnostics',async()=>{
  for(const [code,pattern] of [['ENOENT',/Install GitHub CLI/],['auth',/authentication/]] as const){
    const cli=async()=>{throw Object.assign(Error('sensitive output'),{code})}
    await assert.rejects(githubStatus('.',repo,{origin,cli}),e=>{
      assert.ok(e instanceof Error)
      assert.match(e.message,pattern)
      assert.doesNotMatch(e.message,/sensitive output/)
      return true
    })
  }
})
