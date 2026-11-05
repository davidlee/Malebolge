# DEC-090: The pi extension never hands pi a bridge message while pi is running; it buffers until agent_settled

<!-- Knowledge record body — context, detail, links. The structured, queried
     fields live in the sister `record-NNN.toml`; this prose is free-form and is
     never structurally parsed (the storage rule). -->

## Refinements

- Refined by DEC-124 (operator, 2026-11-05): a non-aborted settle flushes up to the last turn, and only that turn triggers; the first-turn flush is retained as a policy value.
