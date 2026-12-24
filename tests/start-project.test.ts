import assert from 'node:assert/strict'
import test from 'node:test'
import {startProject} from '../src/shared/start-project.ts'

const boards = ['Alpha', 'Beta', 'Gamma']

test('the project named in the address opens first', () => {
 assert.equal(startProject({url: 'Beta', stored: 'Gamma', remembered: 'Alpha', boards}), 'Beta')
})

test('without an address, the project this browser kept opens', () => {
 assert.equal(startProject({url: null, stored: 'Gamma', remembered: 'Beta', boards}), 'Gamma')
 assert.equal(startProject({url: '', stored: 'Gamma', remembered: 'Beta', boards}), 'Gamma')
})

test('a browser that kept nothing opens the project the engine remembers', () => {
 assert.equal(startProject({url: null, stored: null, remembered: 'Beta', boards}), 'Beta')
})

test('a project that is gone is passed over', () => {
 assert.equal(startProject({url: 'Gone', stored: 'Lost', remembered: 'Gamma', boards}), 'Gamma')
 assert.equal(startProject({url: 'Gone', stored: null, remembered: 'Lost', boards}), 'Alpha')
})

test('without any hint the first project opens, and without projects there is no name', () => {
 assert.equal(startProject({url: null, stored: null, remembered: null, boards}), 'Alpha')
 assert.equal(startProject({url: 'Alpha', stored: 'Alpha', remembered: 'Alpha', boards: []}), '')
})
