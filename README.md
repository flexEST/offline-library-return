# Offline Library Return

Reconcile book return scans collected offline across branches against a checkout snapshot. Accept exact scanner retransmissions, identify scans that could close the wrong checkout, and flag books scanned at two desks instead of picking a branch by guesswork. The report is advisory and never edits a circulation database.

## Try it

Node.js 20+; no dependencies or network needed.

```sh
node reconcile.mjs examples/snapshot.json examples/scans.json
node --test
```

The sample yields one suggested return, ignores a retransmission, and flags an old scan and a copy scanned at both branches. The demo exits 1 because those cases need review.

**Inputs:** the first JSON file is `{"as_of":"…","active_loans":[…]}`; each loan has `loan_id`, `copy_id`, and `checked_out_at`. The second file is a JSON array of scans with `branch`, `scanner`, `event_id`, `copy_id`, and `scanned_at`. Timestamps require UTC with second precision (`2026-12-01T14:00:00Z`). IDs, branch and scanner names are nonblank strings without surrounding spaces. An event ID is scoped to a branch and scanner. Reader identity is not needed: any extra fields are ignored.

**Rules:** suggest a return only when exactly one candidate scan is after its active checkout and at or before the snapshot cutoff, with no unresolved conflict for that copy. A scan earlier than the active checkout cannot close the newer loan. Same-second checkout/return cannot be ordered reliably. Scans later than the snapshot need fresher data. IDs repeated with different contents quarantine every referenced copy. Missing active loans get flagged, not labeled returned, because the snapshot cannot distinguish earlier returns, mistyped barcodes, and uncatalogued copies. `counts.review` counts diagnostic entries (one incident can produce multiple entries), not unique copies.

**Exit codes:** 0 means no review flags, 1 means JSON report with one or more review flags, and 2 means malformed input or incorrect usage. Exact identical retransmissions are informational only. Before posting suggested returns in another system, confirm the same loan still is active and the scan clock and snapshot are trustworthy; this CLI does not apply returns or guarantee that an old snapshot is current.

MIT.
