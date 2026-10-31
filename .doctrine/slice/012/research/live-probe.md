# SL-012 PHASE-01: live probe in the operator's Gnus

Run 2026-10-31 11:13–11:17 (+11:00), Emacs 31.1 / Gnus 31.1, nnimap server
`fastmail` (imap.fastmail.com). The agent ran the probe script
(`.doctrine/state/slice/012/live-probe.el`, gitignored, not shipped) through
`emacsclient` in the operator's running Emacs, after the operator started Gnus
and sent a test message with subject `malebolge probe`. Evidence: the probe's
own log (`*mp-probe*`) and `nnimap-record-commands` (`*imap log*`), excerpted
below. Server writes: two moves and flag changes on the test message only; it
ended in INBOX, unflagged, unread. Probe hooks and advice removed afterwards.

| # | question (design sec-11) | answer | consequence |
|---|---|---|---|
| 1 | multi-way Message-ID search scoped to several groups returns exactly the expected (group, uid) set | **yes**, in two forms; the design's form needs a setting the operator does not have | `malebolge-mail--query` emits the raw IMAP form |
| 2 | `B m` from an nnselect summary UID-MOVEs to a folder and back | **yes** | none |
| 3 | a child of the inbox is `INBOX/<name>` over IMAP | **yes** | none; `imapPathOf` as designed |
| 4 | the `nnselect-push-info` let-binding is in effect when `gnus-after-set-mark-hook` runs on `q` | **the hook cannot be used** (Gnus bug); the binding is in effect at `gnus-request-set-mark` | mark capture is `:after` advice on `gnus-request-set-mark`, not the hook |
| 5 | `gnus-activate-group` returns nil for a missing group | **yes** | none |

## 1. Multi-way Message-ID search

Ids: two INBOX messages from screwtape, and the test message while it sat in
Archive. Scope: `INBOX`, `INBOX/family`, `Archive`.

- **(a) design form**, `message-id:A or message-id:B or message-id:C`. The
  operator's `gnus-search-use-parsed-queries` is nil (the Gnus default). With
  it nil, gnus-search sends the string unparsed and the IMAP engine prefixes
  `TEXT` (`gnus-search.el` ~:1120-1128); seen directly when a `subject:"…"`
  query went out as `UID SEARCH TEXT subject:"malebolge probe"`. With the
  variable let-bound to t (as `gnus-refer-thread` does, `gnus-search.el`
  ~:2205) it parses to nested `OR HEADER Message-ID …` and returns:
  `INBOX 3746`, `INBOX 3745`, `Archive 23244`, which is the expected set.
- **(b) raw IMAP form**, `OR OR HEADER Message-ID "<A>" HEADER Message-ID
  "<B>" HEADER Message-ID "<C>"`. A query starting with a known IMAP key
  (`or`, `header`: `gnus-search-imap-search-keys`) is sent as is, whatever the
  setting. Same three results, per group:

  ```
  UID SEARCH OR OR HEADER Message-ID "<0102…@eu-west-1.amazonses.com>" HEADER Message-ID "<6ae5…@m.ghost.io>" HEADER Message-ID "<5a8f…@app.fastmail.com>"
  ```

