`it.each(rows)` spreads each row's elements as the callback's positional
arguments. When the subject of a case *is* an array (an argv list, a set of
flags), writing the rows as bare arrays silently passes the wrong thing: a
one-element row hands the callback a string, an empty row hands it `undefined`.

Wrap each case: `it.each<[string[]]>([[[\u0022--help\u0022]], [[]]])("%j", (args) => ...)`,
with `[string[]]` as the row tuple type so TypeScript checks the shape. Symptom
seen in malebolge: `args.includes` threw on `undefined`, and string subjects did
substring matches that happened to pass for `--help` and fail for everything
else.

Related: when a stub macro binds its reply table under a generic name, a caller
variable of that name is captured — witness the ERT helper
`malebolge-test--with-client-choice` binding `answers` and feeding client argv
to a prompt. Bind stub state under a prefixed name of its own.