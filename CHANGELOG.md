# Changelog

The format follows Keep a Changelog, and the versions follow SemVer. Before 1.0, a minor version may change the API; the entry says what changed.

## Unreleased

- Docs: `queries.md` says that one array parameter carries one element shape, and names the flat `:keys` array a second statement takes instead. `commands.md` and `running.md` say that a failure result carries its own target beside `kind`, such as the table and the columns of the unique key a row was refused for.
- Fixed: a command whose statements write one parameter to a NOT NULL column and to a nullable column of the same type builds, and the command's parameter takes the not-null type. Before, the build refused the plan, and the workaround was a statement that copied the value across with a subselect. Each statement keeps the type of its own column in the generated file; a pair whose base types differ is refused as before (ADR 0148).

## 0.9.0 (2026-11-05)

- Changed: `node()` accepts Bun 1.4.3 or later whose node:sqlite runs SQLite 3.53.4 or later. It reads Bun's own version, not the Node version that Bun reports, and refuses an earlier Bun release with a message that names the Bun range. The CLI still refuses Bun, and its message now says that the solarsql CLI does not support Bun. Deno is refused as before. On Bun, `close()` on a database that `node()` used keeps the file open until garbage collection (ADR 0147).
- Added: a CI job runs the node adapter's tests on Bun 1.4.3 on Linux, through `npm run test:bun`.
- Changed: a generated migration file ends each statement with a `--> statement-breakpoint` line. Void applies such a file to D1 as one batch; before, it sent a file with a trigger to D1 `exec()`, which fails on a multi-line statement. wrangler, `migrate()`, and the build read the line as a comment. Files already written do not change (ADR 0146). The deploy reference has a new section, "Deploy on Void".

## 0.8.0 (2026-10-16)

- Changed: a version bump in `package.json` that lands on `main` now starts the publish workflow. After `npm publish`, the workflow creates the `v<version>` tag and the GitHub release. Nobody pushes a release tag by hand.
- Changed: `node()` and the CLI read the SQLite version that node:sqlite runs, and refuse a version older than 3.53.4, the SQLite of the pinned workerd. A Node build in the supported range that links an older system SQLite is now refused.
- Changed: The refusal names the runtime. On Bun, it says that the process runs Bun, gives the Node version that Bun reports and Bun's SQLite version, and says that solarsql does not support Bun. Before, it named the runtime only by the Node version that it imitates.
- Added: `node()` throws `UnsupportedRuntimeError`, exported from `solarsql/node`, with the code `UNSUPPORTED_RUNTIME`. The CLI gives the same code as the diagnostic code of the JSON report for `--json`, `inspect`, `rehearse`, and `analyze`, which printed a plain line before.
- Changed: `solarsql query` on a refused runtime prints the refusal after `error: ` and exits 2, the same as its other failures. Before, it printed the plain line and exited 1, as `build` does.
- Fixed: on a runtime without node:sqlite, such as Node 20 or Bun 1.3.14, the CLI prints the runtime refusal instead of failing where it imports node:sqlite, and `--help` and `--version` still answer.
- Fixed: `solarsql build`, `migration`, `inspect`, and `query` with no configuration file at the given path print one error line that names the path and the next step. Before, `build` and `migration` printed the stack trace of Node's ERR_MODULE_NOT_FOUND.
- Fixed: on Windows, `solarsql analyze --out` could refuse with "The generated output must differ from every input and SQLite companion file, including file aliases." when the output and an input were two distinct files. It compared NTFS file ids as JavaScript numbers, which round two neighbouring 64-bit ids to the same value. It now compares them exactly.
- Changed: `node()` opens and closes one in-memory connection per call to read the SQLite version. A database that is not open yet still works, and `solarsql/node` still loads on a runtime without node:sqlite.

## 0.7.1 (2026-10-03)

- Fixed: `solarsql analyze` and `solarsql build` type a table-valued function whose argument reads a column of an enclosing query, instead of failing with `no such column`. This covers EXISTS and scalar subqueries (`exists (select 1 from json_each(items.labels) where value = :label)`), a derived table or a non-recursive CTE inside such a subquery, and UPDATE and DELETE plan items. A recursive CTE inside the subquery still fails.
- Fixed: when an engine probe in `solarsql analyze` fails with a SQLite error, the diagnostic names the catalog entry in `locations`, and the message shows the SQL.

## 0.7.0 (2026-10-03)

