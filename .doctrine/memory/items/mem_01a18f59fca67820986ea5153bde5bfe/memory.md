`gnus-search-use-parsed-queries` defaults to nil (the operator's value too).
With it nil, a `message-id:x` or `subject:"y"` query is sent unparsed and the
IMAP engine prefixes `TEXT`, so it silently becomes a full-text search. A query
whose first word is a known IMAP key (`gnus-search-imap-search-keys`: `or`,
`header`, `subject`, …) is sent as is, whatever the setting.

From code, emit raw IMAP, e.g. `OR OR HEADER Message-ID "<a>" HEADER
Message-ID "<b>" HEADER Message-ID "<c>"` (n−1 leading ORs). Don't let-bind the
setting instead: nnselect reruns a stored query on rescan outside any binding.
Verified on Fastmail in SL-012 PHASE-01 (exact (group, uid) results).
