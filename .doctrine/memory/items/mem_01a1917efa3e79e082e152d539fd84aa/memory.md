Facts established by probing the sandbox (jailed pi, quotient jail, uid david):

**Filesystem persistence.** `/proc/mounts`: `/` and `/tmp` are tmpfs; `/home/david` and `/workspace/malebolge` are the persistent ext4 mount of /dev/nvme0n1p2. So only the home directory and the repo checkout survive the session — write durable scratch work into `~`, not `/tmp` or `/workspace` siblings.

**No postgres server binaries.** No `postgres`, `initdb`, `pg_ctl` or `psql` anywhere: not on PATH, not in /nix/store, not /usr/lib/postgresql. No `nix`/`nix-shell`. No /run/postgresql. Outbound network works, so npm deps install.

**The host cluster is real but closed.** Something listens on 127.0.0.1:5432 (owner uid 65534) with SCRAM auth. postgres/david/root × common passwords fail; with no password the client errors "SASL: client password must be a string". It is the *host's* database, not something spawned in the jail — treat it as production-ish and do not expect to own it.

**Local substitute: ~/psql.** PGlite = PostgreSQL 18.6 compiled to WASM, in-process under Node, exposed over the wire protocol by `@electric-sql/pglite-socket`. Self-contained: code + `data/` + `run/` socket + pidfile + log all in the directory. Driven by a `justfile`:
- `just up` (background, no-op if already serving), `just down` (pidfile → SIGTERM, waits for the socket to clear, idempotent), `just status`, `just psql [-d db | -f file]`, `just sql "one statement"`, `just test`, `just deps`.
- Endpoint: unix socket `~/psql/run/.s.PGSQL.5433` and TCP 127.0.0.1:5433, user postgres, no password. Port 5433 because the host owns 5432.
- `bin/psql.js` is a psql-alike: aligned output, `(N rows)`, `\l \dt \d \conninfo \q`, statement splitting that respects strings/comments/dollar-quotes; reads stdin, so `just psql < schema.sql` works.
- `lib/session.js` is pure; `just test` → `node --test lib/session.test.js` (8 tests).
- Verified: DDL, arrays with `@>`, jsonb, bytea, interval, transactions/rollback, error-then-continue, pg_catalog, TCP and unix-socket clients (`pg`), restart persistence.

**Fidelity limits (document in any test that leans on them).** Single backend: all connections serialise through one Postgres session, so no cross-session locks/isolation/`pg_stat_activity`. `CREATE DATABASE` is recorded in `pg_database` but shares one store — isolate with schemas; `-d name` is cosmetic. Extensions only if bundled with PGlite (pgcrypto/pgvector are separate contrib imports). No pg_dump/pg_restore; storage is PGlite's format, not a Postgres data dir.

**Rendering gotchas for any psql-alike.** node-postgres materialises `date`/`timestamp` as *local* Dates (TZ here is UTC+11), so `toISOString()` shifts a date back a day — read local getters instead. `interval` arrives as a PostgresInterval with `toPostgres()`, not a plain object; JSON.stringify gives garbage.

**Killing processes here.** `pkill` does not exist (no procps-kill). Scanning `/proc/*/cmdline` for a pattern is the only route — and a `bash -c` one-liner matches *its own* command line, so such a loop kills the shell running it. Use the tool's own pidfile instead.

**The jail has no dynamic loader.** `/lib`, `/lib64`, `/lib32` do not exist; `/` is tmpfs holding only bind-mounted `/nix/store` paths, `/bin/sh`, `/etc/{passwd,group}`. Consequence: prebuilt binaries downloaded from npm cannot exec at all — e.g. `embedded-postgres` (real PG 18.6 binaries, no docker needed) installs fine, ships `native/lib/*.so`, but `spawn initdb` fails ENOENT / "required file not found" because the ELF interpreter `/lib64/ld-linux-x86-64.so.2` is absent. Same class of failure for any native-addon package. No `patchelf` either, so retro-fitting the interpreter is a rabbit hole (and postmaster re-execs helpers anyway). Net: anything that must actually run in this jail has to be WASM/JS or a `/nix/store` binary. That, not preference, is why PGlite is the only viable local postgres.

**No container runtime.** No `docker`, `podman`, `nerdctl`, and no `/var/run/docker.sock` or `/run/docker.sock` — so a Supabase-style compose stack (db + auth/gotrue + rest + realtime + storage + imgproxy + kong + studio + meta + edge-runtime + supavisor, ~10-13 services, PG 17 default since 2025) is simply not runnable in-jail. `pkill` is also absent (no procps kill).

**Choosing a test database here, in order of what is actually runnable:**
1. PGlite in-process (`PGlite.create()` per test, no socket) or via `~/psql`'s socket server when a real connection string is needed. Gap: single backend.
2. The host cluster on 127.0.0.1:5432 — real multi-backend PG, full extension set, but needs credentials, is shared state, and is not hermetic per test.
3. Supabase docker stack / embedded-postgres — not available in this jail at all.