- Fixed: A TEMP declaration, or one in a schema other than main, now fails with a message that names TEMP or the schema, instead of, for example, "table() needs one CREATE TABLE statement" or "The schema must contain CREATE statements".
- Changed: A CLI deadline (`--timeout-ms`) starts when the worker starts, not when the parent forks it, so Node's startup on a loaded machine no longer uses up a short budget. The worker's startup has its own 30,000 ms bound.
- Fixed: The human CLI returns 1, and says why, when its worker closes with exit code 0 without announcing success, for example after a signal Node cannot name or an exit listener that rewrites the exit code.
- Fixed: A generated file that drops a view records the view's triggers, and `applied()` and `migrate()` refuse it when a sibling migration added one of them since, or removed one that the file would create again.
- Fixed: The `json_group_array` fan-out proof refuses a join whose equality compares the joined table with its own column written without a table name (`join b on b.id = onlyb`), instead of typing a result whose elements can repeat.
- Fixed: Generated migrations create a view's triggers again when they drop and recreate the view, and drop a changed or removed trigger on a kept view.
- Changed: `build`, `build --check`, and `migration` replay the migration files and the generated statements, and stop with an error that names the objects that differ when the result does not reach the declared schema.
- Fixed: Rehearsal counts a primary-key value that changes inside its own collation (`upper()` on a `NOCASE` key, trailing spaces on an `RTRIM` key) as updated, so such a rewrite no longer passes unreported. A key whose stored type changes under `expected.retyped` (an integer to the text of the same number) now also counts in the strict `updated` count of `result.rows`, while `ok` is unchanged.
- Fixed: Build facts, migration introspection, the rehearsal, and runtime `migrate()` read catalogs with PRAGMA statements, so objects named after pragma table functions cannot hide tables or row loss.
- Fixed: Rehearsal reads main table facts and rows explicitly, so same-named TEMP objects cannot hide schema changes or alter reported counts.
- Fixed: A FROM-clause subquery that reads a column an earlier table does not have now gets SQLite's own `no such column` error, when the table name has no schema qualifier and no CTE of the same name hides it. Elsewhere the correlation refusal now calls the reference a reference to the earlier FROM item, not a column of it.
- Fixed: `constraintFailure` resolves an unnamed CHECK failure whose expression spans lines, so `failureClass` reports it as a resolved constraint.
- Fixed: Generated migrations qualify existing objects and rebuild declarations with `main` so same-named TEMP objects retain their rows and schema.
- Changed: The schema scanners read `main`-qualified CREATE statements and ALTER TABLE ... RENAME COLUMN as main objects, and no longer read CREATE TEMP or `temp`-qualified statements as main declarations.
- Added: `npm run archstrict` checks module boundaries with archstrict 0.1.0. Scan, the schema diff, the typer, the compiler orchestrator, the CLI, and the adapters are separate modules. `BuildError` lives in `build-error.ts`, so the schema diff does not import the typer. Every module is strict.
- Changed: a `v*` tag's publish workflow creates the GitHub release from that version's CHANGELOG section after `npm publish`, in a separate job. That job is the only one with `contents: write`.
- Changed: The fan-out proof now exempts an ungrouped FROM root before source checks, so an FTS5 table, a view, a CTE, a derived table, or a table-valued function can be that root.
- Fixed: Rehearsal now detects opposing primary-key fan-ins independently, so an affinity split cannot cancel a collation merge and hide a lost row.
- Fixed: The `json_group_array` join fan-out proof now uses SQLite's comparison collation, so a broader left operand cannot falsely prove a narrower unique key.
- Fixed: Rehearsal now returns `DETACH_FAILED` and `TEMP_CLEANUP_FAILED` diagnostics when Windows keeps a row-diff snapshot open, instead of throwing during cleanup.
- Fixed: `splitStatements` now preserves each executable statement's source text and follows SQLite's empty-statement rules for comments, BOMs, and vertical tabs. This preserves schema text and prevents empty SQL from reaching storage engines.
- Fixed: Rehearsal now counts rows missing from a primary-key diff as deleted. It also rejects inconsistent diffs caused by primary-key affinity changes (ADR 0139).
- Fixed: SQLite identifier matching now folds ASCII letters only. Rehearsal now reports lost rows and columns against the correct non-ASCII name. Generated CHECK types no longer merge those column names.
- Fixed: `migrate()`'s pre-existing-violation check (ADR 0123) now reads the table `pragma_foreign_key_check` names schema-qualified to `main`; before this fix, a TEMP table of the same name shadowed those reads, so `migrate()` could misreport a violation the current migration file itself introduced as one that predates it.
- Fixed: `migrate()`'s rebuild-columns check (ADR 0099) now reads a rebuilt table's actual columns with `pragma_table_xinfo(?, 'main')`; before this fix, a same-named TEMP table shadowed that read, so the check could miss a column the main table has and the TEMP table does not, letting a stale rebuild that never knew about that column proceed past a refusal it should have hit.
- Changed: a rehearsal now fails by default when a compared table shows a deleted or an updated row, or when a table the row diff cannot compare has fewer rows after the migration than before; declare an intended one under `checks.json`'s `expected.deleted` or `expected.updated`, alongside `expected.dropped` and `expected.retyped` (ADR 0139). `expected.retyped` on a column excuses only that column's own type change, compared under binary collation regardless of the column's own declared collation, and under SQLite's own comparison affinity (an integer retyped to the text of the same number); a value the retype actually changed (wiped to NULL, a lossy cast, a case or trailing-whitespace change on a NOCASE- or RTRIM-collated column) still needs `expected.updated`, and `expected.retyped` never excuses a deleted row or a different column's own update. This supersedes the earlier "reporting only, no new failure" behavior below.
- Fixed: the row diff's primary-key join now matches NULL to NULL, so an untouched row whose non-`INTEGER` primary key is NULL no longer reports as both inserted and deleted; a table where more than one row shares the same NULL-inclusive primary key reports `compared: false` instead, since those rows cannot be matched unambiguously (ADR 0139).
- Fixed: the `json_group_array` join fan-out refusal (ADR 0136) now also refuses a comma-joined, USING-joined, or NATURAL-joined second source with no ON clause, not only the FROM root; before this fix, that source escaped the check and could still multiply the aggregated elements. A USING column's own proof reads the earlier (other) side's own declared collation, matching SQLite's own USING/NATURAL rule, so a collation mismatch there stays refused too.
- Changed: the test suite runs on Vitest instead of node:test; `npm test` runs `vitest run --project unit`, and `npm run test:all` adds the `slow` and `miniflare` projects. Vitest is pinned to 4.1.11 until Stryker's vitest runner supports Vitest 5.
- Added: `npm run test:mutation` runs mutation testing over `src/` with StrykerJS and its vitest runner (ADR 0141).
- Added: keyset paging (first page, next page, composite row-value form) documented in queries.md, with ADR 0131 partially superseding ADR 0028's OFFSET paging idiom.
- Added: a top-level one-row aggregate scalar subquery, and `json((select json_group_array(...) ...))` at the top level, type non-null instead of always widening with `| null` (ADR 0132).
- Added: `json_group_array` refuses a join that can multiply its aggregated elements, naming the alias and the correlated-subquery remedy (ADR 0136).
- Changed: `solarsql build` refuses plan-item `OR ROLLBACK`, schema `ON CONFLICT ROLLBACK`, and trigger-body `OR ROLLBACK` or `RAISE(ROLLBACK, ...)` (ADR 0133). This breaking schema check protects the adapter-owned transaction and earlier writes.
- Added: a DELETE plan item's `RETURNING` clause is the command's row source when the command has no `returns` (ADR 0135). INSERT, UPDATE, and REPLACE keep refusing `RETURNING`. A command may not pair `returns` with a DELETE `RETURNING` item or declare two such items, and a `RETURNING` subquery may not read the DELETE's own target table.
- Added: the build refuses a statement, view, trigger, or DDL that exceeds workerd's prepare-time SQLite limits (statement length, columns, compound-SELECT terms, expression depth, function arguments, bound parameters, VDBE ops), in a migration replay too, instead of failing only on deploy (ADR 0134).
- Changed: the engine parity test compares node:sqlite, D1, and a Durable Object by the values of probe statements, not by the major.minor SQLite version: two SQLite builds with the same major.minor returned different values for the same JSON expression.
- Changed: `engines.node` is now `^24.20.0 || >=26.7.0` (ADR 0129), and `solarsql build`, `solarsql query`, and `node()` refuse to run below it with a one-line message naming the running version and the range. Versions that no longer install, and why: 24.10.0-24.15.0, `node:sqlite` truncates TEXT at an embedded NUL and (on 24.10.0-24.11.0) a fresh-clone build fails with `ERR_MODULE_NOT_FOUND`; 24.16.0-24.19.0, `json_array(0.1+0.2)` reads `'[0.3]'` there and `'[0.30000000000000004]'` on D1 and a Durable Object; 25.x, `node:sqlite` reports SQLite 3.51.2 (NUL truncation and a scan-count drift measured on 25.6.1); 26.0.0-26.6.0, an older SQLite than 3.53.4 per Node's own changelog (not separately measured).
- Fixed: a nested `json((select json_group_array(...) ...))` subquery under GROUP BY, HAVING, or OVER now types the array `| null`, matching an empty child set's real value (ADR 0130); LIMIT/OFFSET on that subquery is now refused, naming an IN-subquery remedy that caps the child rows instead of the aggregate's own one row.
- Added: a table-valued function's argument can read an earlier FROM source's column (`json_each(o.tags)`), typed `SqlValue`; a `json_each` chained off another `json_each`'s own element through a sole `<alias>.value -> 'key'` (or `->>`) argument now types the outer parameter with that key nested as an array of the chained `json_each`'s own keys, instead of always refused -- any other function-argument shape reading the same element is still refused, naming the workaround (ADR 0138).
- Fixed: a FROM-clause subquery correlated to an earlier FROM item is refused with a message naming the rule and the remedy, instead of the engine's own `no such column` text (ADR 0138). A `queries()`/`returns` entry now reaches that refusal, and the nested `json_each` refusal above, the same way a command plan item already did: `solarsql build`'s own read-only precheck runs after the typer, not before it.
- Fixed: the correlated FROM-subquery refusal now preserves unrelated SQLite prepare errors. It ignores local aliases from schema-qualified sources and nested SELECT scopes, and replaces only the matching missing-column error (ADR 0138).
- Fixed: SQL alias scanning now maps a schema-qualified source to its unqualified table name and declared alias. It no longer reads `FROM` in `IS [NOT] DISTINCT FROM` as a source clause, which corrects alias resolution for return columns, parameters, nested JSON subqueries, and correlated FROM-subquery diagnostics.
- Added: rehearsal reports rows inserted, deleted, and updated per table, by primary key, against a VACUUM INTO before-copy; reporting only for now, no new failure (ADR 0139).
- Fixed: `solarsql query`, `solarsql rehearse`, and `solarsql analyze` wait out a lock another connection holds on a file-backed read-only open, instead of failing at once; a lock outlasting the wait names the file path (ADR 0140).
- Fixed: an assert's SQL text is the same on every run; the invocation token now binds as a value instead of sitting in the text, so D1 groups an assert's own insights across runs and workerd's per-text statement cache stops growing without bound (ADR 0086 amendment). A predicate may declare at most 99 parameters, one fewer than other statements.
- Added: `solarsql build` reports a full-table scan for an UPDATE, DELETE, or INSERT...SELECT plan item with a WHERE clause, not only a SELECT, including a parent-table write that scans an unindexed foreign-key child table (ADR 0122).
- Added: the observe event names the plan item, the returns clause, or the batch read that was running when an unclassified error or a constraint failure happened, on node and a Durable Object (ADR 0137).
- Added: the observe event carries per-statement `rows_read` and `rows_written` (and, on D1, `duration`) for a command and a batch, not only the summed total (ADR 0039).
- Added: `solarsql/node` exports `NODE_TEST_LIMITS`, matching two workerd run-time SQLite limits (`LIKE`/`GLOB` pattern length, trigger recursion depth) that node:sqlite's own defaults are far looser than; `solarsql init`'s own test template opens its connection with it.
- Added: `solarsql build`, `build --check`, `build --json`, and `solarsql inspect` note when the build engine's own SQLite version differs from the release's pinned workerd SQLite, naming both versions and what can differ.
- Changed: commands.md's "Bulk writes" section shows the idempotent `where true` upsert form, what `ON CONFLICT DO NOTHING` and `OR IGNORE` each skip, and the chunk rule for an array past `json_each`'s per-statement ceiling.
- Changed: migrations.md gains "Take a restore point before a remote migration": D1 Time Travel and Durable Object PITR, and what a restore does to migration history.
- Changed: limits.md corrected against workerd's own source and local Miniflare measurements: row size, `json_each`, `LIKE` pattern, and five prepare-time limits, each marked local-only where unverified on deployed D1/DO.
- Changed: running.md notes `db.first()` reads the whole result before returning row 0; a non-unique filter meant for `first()` should end with `limit 1`.