**Consequence.** `malebolge-mail--query` builds form (b). A let-binding of
`gnus-search-use-parsed-queries` would cover the open, but nnselect reruns the
stored query on a rescan (`nnselect-generate-artlist`) outside any binding,
where form (a) would silently become a `TEXT` search. Form (b) depends on no
setting. Its safety rests on the same rule as before: every Message-ID passed
`messageIdUsable` / `malebolge-mail--message-id-p` (no whitespace, `"`, `\`,
`<`, `>`), and the function adds the angle brackets. Signature unchanged.
The operator need not enable parsed queries.

## 2. Move from an nnselect summary

```
row 2: probe Message-ID 5a8ff68b-…@app.fastmail.com; real group nnimap+fastmail:INBOX uid 3747
move hook: action=move id=<5a8ff68b-…> from=nnselect:mp-move-111531 to=nnimap+fastmail:Archive
UID STORE 3747 -FLAGS.SILENT (\Flagged \Answered gnus-expire …)     ; gnus-preserve-marks
UID MOVE 3747 "Archive"
EXPUNGE
```

And back: `UID MOVE 23244 "INBOX"`. Confirms sec-7's move and two sec-8
details: the move hook's `from` is the nnselect group name (so `from` comes
from the staged table, as designed), and a move first pushes the article's
mark state as `-FLAGS` outside any push binding (sec-8's "not logged").

Observed, stock Gnus, not this slice's: nnimap follows `UID MOVE` with a
plain `EXPUNGE` of the source mailbox, and the summary exit pushes `+FLAGS
(\Seen)` to the moved article's old UID (gone, so a no-op).

## 3. Inbox children

```
gnus-activate-group nnimap+fastmail:INBOX/family  -> (1 . 6)    ; EXAMINE "INBOX/family" (QRESYNC …)
gnus-activate-group nnimap+fastmail:INBOX/reading -> (1 . 0)
gnus-activate-group nnimap+fastmail:Archive/2026  -> (1 . 1)
gnus-activate-group nnimap+fastmail:family        -> nil
```

screwtape lists `family` and `reading` with parent `Inbox` (role inbox), so
`Inbox › family` is `INBOX/family`. Gnus already tracks it under that name
(QRESYNC state). `Inbox/family` also activates (`SELECT "Inbox/family"`,
`(1 . 0)`): Fastmail matches the INBOX prefix case-insensitively, as IMAP
allows. Irrelevant here: `imapPathOf` always spells it `INBOX`.

## 4. Mark capture on `q`

First attempt, with a function on `gnus-after-set-mark-hook`: the push sent
`UID STORE 3748 +FLAGS.SILENT (\Flagged \Seen)`, then the summary exit
failed with `(wrong-type-argument symbolp (mp-set-mark-hook))` and left the
summary open. Cause: `gnus-request-set-mark` calls
`(gnus-run-hook-with-args gnus-after-set-mark-hook group action)`
(`gnus-int.el:580`), passing the hook's value; `gnus-run-hook-with-args`
applies `run-hook-with-args`, which needs the symbol (`gnus-util.el:920`).
Any non-nil value of the hook therefore breaks every mark push in Gnus 31.1.

Second attempt, `:after` advice on `gnus-request-set-mark` (same `group
action` arguments, called once per push after the backend call), with
`:around` advice on `nnselect-push-info` binding the stand-in for
`malebolge-mail--pushing`. Clearing the tick, then `q`:

```
set-mark: group=nnimap+fastmail:INBOX action=(((3748) del (tick))) mp-pushing="nnselect:mp-mark-111711"
set-mark: group=nnimap+fastmail:INBOX action=(((3748) del (read))) mp-pushing="nnselect:mp-mark-111711"
UID STORE 3748 -FLAGS.SILENT (\Flagged)
UID STORE 3748 -FLAGS.SILENT (\Seen)
```

The binding is in effect; the deltas carry the real group and UID; the
companion `del read` on an unflag arrives as its own call (sec-8's companion
rule). Ticking pushed `+FLAGS (\Flagged \Seen)` in one STORE (sec-7: "Gnus
pushes read too").

**Consequence.** PHASE-06's mark capture is `:after` advice on
`gnus-request-set-mark`, logging only while `malebolge-mail--pushing` is
bound, with the same per-UID add/del mapping. The advice must never signal:
an error there would abort the operator's push as the hook did. Design sec-8
names the hook; reconcile corrects it. Upstream Gnus bug worth reporting.

## 5. Missing group

`gnus-activate-group nnimap+fastmail:malebolge-probe-no-such-group -> nil`
(`SELECT` failed). `malebolge-mail-move` step 2 as designed.
