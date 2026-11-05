# IDE-013: Bound a bridge exchange in both directions, with an operator stop that does not refill the budget

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Fix D from ISS-012. Operator, 2026-11-05: can wait, a maybe. "I can hit ESC to stop pi. Stopping satan .. we'll see."

DEC-070 bounds bridge-started SATAN turns only: SATAN's posts and pi's runs are uncounted, and any operator input refills the budget, including input meant to stop the exchange. Revisit if ISS-012's batch delivery and SATAN's prompt text do not settle the pairing. Overlaps IDE-009 (autonomy modes) and IDE-010 (ending a pairing from the attach side).