## 0.6.0 (2026-09-23)

- Added: `solarsql init --empty` writes the configuration, the tsconfig, and an empty migrations index and no placeholder module.
- Added: `solarsql init` prints a note when the existing tsconfig.json lacks `allowImportingTsExtensions`, pointing at deploy.md's "An existing Workers project".
- Added: deploy.md documents adopting solarsql in an existing Workers project (the tsconfig flag, a second tsconfig for node tests, a local seed); migrations.md states that a database has one schema path (wrangler on D1, `migrate()` for node tests and Durable Objects).
- Added: the build prints a note for each parameter of an included command that no statement or assert of the including module names; commands.md documents that the including plan's asserts pin the pairing.
- Added: a plan may include another module's exported command (ADR 0127), expanded in place into its statements and asserts, so a write that spans two modules runs as one D1 batch or one Durable Object transaction.
- Added: an agent-outcome battery (spike/13-agent-battery) with a stub agent in the slow test set; docs/v5-measurements.md records the first real run, and section 3 records the module-ownership study.
- Changed: `SKILL.md`'s schema step now tells the agent to run `npx solarsql build` before it searches for a renamed column: it names the first blocking trigger, view, or search table, then every query and plan statement.
- Changed: `npx solarsql build` now reports every failing statement in one run, each with its own `in:` and `at:` lines, instead of stopping at the first; `no such column` also lists `columns of <table>: ...`.
- Changed: `build`'s and `migration`'s `next:` line now covers three cases (`npx tsc --noEmit && npm test` after a clean build with migrations current, the migration command when one is pending, or a fix line for a blocked migration); `migration <name>` prints `wrote <relative path>` and the statements it wrote before that line.
- Changed: `SKILL.md`'s workflow now sends an agent to run the command the CLI's last line names, and states the build, migration, command, and type-check rules the CLI's own messages already carry, instead of sending the agent to a reference before every edit.
- Fixed: the cross-module write error now names the owner's `module.ts` and its commands catalog, instead of only the owner module's name.
- Changed: `npx solarsql build` now collects every schema-construction failure of a module (a failing table, index, view, trigger, or search table) in one run instead of stopping at the first; after a failed table, the module's remaining objects are skipped and counted in one line, and its statements are not typed until its schema builds.
- Changed: a stale query literal's tsc error now names the remedy (`run npx solarsql build`) as its expected type, not another query's SQL (ADR 0126).
- Changed: the generated file now imports another module's id type through that module's `public.ts`, not its generated file (ADR 0128); upgrade by running `npx solarsql build` once. A `public.ts` that stops exporting an id type another module uses now fails the build with `module <importer> uses <Type> of module <owner>, and <owner>/public.ts does not export it`.

