import assert from 'node:assert/strict'
import test from 'node:test'
import type {PicturePair} from '../engine/verification/picture-store.ts'
import {captionOf, inOrder, pictureUrl, tagOf, viewsNote} from '../src/features/review/picture-view.ts'

const pair = (page: string, more: Partial<PicturePair> = {}): PicturePair => ({
 page,
 width: 390,
 scheme: 'light',
 before: 'before-0.jpg',
 after: 'after-0.jpg',
 changed: false,
 ...more
})
const same = pair('/same')
const changed = pair('/changed', {changed: true})
const moving = pair('/game', {changed: true, moving: true})
const fresh = pair('/new', {before: undefined, changed: true, error: 'Before: The page answered 404.'})
const none = pair('/lost', {before: undefined, after: undefined, error: 'The page did not load.'})

test('a caption names the page, its width and the time of day', () => {
 assert.equal(captionOf(pair('/about.html')), '/about.html · 390 px · day')
 assert.equal(captionOf(pair('/', {width: 1280, scheme: 'dark'})), '/ · 1280 px · night')
})

test('a new attempt gets new addresses, so no browser shows the pictures of the last one', () => {
 const address = (candidate?: string) => pictureUrl({id: 'run', candidate}, 'after-0.jpg')
 assert.ok(address().startsWith('/pictures/run/after-0.jpg'))
 assert.notEqual(address('a'.repeat(40)), address('b'.repeat(40)))
})

test('a pair with a missing picture is not called changed or the same', () => {
 assert.deepEqual([changed, same, moving, fresh, none].map(tagOf), ['Changed', 'Same', 'Moves by itself', 'Not compared', 'Not compared'])
})

test('what changed comes first and what stayed the same last', () => {
 const pairs = [same, none, moving, changed, pair('/same 2'), fresh]
 assert.deepEqual(
  inOrder(pairs).map(({page}) => page),
  ['/changed', '/lost', '/new', '/game', '/same', '/same 2']
 )
 assert.equal(pairs[0], same)
})

test('the note counts only what was compared', () => {
 const notes: [PicturePair[], string][] = [
  [[changed, changed, same], '2 of 3 views changed.'],
  [[changed, moving, fresh], '1 of 3 views changed.'],
  [[changed], 'This view changed.'],
  [[changed, changed], 'Both views changed.'],
  [[changed, changed, changed], 'All 3 views changed.'],
  [[same], 'Nothing changed in this view.'],
  [[same, same], 'Nothing changed in these views.'],
  [[same, moving, none], 'Nothing changed in 1 of 3 views.'],
  [[moving, none], 'These pages move by themselves, so their pictures always differ.'],
  [[fresh, none], 'These views could not be compared.']
 ]
 for (const [pairs, note] of notes) assert.equal(viewsNote(pairs), note)
})
