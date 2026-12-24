import assert from 'node:assert/strict'
import test from 'node:test'
import {headerSwitcher, railTarget, rovingIndex, sectionFor, sections, tabStorageKey} from '../src/app/sections.ts'

test('each direct view maps to one section and survives a round trip', () => {
 const keys = new Set<string>()
 for (const section of sections) {
  for (const {view} of section.tabs) {
   assert(!keys.has(view))
   keys.add(view)
   assert.equal(sectionFor(view), section)
   assert.equal(railTarget(section, view, 0), view)
  }
 }
 assert.equal(keys.size, 21)
 assert.equal(sectionFor('chat').key, 'mission')
 assert.equal(sectionFor('connections').key, 'settings')
 assert.equal(sectionFor('deployments').key, 'settings')
 assert.equal(sectionFor('backups').key, 'settings')
})

test('Scheduled sits beside the roadmap in Timeline', () => {
 assert.deepEqual(
  sectionFor('scheduled').tabs.map(tab => tab.label),
  ['Roadmap', 'Scheduled', 'Execution', 'History']
 )
})

test('only Review redirects to Attention with pending items', () => {
 const review = sectionFor('merged')
 assert.equal(railTarget(review, null, 0), 'review')
 assert.equal(railTarget(review, 'merged', 1), 'attention')
 assert.equal(railTarget(review, 'review', 2), 'attention')
 assert.equal(railTarget(sectionFor('tasks'), 'tasks', 1), 'tasks')
})

test('Map, Task Board and Chat use the header switcher; every other section keeps its tab row', () => {
 const mission = sectionFor('map')
 assert.equal(mission.key, 'mission')
 assert.equal(mission.label, 'Mission Control')
 assert.deepEqual(
  mission.tabs.map(tab => tab.view),
  ['map', 'tasks', 'chat']
 )
 assert.deepEqual(
  mission.tabs.map(tab => tab.label),
  ['Map', 'Task Board', 'Chat']
 )
 for (const view of ['map', 'tasks', 'chat']) assert.equal(headerSwitcher(sectionFor(view)), true)
 for (const section of sections.filter(section => section.key !== 'mission')) assert.equal(headerSwitcher(section), false, section.key)
 // The rail still restores the remembered Mission Control view, and every view stays reachable.
 for (const view of ['map', 'tasks', 'chat'] as const) assert.equal(railTarget(mission, view, 0), view)
 assert.equal(railTarget(mission, null, 3), 'map')
 assert.equal(tabStorageKey('a', mission), 'orbit.tab.mission.a')
})

test('header switcher keys wrap with Left and Right and jump with Home and End', () => {
 const count = sectionFor('chat').tabs.length
 assert.equal(count, 3)
 // Map -> Task Board -> Chat -> Map, and back.
 assert.equal(rovingIndex('ArrowRight', 0, count), 1)
 assert.equal(rovingIndex('ArrowRight', 1, count), 2)
 assert.equal(rovingIndex('ArrowRight', 2, count), 0)
 assert.equal(rovingIndex('ArrowLeft', 0, count), 2)
 assert.equal(rovingIndex('ArrowLeft', 2, count), 1)
 assert.equal(rovingIndex('Home', 2, count), 0)
 assert.equal(rovingIndex('End', 0, count), 2)
 for (const key of ['ArrowUp', 'ArrowDown', 'Enter', ' ', 'Tab', 'a']) assert.equal(rovingIndex(key, 1, count), null, key)
 assert.equal(rovingIndex('ArrowRight', 0, 0), null)
 // Sections with longer rows use the same keys.
 assert.equal(rovingIndex('End', 0, sectionFor('help').tabs.length), 5)
})

test('remembered tabs are scoped to board and section and reject stale views', () => {
 const project = sectionFor('files')
 assert.notEqual(tabStorageKey('a', project), tabStorageKey('b', project))
 assert.notEqual(tabStorageKey('a', project), tabStorageKey('a', sectionFor('history')))
 assert.equal(railTarget(project, 'history', 0), 'files')
 assert.equal(railTarget(project, 'retired', 0), 'files')
 assert.equal(railTarget(project, 'memory', 0), 'memory')
})
