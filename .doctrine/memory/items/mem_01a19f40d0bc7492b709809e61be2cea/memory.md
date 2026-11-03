Observed on SL-013's reconciliation audit (RV-033). Two `doctrine review raise`
invocations were issued in the same turn (independent of each other, so issued
concurrently). What happened:

- One call reported "Raised F-2" for finding A.
- One call failed with "RV-033: busy (another `review` invocation holds the lock);
  re-run".
- The surviving F-2 carried finding B's title and detail, not A's.

So the lock is per-invocation, not per-finding-number: both processes read the
ledger, both computed the next id as F-2, and B's write landed over A's. A's prose
was never stored. The subsequent `dispose --finding F-2` then wrote a response
for A against B's record, which is the worse half of the damage — a verified
finding whose title and response describe different things.

Repair that keeps the ledger honest, since `raise` owns title/detail and they are
immutable after the fact:

1. raise the lost finding again (fresh id, restating that the first attempt was
   overwritten);
2. dispose + verify it normally;
3. `reopen` the mis-titled record (verified → contested), `dispose` it with an
   honest response (contested → answered), then `withdraw` it (answered →
   withdrawn) with a note naming the duplicate and the race;
4. write a "Ledger correction" paragraph in the review's prose so a reader
   trusts F-3/F-14 rather than the withdrawn F-2.

Rule: `doctrine review` verbs are one writer per ledger. Batch them by looping
over them in a single shell invocation, never by issuing them in parallel tool
calls. The same holds for `backlog new` and any verb that allocates an id — the
`reopen`/`dispose`/`withdraw` sequence above only works one step at a time.
