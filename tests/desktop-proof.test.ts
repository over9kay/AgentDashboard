import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTickets } from '../engine/system/desktop-proof.mjs';
import { remoteRequest } from '../integrations/remote/remote-bridge.mjs';

test('only the paired instance can exchange a new challenge for a bound grant',async()=>{
  const instance=()=>({desktop:{challenges:createTickets(),grants:createTickets()}})
  const a=instance(),b=instance()
  const challenge=a.desktop.challenges.issue()
  const request={op:'desktop',challenge}
  assert.deepEqual(await remoteRequest(b,{},request),{error:'declined'})
  const {grant}=await remoteRequest(a,{},request)
  assert.deepEqual(await remoteRequest(a,{},request),{error:'declined'})
  assert.equal(b.desktop.grants.consume(grant,challenge),false)
  assert.equal(a.desktop.grants.consume(grant,'wrong'),false)
  assert.equal(a.desktop.grants.consume(grant,challenge),true)
  assert.equal(a.desktop.grants.consume(grant,challenge),false)
})

const fakeClock = (t = 1_700_000_000_000) => ({ now: () => t, tick: (ms: number) => { t += ms; } });

test('issue: 256-bit base64url tokens; now must be a function', () => {
  const tok = createTickets().issue();
  assert.match(tok, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(tok, 'base64url').length, 32);
  assert.throws(() => createTickets({ now: 1 as any }), TypeError);
});

test('replay: a ticket is accepted exactly once', () => {
  const tickets = createTickets();
  const tok = tickets.issue();
  assert.equal(tickets.consume(tok), true);
  assert.equal(tickets.consume(tok), false);
});

test('malformed or unknown input is rejected and does not burn the live ticket', () => {
  const tickets = createTickets();
  const tok = tickets.issue();
  const bad: unknown[] = [
    undefined, null, 0, {}, [tok], new String(tok), Buffer.from(tok), { toString: () => tok },
    '', tok.slice(1), tok + 'A', tok + '=', tok.slice(1) + '\n', ' ' + tok.slice(1),
    tok.slice(0, -1) + '+', tok.slice(0, -1) + '/', 'A'.repeat(43), createTickets().issue(),
  ];
  for (const v of bad) assert.equal(tickets.consume(v), false);
  assert.equal(tickets.consume(tok), true);
});

test('expiry: valid for [issue, issue + 30s); fails closed if the clock goes back', () => {
  const clock = fakeClock();
  const tickets = createTickets({ now: clock.now });
  const a = tickets.issue();
  const b = tickets.issue();
  clock.tick(29_999);
  assert.equal(tickets.consume(a), true);
  clock.tick(1);
  assert.equal(tickets.consume(b), false);
  const c = tickets.issue();
  clock.tick(-1);
  assert.equal(tickets.consume(c), false);
  assert.equal(tickets.consume(b), false); // the stale attempt burned it
});

test('capacity: at most 128 live tickets, oldest evicted first', () => {
  const tickets = createTickets();
  const toks = Array.from({ length: 129 }, () => tickets.issue());
  assert.equal(new Set(toks).size, 129);
  assert.equal(tickets.consume(toks[0]), false); // evicted by the 129th
  for (const tok of toks.slice(1)) assert.equal(tickets.consume(tok), true);

  const live = Array.from({ length: 128 }, () => tickets.issue());
  assert.equal(tickets.consume(live[127]), true); // consuming frees a slot...
  tickets.issue();
  assert.equal(tickets.consume(live[0]), true); // ...so nothing live was evicted
});
