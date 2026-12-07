import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rooted = (p) => fileURLToPath(new URL(p, import.meta.url));
const snapshot = rooted('examples/snapshot.json');
const fixture = JSON.parse(readFileSync(rooted('examples/scans.json'), 'utf8'));
const scan = fixture[0];
const json = (t, data) => {
  const dir = mkdtempSync(join(tmpdir(), 'returns-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = join(dir, 'data.json');
  writeFileSync(p, JSON.stringify(data));
  return p;
};
function run(scansPath, activePath = snapshot) {
  return spawnSync(process.execPath, [rooted('reconcile.mjs'), activePath, scansPath], { encoding: 'utf8' });
}
test('demo reports one suggestion, one retransmission and two review issues', () => {
  const result = run(rooted('examples/scans.json'));
  assert.equal(result.status, 1);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.counts, { scans: 5, suggested_returns: 1, review: 2 });
  assert.deepEqual(data.diagnostics.map((x) => x.code),
    ['exact_retransmission', 'older_than_active_loan', 'multiple_return_scans']);
  assert.equal(data.suggested_returns[0].loan_id, 'L101');
});
test('exact retransmission alone is nonblocking', t => {
  const result = run(json(t, [scan, { ...scan, irrelevant: 'discarded' }]));
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  assert.equal(data.diagnostics[0].ignored, 1);
  assert.equal(data.counts.suggested_returns, 1);
  assert.doesNotMatch(result.stdout, /irrelevant|discarded/);
});
test('disagreeing IDs quarantine both referenced copies, including a separate legitimate candidate', t => {
  const conflicting = { ...scan, copy_id: 'C110' };
  const candidate = { ...scan, event_id: 'different' };
  const result = run(json(t, [scan, conflicting, candidate]));
  assert.equal(result.status, 1);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.diagnostics[0].copy_ids, ['C100', 'C110']);
  assert.equal(data.diagnostics[1].code, 'copy_requires_review');
  assert.equal(data.counts.suggested_returns, 0);
});
test('newer snapshot is required before suggesting a copy with a later scan', t => {
  const result = run(json(t, [scan, { ...scan, event_id: 'future', scanned_at: '2026-12-01T17:00:01Z' }]));
  const data = JSON.parse(result.stdout);
  assert.equal(result.status, 1);
  assert.deepEqual(data.diagnostics.map(x=>x.code), ['scan_after_snapshot', 'copy_requires_review']);
  assert.equal(data.suggested_returns.length, 0);
});
test('a scan exactly at checkout time needs review', t => {
  const result = run(json(t, [{ ...scan, scanned_at: '2026-11-25T13:40:00Z' }]));
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).diagnostics[0].code, 'same_second_as_checkout');
});
test('no active loan needs a review instead of guessing', t => {
  const result = run(json(t, [{ ...scan, copy_id: 'C000' }]));
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).diagnostics[0].code, 'no_active_loan');
});
test('branch upload order does not change the report', t => {
  assert.equal(run(json(t, fixture)).stdout, run(json(t, [...fixture].reverse())).stdout);
});
test('rejects rollover timestamps and outputs no partial JSON', t => {
  const result = run(json(t, [{ ...scan, scanned_at: '2026-11-31T14:00:00Z' }]));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not a valid UTC time/);
  assert.equal(result.stdout, '');
});
test('duplicate active loans for one copy invalidate the snapshot', t => {
  const active = JSON.parse(readFileSync(snapshot, 'utf8'));
  active.active_loans.push({ ...active.active_loans[0], loan_id: 'L999' });
  const result = run(json(t, []), json(t, active));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /duplicate copy ID/);
});
