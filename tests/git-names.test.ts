import test from 'node:test'
import assert from 'node:assert/strict'
import {changedFiles, plainName} from '../engine/git/names.ts'

test('a name Git wrote in quotes reads as it is on disk', () => {
 assert.equal(plainName('src/app.ts'), 'src/app.ts')
 assert.equal(plainName('"gr\\303\\266\\303\\237e.txt"'), 'größe.txt')
 assert.equal(plainName('"tab\\there\\\\\\"x\\""'), 'tab\there\\"x"')
 // With core.quotePath off, Git quotes only what it must and leaves other letters as they are.
 assert.equal(plainName('"größe \\"neu\\".txt"'), 'größe "neu".txt')
 // One quote alone belongs to the name.
 assert.equal(plainName('"'), '"')
})

test('the files of a run are read one per line, and a run without any has none', () => {
 assert.deepEqual(changedFiles('a.ts\r\n"\\303\\244.ts"\n\n'), ['a.ts', 'ä.ts'])
 assert.deepEqual(changedFiles(''), [])
 assert.deepEqual(changedFiles(undefined), [])
})
