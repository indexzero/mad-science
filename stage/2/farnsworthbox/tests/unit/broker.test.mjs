import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBroker } from '../../src/broker.js';
import { LIMITS } from '../../src/policy.js';

function fixture(options = {}) {
  const replies = [], outputs = [], failures = [];
  const broker = new CapabilityBroker({
    access: 'read-write', send: (reply) => replies.push(reply),
    emit: (text) => outputs.push(text), fatal: (error) => failures.push(error.message), ...options,
  });
  return { broker, replies, outputs, failures };
}
const call = (op, id, extra = {}) => ({ type: 'call', command: 1, id, op, ...extra });
const put = (id, value) => call('store.put', id, { value });
const activate = (broker) => { broker.activate(); broker.begin(1); };

test('preparing brokers refuse effects before activation', async () => {
  const f = fixture();
  await f.broker.receive(put(1, 'too early'));
  assert.equal(f.broker.state, 'revoked');
  assert.deepEqual(f.replies, []);
  assert.match(f.failures[0], /inactive/);
});

test('separate ports have separate stores, even with identical request IDs', async () => {
  const a = fixture(), b = fixture();
  activate(a.broker); activate(b.broker);
  await a.broker.receive(put(1, 'only A'));
  await b.broker.receive(call('store.get', 1));
  await a.broker.receive(call('store.get', 2));
  assert.equal(b.replies[0].value, undefined);
  assert.equal(a.replies[1].value, 'only A');
});

test('read-only writes return denial while reads and later commands remain available', async () => {
  const f = fixture({ access: 'read' });
  activate(f.broker);
  await f.broker.receive(put(1, 'forbidden'));
  assert.match(f.replies[0].error, /read-only/);
  await f.broker.receive(call('store.get', 2));
  assert.equal(f.replies[1].value, undefined);
  f.broker.complete(1);
  f.broker.begin(2);
  assert.equal(f.broker.state, 'active');
  assert.deepEqual(f.failures, []);
});

test('removal or declaration mutation during I/O cancels the queued write and reply', async () => {
  for (const revoke of [true, false]) {
    let release, live = true;
    const gate = new Promise((resolve) => { release = resolve; });
    const f = fixture({ wait: () => gate, isLive: () => live });
    activate(f.broker);
    const pending = f.broker.receive(put(1, 'late'));
    assert.equal(f.broker.pending, 1);
    if (revoke) f.broker.revoke();
    else live = false;
    release();
    await pending;
    assert.deepEqual(f.replies, []);
    assert.deepEqual(f.outputs, []);
    if (!revoke) {
      // Restore liveness only to inspect the store; production generations
      // never revive. This establishes that no delayed write was committed.
      live = true;
      await f.broker.receive(call('store.get', 2));
      assert.equal(f.replies[0].value, undefined);
    }
  }
});

test('forged identity, unknown operations, malformed IDs and replay revoke the broker', async () => {
  const invalid = [
    { ...put(1, 'x'), instance: 'other' },
    call('network.fetch', 1),
    call('store.get', 0), call('store.get', 2 ** 32),
    { ...call('store.get', 1), command: 2 },
    { ...call('store.get', 1), id: '1' },
    { ...call('store.get', 1), value: 'unexpected' },
  ];
  for (const message of invalid) {
    const f = fixture();
    activate(f.broker);
    await f.broker.receive(message);
    assert.equal(f.broker.state, 'revoked');
    assert.equal(f.replies.length, 0);
  }
  const f = fixture();
  activate(f.broker);
  await f.broker.receive(call('store.get', 1));
  await f.broker.receive(call('store.get', 1));
  assert.match(f.failures[0], /duplicate/);
});

test('UTF-8 store limits and output budgets are enforced independently of the Worker', async () => {
  const oversized = fixture();
  activate(oversized.broker);
  await oversized.broker.receive(put(1, '💡'.repeat(5_000)));
  assert.match(oversized.failures[0], /Text limit/);
  const f = fixture();
  activate(f.broker);
  for (let i = 0; i <= LIMITS.outputMessages; i++) {
    await f.broker.receive({ type: 'output', command: 1, text: 'line' });
  }
  assert.equal(f.outputs.length, LIMITS.outputMessages);
  assert.match(f.failures[0], /Output budget/);
  const bytes = fixture();
  activate(bytes.broker);
  for (let i = 0; i < 3; i++) await bytes.broker.receive({ type: 'output', command: 1, text: 'x'.repeat(16_384) });
  assert.equal(bytes.outputs.length, 2);
  assert.match(bytes.failures[0], /Output budget/);
});

test('pending and total call limits prevent queues from growing without bound', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture({ wait: () => gate });
  activate(f.broker);
  const pending = [];
  for (let i = 1; i <= LIMITS.pendingCalls + 1; i++) pending.push(f.broker.receive(call('store.get', i)));
  release();
  await Promise.all(pending);
  assert.deepEqual(f.replies, []);
  assert.match(f.failures[0], /Outstanding call budget/);
  const total = fixture();
  activate(total.broker);
  for (let i = 1; i <= LIMITS.callsPerCommand + 1; i++) await total.broker.receive(call('store.get', i));
  assert.equal(total.replies.length, LIMITS.callsPerCommand);
  assert.match(total.failures[0], /Outstanding call budget/);
});

test('a command cannot finish while broker effects are pending', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture({ wait: () => gate });
  activate(f.broker);
  const pending = f.broker.receive(call('store.get', 1));
  assert.throws(() => f.broker.complete(1), /outstanding calls/);
  release();
  await pending;
  f.broker.complete(1);
});