## 0.5.0 (2026-09-19)

This release can break a caller in two ways. `EngineMeta.duration` is now optional, so a caller that reads `meta.duration` as a plain `number` needs to handle the missing case. Rehearsal now fails on a dropped table, column, or changed column type unless `checks.json`'s `expected` lists it.

- Changed: `options.observe`'s `meta` now arrives on a Durable Object too, with `rows_read` and `rows_written`, the same names D1 already reports. `EngineMeta.duration` is now optional: a Durable Object has no server-side timing to report, so its meta omits `duration` instead of reporting a false zero. A caller that read `meta.duration` as a plain `number` needs to handle the missing case now.
- Changed: `npm test` now runs only the fast, in-process test set (`test/*.test.ts` on node:sqlite); `npm run test:all` adds `test/slow/` (the CLI, `npm pack`, and the on-disk `rehearse` snapshot, which spawn child processes or wait on disk) and `test/miniflare/` (workerd), and CI runs `npm run test:all`.
- Changed: rehearsal now reports each table's columns (`columns.before`/`columns.after`) and fails with `SCHEMA_SHAPE_CHANGED` on an unexpected dropped table, dropped column, or changed column type; a new `checks.json` field, `expected`, names an intentional one (ADR 0119).
- Added: `npx solarsql build`'s human output ends with a `next: <command>` line naming the next command; `build --check` ends with the same line, naming `build` when it finds work and the project's type check and tests otherwise.
- Added: `npx solarsql query <module>.<catalog>.<name> --database <file.sqlite> [--params json]` runs one catalog query against a local SQLite file and prints its rows as one JSON array on stdout; a `commands(...)` entry is refused, naming `db.run` (ADR 0124).
- Added: `inspect`'s `result.inspection.operations` entries now carry `plan` for a SELECT, VALUES, or WITH-prefixed read statement (`null` for a write): `EXPLAIN QUERY PLAN`'s own rows, the tables it scans in full, the tables and indexes it searches, and whether a sort or a group needed a temporary B-tree (ADR 0122).
- Added: failureClass(error), exported from the package root, sorts a thrown engine error into transient (outcome not_applied or unknown), permanent, or unclassified, from the error text D1, a Durable Object, and SQLite document; retry stays the caller's decision (ADR 0120).
- Added: a created search table whose target schema has exactly one `INSERT` trigger in the documented shape (schema.md, "Search tables") now gets a repopulation insert, generated from that trigger and placed right after its `create virtual table` statement; any other shape leaves a comment on the create statement instead of a silent gap (ADR 0118).
- Added: the build also refuses a CHECK constraint, a view, or a trigger whose own body calls a SQL function outside D1 and a Durable Object's own SQLite allowlist, including one no query or plan item ever selects or fires, and a migration file already on disk that has the same problem (ADR 0114).
- Added: the build refuses a query or a command plan item that calls a SQL function outside D1 and a Durable Object's own SQLite allowlist, instead of accepting it locally and failing on every call once deployed (ADR 0113).
- Added: a new `skills/solarsql/references/limits.md` lists the D1 and Durable Object platform caps (bound parameters, statement length, row size, database size, and more) that the build cannot check, since it prepares SQL on node:sqlite, which has none of them; it also states what a `json_each` array parameter meets first and that `json_object` holds at most 16 keys under the 32-argument cap.
- Added: `deploy.md` documents the local development loop: wrangler's local D1 and a Miniflare test that reuses it.
- Added: `running.md` gets a Durable Object section: how a module's commands map onto one object per entity, what `transactionSync` means for a plan, what a failed command leaves behind, and an alarm handler that runs a command, verified on Miniflare.
- Added: `migrations.md` documents the baseline path for an existing D1 database that already has tables, verified on local D1.
- Added: rehearsal now has its own reference, `rehearse.md`, split out of `migrations.md`.
- Added: `rehearse.md` and `migrations.md` document rehearsing a migration against a D1 export, including the FTS5 export refusal and its two workarounds, and checking a deployed schema for drift against the declaration.
- Added: tests and the example build now run on ubuntu, macOS, and Windows. Child-process helpers run through node so the same tests pass on Windows.
- Added: README records that node:sqlite's and workerd's SQLite versions were compared and matched (3.53.4, checked 2026-09-19); a test fails on a major or minor version difference.
- Fixed: rehearse()'s on-disk snapshot step used node:sqlite's `backup()`, which measured 8-30 s waits on a tiny database once a WAL source had been touched earlier in the same process; it now uses `vacuum into`, which took under 12 ms in the same reproduction (ADR 0121).
- Fixed: a `json_each` key compared through a row-value tuple (`(value ->> 'a', ...) = (col1, ...)`, or a row-value SET/WHERE whose right-hand side is a SELECT over `json_each`) now resolves that key's real column type, instead of `SqlValue`, the same as a single `value ->> 'k'` comparison already did.
- Fixed: `migrate()`'s pre-existing-violation check now tells a pre-existing violation apart from a new one on a table whose primary key is a single INTEGER column declared with AUTOINCREMENT, instead of always blaming the named file; a plain `integer primary key`, a composite primary key, and WITHOUT ROWID still always blame the named file.
- Fixed: `migrate()`'s pre-existing-violation check no longer misreports a violation as newly introduced when an unrelated rebuild of that violation's own table renumbers SQLite's internal foreign-key id; it now identifies a foreign key by the parent table and the referencing and referenced column names instead.
- Fixed: `migrate()` skips its pre-loop `pragma foreign_key_check` when every listed migration file is already applied, so an already-migrated Durable Object no longer pays a full-database scan on each activation.
- Fixed: `migrate()`'s `pragma_foreign_key_check` error now says a violation predates the named file, instead of blaming that file, when every violation it finds already existed before that file ran; this needs a single non-INTEGER primary-key column to tell a pre-existing violation apart from a new one, so a table with a plain INTEGER PRIMARY KEY, a composite primary key, or WITHOUT ROWID still always blames the named file.
- Fixed: on a Durable Object, `migrate()` now catches a deferred foreign-key violation a migration file introduces, instead of returning normally and letting the platform discard the response and reset the object at the request's own implicit commit; only the violating file rolls back, and the object stays usable. Node's `migrate()` gained the same check when no caller-owned transaction is already open; when the caller already opened one, the check is skipped and SQLite's own deferred check still fires at the caller's own commit, unchanged.
- Fixed: a DML statement's own top-level parameter compared to a CTE's own output column now resolves that column's real type, instead of `SqlValue`, for a non-recursive CTE, a multi-branch UNION CTE, and a recursive CTE alike (ADR 0112).
- Fixed: a parameter compared, inside a nested subquery in a DML statement's own SET or WHERE clause, to a column on that statement's own `UPDATE ... FROM` join's null-producing side now types `| null`, the same as the identical top-level comparison already did (ADR 0112).
- Fixed: a missing generated file's error now carries a machine-readable `action` field with the rebuild command, in `build --check --json` and `inspect`.
- Fixed: the duplicate-migration error names its remedy: list each migration file once.
- Fixed: a table rebuild now also refuses to replay when it would revive a table-level constraint, an index, or a trigger that an earlier migration already removed and this file's own target schema still declares, instead of silently restoring it; a rebuild that drops the same declaration itself still replays (ADR 0116).
- Fixed: a row-value `SET` assignment (`update t set (c1, c2) = (:p1, :p2)`) types each parameter from the column at its position, instead of `SqlValue`; this also applies inside an upsert's `DO UPDATE SET`.
- Fixed: a row-value WHERE comparison (`where (c1, c2) = (:p1, :p2)`, either side holding the columns) types each parameter from the column at its position, instead of `SqlValue`; this includes `| null` when the comparison reaches a LEFT, RIGHT, or FULL JOIN's null-producing side, matching the same columns compared with `and`.
- Fixed: `diff()` no longer proposes a rebuild, or refuses outright behind an `ON DELETE` foreign key, for a table whose columns or inline foreign keys are declared in a different order than the deployed schema replays them in; only an actual change to the column or foreign-key set is treated as one (ADR 0115).
- Fixed: a DML statement's own top-level WHERE parameter compared to a column on an `UPDATE ... FROM` join's null-producing side now types `| null`, the same as the identical comparison inside a SELECT scope already did (ADR 0112).
- Fixed: a WITH-prefixed UPDATE, `INSERT ... ON CONFLICT DO UPDATE`, or `REPLACE ... ON CONFLICT DO UPDATE` types its SET-clause parameter from the target column, instead of `SqlValue`; the WITH clause no longer hides the statement's own verb from the target-table lookup.
- Fixed: `solarsql migration` runs every check `solarsql build` runs, including the module-boundary check, before it writes a migration file (ADR 0096).
- Fixed: a CHECK column narrows to its literal union when the predicate is `column IN (literal, ...) OR column IS NULL`, the same as `IN (...)` alone (ADR 0097).
- Fixed: a generated union type drops a string or number literal member once the bare `string` or `number` type is already a member of the same union (ADR 0098).
- Fixed: a parameter-validation error names the query or command that rejected the call, and what it declares (ADR 0088).
- Fixed: a trigger body's own closing `END` no longer ends early on a column, or a `new.`/`old.` reference, literally named `end`.
- Fixed: `solarsql build` takes the same lock `solarsql migration` uses before it writes `migrations/index.ts`, so a build racing a migration no longer overwrites the migration's own result with a stale index (ADR 0060).
- Fixed: a colliding migration sequence number names every file that shares it, not only one, and the diagnostic carries a machine-readable `action` field (ADR 0094).
- Fixed: a migration replay error names the failing statement's position within its file, when the file holds more than one statement.
- Fixed: `INDEXED BY` and `NOT INDEXED` no longer shadow a table's own alias, so a parameter compared against that table keeps its narrow inferred type.
- Fixed: a table rebuild now refuses to replay when it does not know about a column the table actually has, instead of silently dropping that column or nulling its data; this can happen when a rebuild is merged behind a sibling migration that added a column after the rebuild was generated (ADR 0099).
- Fixed: a rebuild-refusal error names the migration that most recently (re-)introduced the at-risk column, instead of the first migration that ever did, when the column was dropped and later re-added (ADR 0099).
- Fixed: a rebuild-refusal error now says a column was renamed, not added, when the file that most recently introduced it did so with `RENAME COLUMN` (ADR 0099).
- Fixed: a table rebuild now refuses to replay when a column it rebuilds has a different declared shape than its generator saw, not only when the column is unknown to it; this can happen when two branches each rebuild the same table for unrelated reasons (ADR 0101).
- Fixed: a table rebuild now also refuses to replay when it does not know about a table-level constraint, an index, or a trigger the table already has, not only a column; this can happen when one branch rebuilds a table while another independently adds a constraint, index, or trigger to it (ADR 0102).
- Fixed: a multi-row VALUES insert types every row's parameters from the target columns, not only the first row's.
- Fixed: a write plan item with a computed RETURNING expression (a CAST, a JSON constructor) now fails with "RETURNING clause is discarded at run time", the same refusal a bare RETURNING column already got, instead of a "wrap it in cast(...)" error the expression already satisfies (ADR 0100).
- Fixed: a CAST wrapping a bare NOT NULL column reference (`cast(qty as text)`) now types non-null, the same as a CAST wrapping `coalesce`'s or `ifnull`'s NOT NULL last argument already did (ADR 0105).
- Fixed: `rehearse` rejects a named or anonymous parameter in a `checks.assertions` entry, instead of silently binding it to `NULL` and letting the assertion's predicate pass regardless of the real data (ADR 0106).
- Fixed: selecting a full-text search table's own match-operand column (the hidden column named after the table) now refuses, instead of typing an unrelated number as a non-null string (ADR 0103).
- Fixed: a full-text search table's `rank` column types as non-null `number` when the query's WHERE clause requires a `MATCH` on that table in every row, instead of `number | null` unconditionally; a WHERE clause with a top-level `OR` keeps the nullable type (ADR 0104).
- Fixed: `fullScans` names every table a reused alias could scan, instead of only the table the alias's last declaration names.
- Fixed: `fullScans` no longer reports a false scan of a WITHOUT ROWID or INTEGER PRIMARY KEY table when that table's alias is reused by a genuine scan elsewhere in the same query.
- Fixed: `durable.ts` compares a rebuild's recorded table name to the live schema case-insensitively at every lookup, so a case mismatch no longer causes a false refusal on columns or a missed refusal on indexes and triggers.
- Fixed: `solarsql init` now prints the exists message and the written file list with forward slashes on Windows too.

