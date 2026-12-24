import assert from 'node:assert/strict'
import test from 'node:test'
import {headerSwitcher, railTarget, remembersTab, rovingIndex, sectionFor, sections, tabStorageKey, type View} from '../src/app/sections.ts'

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

test('five sections, with everything about the project in one of them', () => {
 assert.deepEqual(
  sections.map(section => section.key),
  ['mission', 'project', 'agents', 'timeline', 'settings']
 )
 const project = sectionFor('files')
 assert.equal(project.label, 'Project')
 assert.deepEqual(
  project.tabs.map(tab => [tab.view, tab.label]),
  [
   ['attention', 'Attention'],
   ['review', 'Changes'],
   ['merged', 'Merged'],
   ['files', 'Files'],
   ['resources', 'Resources'],
   ['memory', 'Memory']
  ]
 )
 for (const view of ['attention', 'review', 'merged', 'files', 'resources', 'memory']) assert.equal(sectionFor(view).key, 'project', view)
})

test('only Project opens on Attention while something is pending', () => {
 const project = sectionFor('attention')
 assert.equal(railTarget(project, null, 2), 'attention')
 assert.equal(railTarget(project, 'memory', 1), 'attention')
 assert.equal(railTarget(project, null, 0), 'files')
 assert.equal(railTarget(project, 'merged', 0), 'merged')
 assert.equal(railTarget(sectionFor('tasks'), 'tasks', 1), 'tasks')
})

test('a visit to Attention keeps the tab to go back to', () => {
 const project = sectionFor('files')
 let remembered: string | null = null
 const open = (view: View) => {
  if (remembersTab(view)) remembered = view
 }
 open('memory')
 // Something waits, so the icon opens Attention. Once nothing waits, it opens Memory again and not an empty list.
 open(railTarget(project, remembered, 1))
 assert.equal(railTarget(project, remembered, 0), 'memory')
 for (const {view} of sections.flatMap(section => [...section.tabs])) assert.equal(remembersTab(view), view !== 'attention', view)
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
