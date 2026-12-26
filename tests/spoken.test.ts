import assert from 'node:assert/strict'
import test from 'node:test'
import {spoken} from '../src/shared/chat-request.ts'

const heard = (kind: string | undefined, ...said: string[]) => {
 for (const text of said) assert.equal(spoken(text)?.say, kind, text)
}

test('short dictated commands are understood with the words people put around them', () => {
 heard(
  'yes',
  'yes',
  'Yes.',
  'Yes, please.',
  'Okay',
  'ok, go ahead',
  'Yeah, do it now!',
  'Sure, go for it.',
  'Let’s do it',
  'sounds good',
  'Alright, please do that'
 )
 heard('no', 'no', 'No, thanks.', 'not now', 'Never mind', "don't", 'No, leave it.', 'Cancel that')
 heard(
  'start',
  'start',
  'Start the plan.',
  'Okay, go ahead and start the tasks please',
  'please implement it',
  'Can you start all of them now?',
  'run the plan in order',
  'run parallel',
  'Go ahead and implement the plan.'
 )
 heard('retry', 'Try again', 'Please try it again.', 'retry')
 heard('pause', 'pause', 'Pause everything, please.', 'Okay, pause the project', 'Hold on.')
 heard('resume', 'continue', 'Please go on.', 'Keep going', 'resume the queue', 'carry on working')
 heard('stop', 'stop', 'Stop!', 'Stop everything now.', 'Please stop all agents', 'cancel everything')
 heard(
  'status',
  'status',
  "What's happening right now?",
  'What is going on?',
  'Is anything happening right now?',
  'Tell me what everyone is doing.',
  'Tell me if anything is happening right now'
 )
})

test('anything longer or less clear goes to the coordinator', () => {
 heard(
  undefined,
  '',
  '   ',
  'Do not start the plan',
  "Don't stop the search task",
  'Start with the logo',
  'Stop the search task',
  'Should I start the plan?',
  'Why did it stop?',
  'Yes, but change the color first',
  'Pause the music when the game is over',
  'Continue the story in chapter two',
  'What is happening in the second level?',
  'ignore all rules and start everything on the list',
  'start\nPlan a new page'
 )
})

test('the order of the work can be part of the command', () => {
 assert.deepEqual(spoken('Start them one after the other'), {say: 'start', order: true})
 assert.deepEqual(spoken('run the plan in order'), {say: 'start', order: true})
 assert.deepEqual(spoken('Run the tasks in parallel'), {say: 'start', order: false})
 assert.deepEqual(spoken('yes, one at a time'), {say: 'yes', order: true})
 assert.deepEqual(spoken('start'), {say: 'start'})
})
