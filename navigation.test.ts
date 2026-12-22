import assert from 'node:assert/strict'
import test from 'node:test'
import {railTarget,sectionFor,sections,tabStorageKey} from './sections.ts'

test('each direct view maps to one section and survives a round trip',()=>{
  const keys=new Set<string>()
  for(const section of sections){
    for(const {view} of section.tabs){
      assert(!keys.has(view))
      keys.add(view)
      assert.equal(sectionFor(view),section)
      assert.equal(railTarget(section,view,0),view)
    }
  }
  assert.equal(keys.size,20)
  assert.equal(sectionFor('chat').key,'mission')
  assert.equal(sectionFor('connections').key,'settings')
  assert.equal(sectionFor('deployments').key,'settings')
  assert.equal(sectionFor('backups').key,'settings')
})

test('only Review redirects to Attention with pending items',()=>{
  const review=sectionFor('merged')
  assert.equal(railTarget(review,null,0),'review')
  assert.equal(railTarget(review,'merged',1),'attention')
  assert.equal(railTarget(review,'review',2),'attention')
  assert.equal(railTarget(sectionFor('tasks'),'tasks',1),'tasks')
})

test('remembered tabs are scoped to board and section and reject stale views',()=>{
  const project=sectionFor('files')
  assert.notEqual(tabStorageKey('a',project),tabStorageKey('b',project))
  assert.notEqual(tabStorageKey('a',project),tabStorageKey('a',sectionFor('history')))
  assert.equal(railTarget(project,'history',0),'files')
  assert.equal(railTarget(project,'retired',0),'files')
  assert.equal(railTarget(project,'memory',0),'memory')
})