## 0.4.0 (2026-09-14)

- Fixed: an assert predicate that evaluates to NULL, or to text SQLite cannot read as a number, now fails as a normal assert (`kind: "assert"`), not a constraint failure naming the internal guard table. The build also refuses a `returns` clause that calls `changes()`, the same as a misplaced `changes()` inside an assert (ADR 0095).

- Fixed: a `CASE ... END` expression inside a trigger body no longer ends the trigger early when a migration file is replayed.

- Added: the build refuses two migration files that share a sequence number before they merge, not only when a new file is generated (ADR 0094).

- Added: the build refuses a foreign key whose target table or column the schema does not declare (ADR 0107).

- Added: the build refuses a write plan item (`insert`, `update`, `delete`, or `replace`) with a `RETURNING` clause, which the adapter discards at run time; move the read into the command's `returns` field instead (ADR 0110).

- Fixed: a command with an assert deletes the guard table's rows once its plan and `returns` clause finish, so the table returns to zero rows between commands. A command's `rows_written` on D1 now includes this cleanup delete (ADR 0093).

- Fixed: `solarsql build`'s full-scan report no longer names a CTE or a derived table's alias as a scanned table.

- Fixed: a worker CLI command's real result is no longer discarded to a deadline timer that was still armed when the result arrived.

