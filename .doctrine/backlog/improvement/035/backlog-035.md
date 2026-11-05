# IMP-035: SATAN polls for bridge replies by sleeping in its turn, which holds the replies back

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

## Report

SL-014 VH-1, 2026-11-05, conversation 1. SATAN posted to pi, then ran `sleep 45` and `sleep 60` in bash and re-posted "still waiting".

## Evidence

- pi answered 3 seconds after the post (`sent`, 21:47:53), and twice more after the re-post.
- All three sat as `queued` submissions (8077, 8086, 8087) while task 8083 stayed `waiting` on the sleep.
- Nothing was lost. A pi-started turn waits for SATAN's turn to end, so sleeping delays the reply it is waiting for, and each re-post starts another pi run.

## Proposal

`BRIDGE_ENVIRONMENT` says messages do not interrupt a turn, but not the consequence. Add: a reply reaches you only after your turn ends, so end the turn rather than wait inside it. The text is the operator's. SL-015's unread count touches the same text.
