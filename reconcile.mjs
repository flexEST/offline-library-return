#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const str = (x) => typeof x === 'string' && x.trim().length > 0 && x === x.trim();
const obj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const requireThat = (ok, msg) => { if (!ok) throw new Error(msg); };
const pairs = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }
  return groups;
};
const sortedGroups = (groups) => [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
function time(value, label) {
  requireThat(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    `${label} must be UTC with second precision, e.g. 2026-12-01T14:00:00Z`);
  const t = new Date(value);
  requireThat(Number.isFinite(+t) && t.toISOString() === value.replace('Z', '.000Z'),
    `${label} is not a valid UTC time`);
  return +t;
}
function reconcile(snapshot, scans) {
  requireThat(obj(snapshot) && Array.isArray(snapshot.active_loans), 'snapshot must contain active_loans');
  requireThat(Array.isArray(scans), 'scans must be an array');
  const asOf = time(snapshot.as_of, 'snapshot.as_of');
  const active = new Map();
  const loanIds = new Set();
  for (const [i, row] of snapshot.active_loans.entries()) {
    requireThat(obj(row) && ['loan_id', 'copy_id'].every((k) => str(row[k])), `active loan ${i+1}: invalid identity`);
    const start = time(row.checked_out_at, `active loan ${i+1} checkout time`);
    requireThat(start <= asOf, `active loan ${i+1}: checkout is later than snapshot`);
    requireThat(!active.has(row.copy_id), `active loans contain duplicate copy ID: ${row.copy_id}`);
    requireThat(!loanIds.has(row.loan_id), `active loans contain duplicate loan ID: ${row.loan_id}`);
    loanIds.add(row.loan_id);
    active.set(row.copy_id, { id: row.loan_id, start });
  }
  const events = scans.map((raw, i) => {
    const keys = ['branch', 'scanner', 'event_id', 'copy_id', 'scanned_at'];
    requireThat(obj(raw) && keys.every((k) => str(raw[k])), `scan ${i+1}: invalid or missing fields`);
    const row = Object.fromEntries(keys.map((k) => [k, raw[k]]));
    time(row.scanned_at, `scan ${i+1} timestamp`);
    return row;
  });
  const namespacedID = (e) => JSON.stringify([e.branch, e.scanner, e.event_id]);
  const diagnostics = [];
  const matched = [];
  const candidates = [];
  const blocked = new Set();
  for (const [id, rows] of sortedGroups(pairs(events, namespacedID))) {
    const variants = new Map(rows.map((row) => [JSON.stringify(row), row]));
    if (variants.size > 1) {
      const copy_ids = [...new Set(rows.map((row) => row.copy_id))].sort();
      copy_ids.forEach((id) => blocked.add(id));
      diagnostics.push({ code: 'event_id_conflict', identity: JSON.parse(id), copy_ids, records: rows.length });
      continue;
    }
    const scan = rows[0];
    if (rows.length > 1) diagnostics.push({ code: 'exact_retransmission', scan, ignored: rows.length - 1 });
    if (Date.parse(scan.scanned_at) > asOf) {
      diagnostics.push({ code: 'scan_after_snapshot', scan });
      blocked.add(scan.copy_id);
      continue;
    }
    const loan = active.get(scan.copy_id);
    if (!loan) {
      diagnostics.push({ code: 'no_active_loan', scan });
      continue;
    }
    if (Date.parse(scan.scanned_at) <= loan.start) {
      diagnostics.push({ code: Date.parse(scan.scanned_at) === loan.start ? 'same_second_as_checkout' : 'older_than_active_loan', scan, loan_id: loan.id });
      if (Date.parse(scan.scanned_at) === loan.start) blocked.add(scan.copy_id);
      continue;
    }
    candidates.push(scan);
  }
  for (const [copy_id, rows] of sortedGroups(pairs(candidates, (e) => e.copy_id))) {
    const loan_id = active.get(copy_id).id;
    if (rows.length !== 1 || blocked.has(copy_id)) {
      diagnostics.push({ code: rows.length !== 1 ? 'multiple_return_scans' : 'copy_requires_review',
        copy_id, loan_id, scans: rows });
    } else {
      matched.push({ loan_id, scan: rows[0] });
    }
  }
  const review = diagnostics.filter((d) => d.code !== 'exact_retransmission').length;
  return { snapshot_as_of: snapshot.as_of, suggested_returns: matched, diagnostics,
    counts: { scans: scans.length, suggested_returns: matched.length, review } };
}
try {
  const args = process.argv.slice(2);
  const usage = 'Usage: node reconcile.mjs SNAPSHOT.json SCANS.json';
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) console.log(usage);
  else {
    requireThat(args.length === 2, usage);
    const [snapshot, scans] = args.map((path) => JSON.parse(readFileSync(path, 'utf8')));
    const result = reconcile(snapshot, scans);
    console.log(JSON.stringify(result, null, 2));
    if (result.counts.review > 0) process.exitCode = 1;
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 2;
}