- Fixed: a worker's report message is refused unless it carries the expected protocol and token, closing a gap where another process on the same channel could inject a report (ADR 0109).

- Fixed: a migration-intent rename's missing-column error names the case-sensitivity requirement: match the declared DDL spelling exactly, including its case.

- Fixed: a generated migration file is written to a temporary file and linked into place, so a killed write leaves no partial file at the final name.

- Added: `checks.cases` in rehearsal executes named-parameter queries before and after a migration, catching failures that a column check alone misses. A top-level boolean parameter is rejected; SQLite bind values have none (ADR 0108).

- Added: `build`, `build --check`, and `migration` run the project configuration import in a worker with a time budget, superseding ADR 0089 for these commands (ADR 0092).

- Added: a migration intent file carries a column rename, so the generator emits `RENAME COLUMN` instead of a drop and an add (ADR 0091).

- Added: automatic migration generation refuses a dropped table or column without an exact migration intent (ADR 0090).

- Added: `inspect` and `build --json` report workers run with a time budget (ADR 0089).

- Added: runtime parameter objects must match each generated operation before SQL executes (ADR 0088).

- Fixed: ambiguous dotted constraint targets remain engine errors instead of naming incorrect schema objects (ADR 0087).

- Fixed: user trigger messages cannot impersonate command assertion failures (ADR 0086).

