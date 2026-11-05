# DEC-122: The daemon empties files/ at start; nothing else removes shared files

<!-- Knowledge record body — context, detail, links. The structured, queried
     fields live in the sister `record-NNN.toml`; this prose is free-form and is
     never structurally parsed (the storage rule). -->


Amended 2026-11-05 (RV-036 F-3, SL-014 reconcile): the choice said "removes and recreates". `clearSharedFiles` only removes; `writeSharedFile` creates the directory on the first share. The guarantee is unchanged: nothing survives a restart.
