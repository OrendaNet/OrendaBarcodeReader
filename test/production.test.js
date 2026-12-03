'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Production, validateRules } = require('../production');
const catalog = { machines: [{ _id: 'm1' }, { _id: 'm2' }], products: [{ _id: 'p1' }], workers: [{ code: '1' }] };
const rules = [{ barcode: '004242100030', action: 'start', machineIds: ['m1', 'm2'], productId: 'p1', workerCode: '1' }, { barcode: '004236900028', action: 'stop', machineIds: ['m1', 'm2'] }];
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barcode-production-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], revoked = [];
  const client = { invokeApp: async (target, operation, params, delegation, context) => { calls.push({ target, operation, params, delegation, context }); return operation === 'production.catalog' ? catalog : { status: operation.endsWith('start') ? 'started' : 'stopped', message: 'Done' }; }, jobs: {
    grant: async () => ({ grantId: crypto.randomUUID(), delegation: 'private-test-grant', expiresAt: Date.now() + 86400000 }),
    renewSchedule: async () => ({ grantId: 'renewed', delegation: 'renewed-private', expiresAt: Date.now() + 86400000 }), revoke: async id => revoked.push(id)
  } };
  const filename = path.join(dir, 'production.json'); const production = new Production(client, filename);
  return { client, calls, revoked, filename, production };
}
test('rules preserve leading zeros and reject ambiguous or unauthorized mappings', () => {
  assert.equal(validateRules(rules, catalog)[0].barcode, '004242100030');
  for (const invalid of [[null], [...rules, rules[0]], [{ ...rules[0], machineIds: ['denied'] }], [{ ...rules[0], workerCode: 'unknown' }], [{ ...rules[0], barcode: 4242100030 }]]) assert.throws(() => validateRules(invalid, catalog));
});
test('saved rules survive restart, hide credentials, start and stop every selected machine', async t => {
  const f = fixture(t); await f.production.save({ revision: 0, enabled: true, rules }, 'ui-delegation');
  assert.ok(!JSON.stringify(f.production.state()).includes('private-test-grant'));
  const restored = new Production(f.client, f.filename);
  for (const barcode of rules.map(r => r.barcode)) {
    const scan = { id: crypto.randomUUID(), value: barcode }; await restored.scan(scan);
    assert.equal(scan.results.length, 2); assert.ok(scan.results.every(r => r.status === (barcode === rules[0].barcode ? 'started' : 'stopped')));
    const calls = f.calls.filter(c => c.params.eventId === scan.id); assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(c => c.context.machineIds), [['m1'], ['m2']]); assert.ok(calls.every(c => c.target === 'orenda-mes'));
  }
});
test('duplicates, unknown scans and overlapping scans never queue or replay production writes', async t => {
  const f = fixture(t); await f.production.save({ revision: 0, enabled: true, rules }, 'ui');
  let release; f.client.invokeApp = () => new Promise(resolve => { release = resolve; });
  const first = { id: crypto.randomUUID(), value: rules[0].barcode }; const pending = f.production.scan(first);
  const overlap = { id: crypto.randomUUID(), value: rules[1].barcode }; await f.production.scan(overlap); assert.match(overlap.outcome, /Busy/);
  release({ status: 'started' }); await new Promise(resolve => setImmediate(resolve)); release({ status: 'started' }); await pending;
  const duplicate = { value: first.value }; await f.production.scan(duplicate); assert.match(duplicate.outcome, /Duplicate/);
  const unknown = { value: 'unmapped' }; await f.production.scan(unknown); assert.equal(unknown.outcome, 'No production action');
});
test('partial failures remain visible and revoked recurring access stops writes after restart', async t => {
  const f = fixture(t); await f.production.save({ revision: 0, enabled: true, rules }, 'ui');
  f.client.invokeApp = async (_target, _operation, params) => { if (params.machineId === 'm2') throw Error('Machine access revoked'); return { status: 'started' }; };
  const scan = { id: crypto.randomUUID(), value: rules[0].barcode }; await f.production.scan(scan);
  assert.match(scan.outcome, /1 of 2/); assert.equal(scan.results[1].status, 'error');
  f.production.config.grant.expiresAt = Date.now() - 1; f.production.persist();
  f.client.jobs.renewSchedule = async () => { throw Error('Schedule grant was revoked'); };
  f.client.invokeApp = async () => { throw Error('Write must not be reached'); };
  const restored = new Production(f.client, f.filename); const blocked = { value: rules[1].barcode }; await restored.scan(blocked);
  assert.match(blocked.outcome, /revoked/); assert.equal(blocked.results.length, 0);
});
test('pause works offline, stale saves fail, and corrupt settings default to disabled', async t => {
  const f = fixture(t); await f.production.save({ revision: 0, enabled: true, rules }, 'ui');
  await assert.rejects(f.production.save({ revision: 0, enabled: false, rules }, 'ui'), /Settings changed/);
  f.client.invokeApp = async () => { throw Error('MES offline'); };
  await f.production.save({ revision: 1, enabled: false, rules: f.production.config.rules }, 'ui'); assert.equal(f.production.config.enabled, false); assert.equal(f.revoked.length, 1);
  fs.writeFileSync(f.filename, '{}'); const restored = new Production(f.client, f.filename); assert.equal(restored.config.enabled, false); assert.match(restored.error, /could not be read/);
});
test('a lost response is confirmed from the receipt without repeating a production write', async t => {
  const f = fixture(t); await f.production.save({ revision: 0, enabled: true, rules }, 'ui');
  let writes = 0, reads = 0;
  f.client.invokeApp = async (_target, operation) => {
    if (operation === 'production.status') { reads++; return { state: 'completed', result: { status: 'stopped', message: 'Production stopped' } }; }
    writes++; throw Error('Response timed out');
  };
  const scan = { id: crypto.randomUUID(), value: rules[1].barcode }; await f.production.scan(scan);
  assert.equal(writes, 2); assert.equal(reads, 2); assert.equal(scan.outcome, 'Production stopped');
  f.client.invokeApp = async (_target, operation) => { if (operation === 'production.status') return { state: 'unknown' }; writes++; throw Error('Response timed out'); };
  const unknown = { id: crypto.randomUUID(), value: rules[0].barcode }; await f.production.scan(unknown);
  assert.equal(writes, 4); assert.equal(unknown.results[0].status, 'error'); assert.match(unknown.results[0].message, /Check MES/);
});