- Added: CLI help and installed-version discovery without loading application configuration (ADR 0085).

- Fixed: excluded example tests do not start Worker runtimes or prevent process exit (ADR 0084).

- Added: `unique_index` command failures name the violated index; exhaustive constraint switches must handle the new variant (ADR 0083).

- Fixed: constraint classification preserves unknown thrown values instead of replacing them with TypeErrors (ADR 0082).

- Fixed: observer failures cannot replace database results or notify twice after a committed command (ADR 0081).

- Fixed: numeric literals retain hexadecimal prefixes, digit separators, and decimal exponent spellings (ADR 0080).

- Added: DISTINCT and local ORDER BY inside JSON aggregates without SQL rewriting (ADR 0079).

- Fixed: JSON object contracts use the final repeated key and accept comments around literal keys (ADR 0078).

- Fixed: complete CAST expressions retain BLOB types, SQL comments, and conservative nullability (ADR 0077).

- Fixed: JSON decoding and result types follow complete expressions instead of nested function calls (ADR 0076).

- Added: BLOB literal types through query scopes without SQL rewriting (ADR 0075).

- Fixed: JSON constructors expose decoded JSONB and flexible storage as `JsonValue` instead of binary values (ADR 0074).

- Fixed: focused D1 tests start runtimes only when used and exit after their selected work (ADR 0073).

- Added: Node commands compose with caller-owned transactions through savepoints (ADR 0072).

- Fixed: distinct SQLite named parameters retain their slots and types; ambiguous bare names use prefixed caller keys (ADR 0071).

- Fixed: rebuilds retain AUTOINCREMENT history, including deleted maxima and empty tables (ADR 0070).

- Fixed: schema analysis and migrations retain legal names such as `sqliteCache` (ADR 0069).

- Fixed: table rebuilds preserve accessible row identifiers and refuse ambiguous alias changes (ADR 0068).

- Added: native row-identifier types with SQLite output names, shadowing, and join nullability (ADR 0067).

- Added: `analyze --database` derives query contracts from a consistent read-only SQLite view and protects source aliases and companion files (ADR 0066).

- Added: rehearsal CLI deadlines with `--timeout-ms`, structured timeout diagnostics, and parent-owned snapshot cleanup (ADR 0065).

- Fixed: type and migration facts use SQLite table attributes, so DDL comments cannot enable STRICT or WITHOUT ROWID (ADR 0064).

- Added: a bounded backup lifecycle experiment with phase timings and snapshot identity checks (ADR 0063).

- Fixed: machine build reports retain valid JSON when application imports write logs, throw, or exit early (ADR 0062).

- Fixed: CHECK-derived types respect stored value classes, complete predicates, collations, and literal whitespace (ADR 0061).

- Fixed: migration generation appends after sequence gaps, refuses ambiguous replay order, and preserves existing files during competing generation (ADR 0060).

