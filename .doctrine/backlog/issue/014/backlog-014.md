# ISS-014: bridge_post's unread count includes the turn pi is working on

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Low priority. Found in the SL-015 audit (RV-037 F-1).

`bridge_post`'s `<n> earlier unread` is the count of unacked outbox entries. A turn that starts a run stays unacked until the model's first reply ends, so the count can include the message pi is already working on. A long reply prolongs that.

Evidence, 2026-11-05 11:56: `sent #4, 1 earlier unread` at 11:56:11.127. That entry was #3, injected at 11:56:08.656; pi's reply ended at 11:56:11.163 (room `session.sqlite` entries 8203-8215, pi session jsonl).

Inferred, not probed: the entry is not on the branch when its own `message_end` fires, so `reportPersisted` (`pi-bridge/shell.ts:492`) first sees it at the next `message_end`.

The count errs high, never low, so SATAN waits rather than assuming. A fix would report persistence sooner, for instance at the first event after the entry lands. First probe when real pi writes the entry.