- Added: `analyze` generates types and metadata from schema DDL and a JSON query catalog, without module imports or identity rules (ADR 0058).
- Added: `inspect` and `build --json` expose operation contracts, accesses, freshness, and structured diagnostics (ADR 0055).
- Added: `rehearse` checks a populated SQLite snapshot with integrity checks, old queries, and data assertions (ADRs 0057 and 0059).
- Changed: Node and Durable Object migration history records exact SQL and rejects changed, missing, duplicate, or out-of-order files. Legacy history requires explicit adoption (ADR 0056).
- Fixed: integer and BLOB primary keys retain their scalar types; identity brands require text storage (ADR 0053).
- Fixed: adapters normalize BLOB results to `Uint8Array`, including D1 byte arrays, before JSON decoding (ADR 0054).

- Added: parameters inherit CTE, view, and derived-table column types. Nested references use their local scope (ADR 0052).
- Added: VALUES rows and recursive seeds use generated result types without changes to runtime SQL (ADR 0050).
- Fixed: parameter aliases resolve within their SELECT scopes and compound branches (ADR 0051).
- Added: recursive CTE inference with a SELECT seed and stable UNION result types (ADR 0049).
- Fixed: parent rebuilds with incoming ON DELETE actions now block automatic migration generation, preventing cascading child-row loss (ADR 0046).
- Changed: queries and `returns` require SELECT or VALUES; each plan item contains one SELECT, VALUES, or DML statement. Transaction control and schema statements are refused (ADR 0045).
- Added: query scope inference for CTEs, views, derived tables, compound SELECTs, RIGHT JOIN, and FULL JOIN. SQL text stays unchanged (ADR 0048).
- Fixed: JSON aggregate filters narrow only the outer alias they prove present; other aliases retain nullability.
- Fixed: result types follow source scopes and join nullability. Scalar subqueries allow null; non-null CTE and view outputs retain their precision. Wildcards expand before later expressions. Duplicate output names are refused.
- Changed: `solarsql build` exits 0 after valid generation even when a migration is pending or blocked, and reports the required action. Use `build --check` for CI and release gates; it still fails for stale files and pending or blocked migrations (ADR 0043).
- Added: statement errors identify `module.ts`, the exported catalog and entry, and the command plan position, assert name, or `returns`. Shared SQL reports all its locations (ADR 0044).
- Fixed: recovery commands preserve a custom configuration path.
- Docs: the verification workflow includes generation, migration, `build --check`, the TypeScript check, and project tests. DDL edits with unchanged SQL require the build check to detect stale types.

## 0.3.0 (2026-09-11)

- Added: `changes` in the result of `db.run`: `{ ok: true; rows; changes }`, the rows the plan's statements inserted, updated, or deleted, their triggers' rows included, as D1's `meta.changes` counts them; an assert and `returns` add nothing (ADR 0042). The deployed example Worker reports it after a redeploy.
- Added: `solarsql build` prints a `reads` line per query of a module with `readsAll`, with the tables the query reads, and the time each module took to import and to type; a `time` line gives the whole build.
- Docs: the cast rule in one line before the column table, with the JSON shapes as the exception; `Row` and `Params` outside the module; one migration file for a project where every database starts empty; `build --check` as a publish gate.

## 0.2.0 (2026-09-10)

- Added: `reads` in the generated meta of every statement: the tables of the schema it reads, sorted, once each, reached directly, through a view, through a trigger, or by a foreign key check (ADR 0041). `query.meta.reads` and `command.meta.statements[i].reads` carry it. The generated file gains a field, so a project that upgrades runs `npx solarsql build`; `tsc` names the generated file until then.
- Fixed: `solarsql build` on a fresh clone wrote the stub of a generated file one module at a time, after importing the configuration file. A module with a value import of a module listed after it, and a configuration file that imports a module through its `public.ts`, failed with `ERR_MODULE_NOT_FOUND`. The build now writes every stub before it imports a module, and writes the stub a configuration import asks for (ADR 0040).
- Docs: the never-null row of the column table in `queries.md` shows the cast around each shape; a bare `coalesce(x, 0)` was never accepted.

## 0.1.0 (2026-09-10)

The first release.

- A module owns its tables and shows other modules one `public.ts`; `module.ts` holds the schema, the queries, and the commands as SQL strings.
- `solarsql build` asks the real engine (node:sqlite) for the types of every statement and writes `solarsql.generated.ts`, keyed by the SQL text; `build --check` for CI.
- Schema: `table()` (STRICT, a primary key), `index()`, `view()`, `trigger()`, `search()` (FTS5); a CHECK list becomes a union type; a generated column reads like any other.
- Queries: named parameters typed from where they sit; JSON aggregations and nested arrays as typed values; lists and rows through one `json_each` parameter; casts with a never-null rule for counts, ranks, `exists`, and `coalesce`.
- Commands: a plan of statements and asserts as one D1 batch or one Durable Object transaction; `returns`; a failed assert and a rejected row as values with one `kind`.
- Boundary: a statement, a view, a trigger body, or an import that reaches into another module is refused at build time; `readsAll` for a report module.
- Adapters: `solarsql/d1`, `solarsql/durable`, `solarsql/node`; `all`, `first`, `run`, `batch`; an observe hook with D1's `meta`.
- Ids: `newId()` makes a UUID v7; the primary key of each table is a branded string.
- Migrations: `solarsql migration <name>` writes the difference as a wrangler file (add column, rebuild under foreign keys, views, triggers, search tables) and `migrations/index.ts` for a Durable Object.
- `solarsql init <module>` starts a project: the configuration, one module, a test on node:sqlite, the first build, the first migration.
- The usage documentation is a skill, `skills/solarsql/SKILL.md` with references, shipped in the package.
