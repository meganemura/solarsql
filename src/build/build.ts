// Responsibility: `solarsql build` and `solarsql migration`. Read the
// configuration, import every module, type every statement with the
// engine, check the module boundaries, write the generated files, and
// compare the migration files with the declared schema.
// Boundary: this file owns the module layout and the file system. The
// facts come from facts.ts, the types from typegen.ts, the file text from
// emit.ts, and the migration statements from migration.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Command, Config, Index, ModuleConfig, PlanInclusion, PlanItem, Query, Search, Table, Trigger, View } from "../index.ts";
import { GUARD_DDL, GUARD_TABLE, assertStatement } from "../runtime/plan.ts";
import { WORKERD_SQLITE_VERSION } from "../runtime/runtime-check.ts";
import { GENERATED_FILE, emitGenerated, emitMigrationsIndex, emitStub } from "./emit.ts";
import { Engine, type Access, type OutputColumn, type PlanRow } from "./facts.ts";
import { applied, diff, introspect, open, requireReplayReachesTarget, type DropIntent, type Rename, type RenameRepair } from "./migration.ts";
import type { MigrationIntent } from "./migration-intent.ts";
import { migrationSequence, nextMigrationFile, withMigrationLock, writeNewMigration } from "./migration-files.ts";
import { aliasCandidates, created, definitions, indexTarget, isKeyword, namedParams, quoteIdent, returningClause, schemaPlacement, significant, sqliteName, tokenize, triggerTarget, unquote, type RebuildRecord, type ViewRecord } from "./scan.ts";
import { shellArgument } from "./shell.ts";
import { writeGeneratedFile } from "./output.ts";
import { BuildError, Typer, brandName, isNullable, isSelect, withoutNull, type Analysis, type Brand } from "./typegen.ts";
import { catalogStatement, refuseTransactionEndingSchemaConflict } from "./statements.ts";

export type Module = {
  name: string;
  dir: string;
  // The time the module file took to import. A slow build is usually a
  // slow import, and the per-module time in the CLI adds this to the typing.
  importMs: number;
  readsAll: boolean;
  tables: string[];
  indexes: string[];
  searches: string[];
  views: string[];
  triggers: string[];
  // Every statement the module runs, keyed by what the generated map keys it
  // on: the SQL of a query or statement, or the predicate of an assert.
  statements: Map<string, string>;
  // SQL can appear in several catalogs or plan positions; diagnostics name each use.
  statementUses: Map<string, string[]>;
  readStatements: Set<string>;
  // The queries by catalog name, in catalog order: `statements` is keyed by
  // SQL, and the reads report names the query.
  queries: { name: string; sql: string }[];
  // `included[]` names, per command, the item ranges (in `plan`, `to`
  // exclusive) another module's command contributed (ADR 0127); `module` is
  // unset until resolveIncludes() fills it in. Those ranges' own statements
  // are not in `statements`/`statementUses`/`readStatements` above: they
  // are the owner's, typed and boundary-checked as the owner's own, not
  // re-registered here as the including module's.
  commands: { name: string; catalog: string; plan: readonly PlanItem[]; returns: string | null; included: PlanInclusion[] }[];
};

export type BuildOptions = {
  // false: write nothing, and report what a build would change. For CI
  // and for a test hook, through `solarsql build --check`. Default true.
  write?: boolean;
  inspect?: boolean;
};

// EXPLAIN QUERY PLAN's own summary of one read statement (a SELECT, a
// VALUES, or a WITH-prefixed read), derived by summarizePlan() below. `rows`
// is the plan verbatim, for a case the three derived fields don't cover; a
// CTE or a subquery keeps its own rows here, unfolded, rather than folded
// into its parent's. A name in `scans` or `searches[].table` is the alias
// the SQL wrote (`from orders o` reports "o", not "orders"), because that
// is what EXPLAIN QUERY PLAN's own `detail` text names; `fullScans()` (and
// the build's own `scan` line, from it) resolves an alias back to the table
// or tables it could mean, and this summary does not repeat that work.
export type OperationPlan = {
  rows: PlanRow[];
  scans: string[];
  searches: { table: string; index: string | null }[];
  tempBtree: boolean;
};

export type OperationInspection = {
  module: string;
  sql: string;
  locations: readonly string[];
  params: Analysis["params"];
  columns: Analysis["columns"];
  origins: OutputColumn[];
  accesses: Access[];
  reads: string[];
  // null for a write statement: EXPLAIN QUERY PLAN describes how a
  // statement is read, and a write has no read plan of its own to report.
  plan: OperationPlan | null;
  // Set for an item an including command's plan pulled in from another
  // module's command (ADR 0127); null for a module's own statement,
  // including the same SQL text seen through the owner's own command.
  source: { module: string; command: string } | null;
};

// EXPLAIN QUERY PLAN's detail grammar, https://sqlite.org/eqp.html: a line
// reads "SCAN <table>" or "SEARCH <table> USING [COVERING] INDEX <name>",
// or "SEARCH <table> USING [INTEGER] PRIMARY KEY" when no sqlite_schema
// index names the access path (a WITHOUT ROWID table's own key, or a
// rowid-alias INTEGER PRIMARY KEY), or "USE TEMP B-TREE FOR ORDER BY" (or
// GROUP BY, or DISTINCT) when the plan sorts or groups outside any index.
// A trailing qualifier word ("EXISTS", "LEFT-JOIN") can follow either
// clause; the patterns below anchor only the start of the line, not its end,
// for that reason -- the same reason Engine.fullScans() anchors its own SCAN
// match that way. The name each pattern captures is the alias as the SQL
// wrote it, because that is what `detail` names; this function does not
// resolve it back to a table the way Engine.fullScans() does.
export function summarizePlan(rows: readonly PlanRow[]): OperationPlan {
  const scans: string[] = [];
  const searches: { table: string; index: string | null }[] = [];
  let tempBtree = false;
  for (const row of rows) {
    const detail = row.detail;
    if (detail.includes("USE TEMP B-TREE")) tempBtree = true;
    const scan = /^SCAN\s+(\S+)/.exec(detail);
    if (scan) {
      scans.push(unquote(scan[1]!));
      continue;
    }
    const indexed = /^SEARCH\s+(\S+)\s+USING\s+(?:COVERING\s+)?INDEX\s+(\S+)/.exec(detail);
    if (indexed) {
      searches.push({ table: unquote(indexed[1]!), index: unquote(indexed[2]!) });
      continue;
    }
    const byKey = /^SEARCH\s+(\S+)\s+USING\s+(?:INTEGER\s+)?PRIMARY\s+KEY\b/.exec(detail);
    if (byKey) searches.push({ table: unquote(byKey[1]!), index: null });
  }
  return { rows: [...rows], scans, searches, tempBtree };
}

// A full-table scan of a write statement (UPDATE, DELETE, or INSERT...
// SELECT), the same fact `Engine.fullScans()` reports for a select
// (typer.analyze(), typegen.ts, gates that call on `select && where`: no
// write plan item, including an assert's own INSERT...SELECT, was ever
// checked there). The WHERE gate here matches that one: a WHERE-less write
// (the example's `clear` commands) is meant to scan its table and reports
// nothing.
//
// `Engine.fullScans()` covers every alias the statement's own text
// declares. A parent-table write can also scan a *child* table for
// SQLite's own foreign-key check, and that child's name never appears in
// the write's text at all (measured: `delete from customers where id =
// :id`, with no index on `orders.customer_id`, plans `SCAN orders`
// alongside the parent's own indexed search). Engine.plan()'s SCAN rows
// carry that name unresolved, the same alias-or-table-name `detail` gives
// (ADR 0122); a name here that is not one of the statement's own declared
// aliases, and that is a real (non-virtual) table's name, is such a check.
export function writeScans(engine: Engine, sql: string): string[] {
  if (isSelect(sql) || !/\bwhere\b/i.test(sql)) return [];
  const out = new Set(engine.fullScans(sql));
  const aliases = aliasCandidates(sql);
  const tableNames = new Set(engine.tables().filter((t) => !t.virtual).map((t) => t.name));
  for (const row of engine.plan(sql)) {
    if (row.detail.includes("VIRTUAL TABLE")) continue;
    const scan = /^SCAN\s+(\S+)/.exec(row.detail);
    if (!scan) continue;
    const name = unquote(scan[1]!);
    if (!aliases.has(name) && tableNames.has(name)) out.add(name);
  }
  return [...out].sort();
}

export type BuildResult = {
  // The build engine's own SQLite version, and the version the release's
  // pinned workerd build ships. The CLI refuses an older engine before the
  // build starts (ADR 0145), so a difference here is a newer engine. It gets
  // a note instead of a failure, because a newer Node can ship a newer SQLite
  // before the pinned workerd does (ADR 0129).
  sqlite: string;
  workerdSqlite: string;
  sqliteNote: string | null;
  inspection?: { sqlite: string; workerdSqlite: string; operations: OperationInspection[] };
  // Per module: the statements this build added to and removed from the
  // generated file, so the CLI can say what changed.
  modules: { name: string; generatedPath: string; entries: number; changed: boolean; added: string[]; removed: string[]; ms: number }[];
  migration: { pending: boolean; statements: string[]; reason: string | null; drops?: DropIntent[]; renames?: Rename[]; renameCandidates?: RenameRepair[]; rebuilds?: RebuildRecord[]; views?: ViewRecord[] };
  // The bundle of the migration files a Durable Object imports. It is a
  // generated file too: the build rewrites it when a migration file changed,
  // and a check reports it stale. `path` is null when there are no files.
  index: { path: string | null; changed: boolean };
  // Statements whose plan scans a table in full despite a WHERE clause.
  scans: { module: string; sql: string; tables: string[] }[];
  // The tables each query of a readsAll module reads. Only there: another
  // module reads its own tables and the keys of its foreign keys.
  reads: { module: string; query: string; tables: string[] }[];
  // An included command's (ADR 0127) parameter that no statement or assert
  // of the including module's own plan items names: the pairing that ties
  // it to the including row is the including module's job (commands.md),
  // and this is the build's way of pointing at a plan that never does it.
  notes: { module: string; command: string; parameter: string; included: { module: string; command: string } }[];
  // The whole build, so the module times can be compared with the rest.
  ms: number;
};

export type Loaded = { config: Config; configDir: string; modules: Module[] };

// The module files, imported. A generated file that is missing gets a stub
// before the import, so a module imports before the first build (ADR 0025,
// ADR 0040): the stub of every listed module before any module is
// imported, since a module may import a module listed after it; and the
// stub a config that imports a module asks for. A check that writes
// nothing stops at a missing generated file instead.
export async function load(configPath: string, write = true): Promise<Loaded> {
  const absolute = resolve(configPath);
  if (!existsSync(absolute)) {
    throw new BuildError(`${configPath} does not exist (${absolute}). Run: npx solarsql init <module>, or pass the path of an existing solarsql.config.ts.`, undefined,
      "Run `npx solarsql init <module>`, or pass the path of an existing solarsql.config.ts.");
  }
  const configDir = dirname(absolute);
  const stubbed: string[] = [];
  const config = (await importConfig(absolute, write, stubbed, configPath)).default as Config | undefined;
  if (!config || !Array.isArray(config.modules) || typeof config.migrations !== "string") {
    throw new BuildError(`${configPath} must export default config({ modules: [...], migrations: "..." })`);
  }
  const library = config.library ?? "solarsql";
  const listed = config.modules.map((entry) => {
    const mc: ModuleConfig = typeof entry === "string" ? { dir: entry } : entry;
    return { mc, dir: resolve(configDir, mc.dir) };
  });
  for (const { dir } of listed) {
    const name = basename(dir);
    const source = join(dir, "module.ts");
    if (!existsSync(source)) throw new BuildError(`module ${name}: ${source} does not exist`);
    const generatedPath = join(dir, GENERATED_FILE);
    if (!existsSync(generatedPath)) {
      if (!write) throw new BuildError(`module ${name}: ${generatedPath} is missing. Run: npx solarsql build ${shellArgument(configPath)}`, undefined, `Run \`npx solarsql build ${shellArgument(configPath)}\`.`);
      writeGeneratedFile(generatedPath, emitStub(library));
    }
  }
  // A module the config imports but does not list would keep its stub for
  // ever, since no build fills it: the stub goes, and the message names the
  // entry to add. The other stubs get the library specifier, known now.
  // Node names the file by its real path, and the configuration may sit
  // under a symbolic link, so the comparison is between real paths.
  const unlisted = stubbed.filter((path) => !listed.some((l) => realpathSync(l.dir) === realpathSync(dirname(path))));
  for (const path of unlisted) unlinkSync(path);
  if (unlisted[0] !== undefined) {
    const dir = dirname(unlisted[0]);
    throw new BuildError(`module ${basename(dir)}: ${basename(absolute)} imports it, and it is not in modules. Add ${JSON.stringify(`./${relative(realpathSync(configDir), dir).split("\\").join("/")}`)} to modules.`);
  }
  for (const path of stubbed) writeGeneratedFile(path, emitStub(library));
  const modules: Module[] = [];
  for (const { mc, dir } of listed) {
    const name = basename(dir);
    const source = join(dir, "module.ts");
    const tables: string[] = [];
    const indexes: string[] = [];
    const searches: string[] = [];
    const views: string[] = [];
    const triggers: string[] = [];
    const statements = new Map<string, string>();
    const statementUses = new Map<string, string[]>();
    const readStatements = new Set<string>();
    const use = (key: string, location: string): void => {
      statementUses.set(key, [...(statementUses.get(key) ?? []), `${source}: ${location}`]);
    };
    const statement = (key: string, sql: string, role: "read" | "plan", location: string): void => {
      use(key, location);
      if (role === "read") readStatements.add(key);
      try { statements.set(key, catalogStatement(sql, role)); }
      catch (error) { throw withLocations(error, [`${source}: ${location}`], sql); }
    };
    const queries: Module["queries"] = [];
    const commands: Module["commands"] = [];
    // One file exports the schema, the queries, and the commands (ADR 0033).
    const importStarted = performance.now();
    const exports = await importFresh(source);
    const importMs = performance.now() - importStarted;
    for (const [catalog, value] of Object.entries(exports)) {
      const v = value as (Table | Index | Search | View | Trigger | { kind: "queries"; entries: Record<string, Query<string, never>> } | { kind: "commands"; entries: Record<string, Command<never, never>> }) | null;
      if (!v || typeof v !== "object" || !("kind" in v)) continue;
      if (v.kind === "table") tables.push(v.sql);
      if (v.kind === "index") indexes.push(v.sql);
      if (v.kind === "search") searches.push(v.sql);
      if (v.kind === "view") views.push(v.sql);
      if (v.kind === "trigger") triggers.push(v.sql);
      if (v.kind === "queries") {
        for (const [entry, q] of Object.entries(v.entries)) {
          statement(q.sql, q.sql, "read", `query ${catalog}.${entry}`);
          queries.push({ name: q.name, sql: q.sql });
        }
      }
      if (v.kind === "commands") {
        for (const [cname, c] of Object.entries(v.entries)) {
          const included = (c.included ?? []).map((i) => ({ ...i }));
          commands.push({ name: cname, catalog, plan: c.plan, returns: c.returns, included });
          const isIncluded = (position: number): boolean => included.some((i) => position >= i.from && position < i.to);
          for (const [position, item] of c.plan.entries()) {
            // An item in an included range (ADR 0127) is the owner
            // module's own statement, typed and boundary-checked under the
            // owner: registering it here too would make this module a
            // false ownership candidate for it, and would run the owner's
            // statement through this module's checkBoundary a second time,
            // under this module's own, different, permissions.
            if (isIncluded(position)) continue;
            const key = typeof item === "string" ? item : item.predicate;
            statement(key, typeof item === "string" ? item : assertStatement(item.name, item.predicate), "plan",
              `command ${catalog}.${cname}, plan item ${position + 1}${typeof item === "string" ? "" : `, assert ${item.name}`}`);
          }
          if (c.returns !== null) {
            statement(c.returns, c.returns, "read", `command ${catalog}.${cname}, returns`);
          }
        }
      }
    }
    modules.push({ name, dir, importMs, readsAll: mc.readsAll ?? false, tables, indexes, searches, views, triggers, statements, statementUses, readStatements, queries, commands });
  }
  return { config, configDir, modules };
}

// The configuration file, imported. It may import a module through its
// public.ts, and the module imports its generated file, which a fresh
// clone lacks. Node names the file it cannot find; when that file is the
// generated file of a module, the build writes the stub and imports again.
// The same path twice means the stub did not help, and the error stands.
async function importConfig(absolute: string, write: boolean, stubbed: string[], configPath: string): Promise<Record<string, unknown>> {
  for (;;) {
    try {
      return await importFresh(absolute);
    } catch (e) {
      const missing = missingGeneratedFile(e);
      if (missing === null || stubbed.includes(missing)) throw e;
      const name = basename(dirname(missing));
      if (!write) throw new BuildError(`module ${name}: ${missing} is missing. Run: npx solarsql build ${shellArgument(configPath)}`, undefined, `Run \`npx solarsql build ${shellArgument(configPath)}\`.`);
      // The library specifier is in the config, which has not loaded yet;
      // load() rewrites the stub once it has. The import is type-only, so
      // the specifier does not matter for this import.
      writeGeneratedFile(missing, emitStub("solarsql"));
      stubbed.push(missing);
    }
  }
}

// The path of the generated file an import could not find, when the error
// is that and a module.ts sits beside the file; else null.
function missingGeneratedFile(e: unknown): string | null {
  if (!e || typeof e !== "object" || (e as { code?: unknown }).code !== "ERR_MODULE_NOT_FOUND") return null;
  const url = (e as { url?: unknown }).url;
  if (typeof url !== "string" || !url.startsWith("file:")) return null;
  const path = fileURLToPath(url);
  if (basename(path) !== GENERATED_FILE || !existsSync(join(dirname(path), "module.ts"))) return null;
  return path;
}

// The statements of `after` that `before` lacks, and the other way round,
// in their own order. A reader of the CLI output sees the change without a
// second look at the generated file.
export function keyDiff(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const b = new Set(before);
  const a = new Set(after);
  return { added: after.filter((k) => !b.has(k)), removed: before.filter((k) => !a.has(k)) };
}

async function importFresh(path: string): Promise<Record<string, unknown>> {
  // A query string defeats the module cache, so a second build in the same
  // process sees the files as they are now.
  const url = `${pathToFileURL(path).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return (await import(url)) as Record<string, unknown>;
}

// The declared schema: every table and index of every module, plus the
// guard table and its trigger.
// Tables first, then indexes, search tables, views, and triggers, since a
// view reads tables and a trigger body may write a search table.
export function declaredDdl(modules: readonly Module[]): string[] {
  return [
    ...modules.flatMap((m) => m.tables),
    ...modules.flatMap((m) => m.indexes),
    ...modules.flatMap((m) => m.searches),
    ...modules.flatMap((m) => m.views),
    ...modules.flatMap((m) => m.triggers),
    ...GUARD_DDL,
  ];
}

// A foreign key declared DEFERRABLE INITIALLY DEFERRED resolves at the
// enclosing transaction's commit, not at the write that violates it.
// pragma_foreign_key_list (facts.ts's foreignKeys) never carries this
// modifier, so the check works from the table's own declared SQL text.
// Only the exact three-token sequence counts: NOT DEFERRABLE, a bare
// DEFERRABLE, and DEFERRABLE INITIALLY IMMEDIATE are all SQLite's ordinary
// immediate behavior and must not be refused (measured in node:sqlite:
// only DEFERRABLE INITIALLY DEFERRED defers a foreign-key exception past
// the writing transactionSync closure). A plain substring match on
// "deferrable" would also refuse a column merely named `deferrable`.
function deferredForeignKeyDeclaration(sql: string): { column: string } | { constraint: string } | null {
  const isDeferredInitiallyDeferred = (text: string): boolean => {
    const t = significant(tokenize(text));
    return t.some((tok, i) => isKeyword(tok, "deferrable") && isKeyword(t[i + 1], "initially") && isKeyword(t[i + 2], "deferred"));
  };
  const defs = definitions(sql);
  if (!defs) return null;
  for (const [name, def] of defs.columns) if (isDeferredInitiallyDeferred(def)) return { column: name };
  for (const constraint of defs.constraints) if (isDeferredInitiallyDeferred(constraint)) return { constraint };
  return null;
}

export async function build(configPath: string, options: BuildOptions = {}): Promise<BuildResult> {
  const buildStarted = performance.now();
  const write = options.write ?? true;
  const loaded = await load(configPath, write);
  return buildLoaded(loaded, options, buildStarted);
}

// build()'s own check body. migration() calls this on a configuration it
// has already loaded itself, so a schema or command change that would fail
// build() also fails migration() before a migration file exists (ADR
// 0096), without importing the configuration file a second time: the
// import's own side effects (a `process.on` listener, for one, in a test
// harness) would otherwise run twice.
async function buildLoaded(loaded: Loaded, options: BuildOptions, buildStarted = performance.now()): Promise<BuildResult> {
  const write = options.write ?? true;
  const { config, configDir, modules } = loaded;
  const library = config.library ?? "solarsql";
  checkImports(modules);
  resolveIncludes(modules);
  checkAssertCollisions(modules);
  checkAssertParamBudget(modules);

  // Ownership: one module per table.
  const owner = new Map<string, Module>();
  // The table's own declared SQL text, keyed by table name, for the one
  // check below (deferred foreign keys) that pragma_foreign_key_list
  // cannot answer and so must read the original CREATE TABLE string.
  const declaredTableSql = new Map<string, string>();
  for (const m of modules) {
    for (const sql of m.tables) {
      const placement = schemaPlacement(sql);
      if (placement) throw new BuildError(`module ${m.name}: table() ${placement}`, sql);
      const c = created(sql);
      if (!c || c.kind !== "table") throw new BuildError(`module ${m.name}: table() needs one CREATE TABLE statement`, sql);
      const other = owner.get(c.name);
      if (other) throw new BuildError(`table ${c.name} is declared by module ${other.name} and by module ${m.name}`);
      owner.set(c.name, m);
      declaredTableSql.set(c.name, sql);
    }
    for (const sql of m.indexes) {
      const placement = schemaPlacement(sql);
      if (placement) throw new BuildError(`module ${m.name}: index() ${placement}`, sql);
      const c = created(sql);
      if (!c || c.kind !== "index") throw new BuildError(`module ${m.name}: index() needs one CREATE INDEX statement`, sql);
    }
    for (const sql of m.searches) {
      const placement = schemaPlacement(sql);
      if (placement) throw new BuildError(`module ${m.name}: search() ${placement}`, sql);
      const c = created(sql);
      if (!c || c.kind !== "virtual" || !/\busing\s+fts5\s*\(/i.test(sql)) throw new BuildError(`module ${m.name}: search() needs one CREATE VIRTUAL TABLE ... USING fts5(...) statement`, sql);
      const other = owner.get(c.name);
      if (other) throw new BuildError(`table ${c.name} is declared by module ${other.name} and by module ${m.name}`);
      owner.set(c.name, m);
    }
    for (const sql of m.views) {
      const placement = schemaPlacement(sql);
      if (placement) throw new BuildError(`module ${m.name}: view() ${placement}`, sql);
      const c = created(sql);
      if (!c || c.kind !== "view") throw new BuildError(`module ${m.name}: view() needs one CREATE VIEW statement`, sql);
    }
  }
  // An index sits on a table of its own module: it is part of that table's
  // shape, and the migration of the owner carries it.
  for (const m of modules) {
    for (const sql of m.indexes) {
      const target = indexTarget(sql);
      if (!target) throw new BuildError(`module ${m.name}: index() needs one CREATE INDEX statement with ON <table>`, sql);
      const o = owner.get(target.table);
      if (o !== m) throw new BuildError(`module ${m.name}: index ${target.name} is on ${target.table}, which ${o ? `module ${o.name} owns` : "no module declares"}. An index belongs to the module of its table.`, sql);
    }
  }
  // A trigger sits on a table or a view of its own module.
  const viewOwner = new Map<string, Module>();
  for (const m of modules) for (const sql of m.views) viewOwner.set(created(sql)!.name, m);
  for (const m of modules) {
    for (const sql of m.triggers) {
      const placement = schemaPlacement(sql);
      if (placement) throw new BuildError(`module ${m.name}: trigger() ${placement}`, sql);
      const t = triggerTarget(sql);
      if (!t) throw new BuildError(`module ${m.name}: trigger() needs one CREATE TRIGGER statement with BEFORE, AFTER, or INSTEAD OF, an event, and ON <table or view>`, sql);
      const o = owner.get(t.table) ?? viewOwner.get(t.table);
      if (o !== m) throw new BuildError(`module ${m.name}: trigger ${t.name} is on ${t.table}, which ${o ? `module ${o.name} owns` : "no module declares"}. A trigger belongs to the module of its table or view.`, sql);
    }
  }

  // A module's schema objects, applied to the engine one at a time instead
  // of all at once (declaredDdl's old flat list): a rename that breaks a
  // module's two triggers and its search table used to stop the build at
  // the first of the three, so a fix cost three builds instead of one (ADR
  // pending). Each object's failure is recorded, in the same
  // { message, sql, at } shape as a statement failure, and construction
  // continues with the next object. A table's own failure is the one
  // exception: every later object of that module (its other tables, its
  // indexes, its search tables, its views, its triggers) would fail only
  // because the table under them is missing, so those are skipped and
  // counted in one line instead of reported one by one.
  const schemaFailuresByModule = new Map<string, { message: string; sql: string; at: string[]; kind: "schema" | "statement" }[]>();
  // A module whose table failed: its later objects are skipped, not applied.
  const tableCascadeFailed = new Set<string>();
  // The statements that applied so far, so a failed statement's connection
  // (the Engine constructor closes whatever `database` it is given, on its
  // own failure, since it owns the connection) can be rebuilt without it.
  const applied: string[] = [];
  let engine = new Engine([]);

  const moduleSource = (m: Module): string => join(m.dir, "module.ts");

  const recordSchemaFailure = (m: Module, at: string, message: string, sql: string): void => {
    const location = `${moduleSource(m)}: ${at}`;
    const list = schemaFailuresByModule.get(m.name) ?? [];
    list.push({ message: `${columnsHint(engine, sql, message)}\n  at: ${location}`, sql, at: [location], kind: "schema" });
    schemaFailuresByModule.set(m.name, list);
  };

  const applyDdl = (m: Module, sql: string, at: string): boolean => {
    try {
      const declaration = created(sql);
      if (declaration?.kind === "table" || declaration?.kind === "trigger") refuseTransactionEndingSchemaConflict(sql, declaration.kind);
      engine = new Engine([sql], engine.db);
      applied.push(sql);
      return true;
    } catch (e) {
      engine = new Engine(applied);
      recordSchemaFailure(m, at, `module ${m.name}: ${at}: ${(e as Error).message}`, sql);
      return false;
    }
  };

  // Tables first, across every module: a foreign key may name a table a
  // later module declares, and SQLite does not validate a REFERENCES
  // target at CREATE TABLE, so table order across modules does not matter.
  for (const m of modules) {
    let failedTable: string | null = null;
    let skippedTables = 0;
    for (const sql of m.tables) {
      const name = created(sql)!.name;
      if (failedTable) { skippedTables++; continue; }
      if (!applyDdl(m, sql, `table ${name}`)) failedTable = name;
    }
    if (failedTable) {
      tableCascadeFailed.add(m.name);
      const skipped = skippedTables + m.indexes.length + m.searches.length + m.views.length + m.triggers.length;
      if (skipped > 0) {
        const list = schemaFailuresByModule.get(m.name)!;
        list[list.length - 1]!.message += `\n  skipped: ${skipped} objects of module ${m.name} after table ${failedTable} failed`;
      }
    }
  }
  // Then indexes, search tables, views, and triggers, in the order
  // declaredDdl always used: an index or a trigger sits on a table of its
  // own module (checked above), and a view may read a table of any module,
  // so every module's tables apply before any module's view does.
  for (const m of modules) {
    if (tableCascadeFailed.has(m.name)) continue;
    for (const sql of m.indexes) applyDdl(m, sql, `index ${created(sql)!.name}`);
  }
  for (const m of modules) {
    if (tableCascadeFailed.has(m.name)) continue;
    for (const sql of m.searches) applyDdl(m, sql, `search ${created(sql)!.name}`);
  }
  for (const m of modules) {
    if (tableCascadeFailed.has(m.name)) continue;
    for (const sql of m.views) {
      const name = created(sql)!.name;
      if (!applyDdl(m, sql, `view ${name}`)) continue;
      // A CREATE VIEW is not compiled at CREATE, so a function call or a
      // stale column in its body is only ever checked here, by preparing a
      // select against it -- the same statement checkBoundary below
      // inspects for table accesses.
      const select = `select * from ${quoteIdent(name)}`;
      try {
        try { engine.prepare(select); }
        catch (e) { throw new BuildError(`module ${m.name}: view ${name}: ${(e as Error).message}`, sql); }
        checkBoundary(engine, m, owner, configDir, select, `view ${name}`);
      } catch (e) {
        const diagnostic = e as BuildError;
        recordSchemaFailure(m, `view ${name}`, diagnostic.message, diagnostic.sql ?? sql);
      }
    }
  }
  for (const m of modules) {
    if (tableCascadeFailed.has(m.name)) continue;
    for (const sql of m.triggers) {
      const name = created(sql)!.name;
      if (!applyDdl(m, sql, `trigger ${name}`)) continue;
      try {
        checkTriggerBoundary(engine, m, owner, configDir, sql);
      } catch (e) {
        const diagnostic = e as BuildError;
        recordSchemaFailure(m, `trigger ${name}`, diagnostic.message, diagnostic.sql ?? sql);
      }
    }
  }
  try {
    engine = new Engine(GUARD_DDL, engine.db);
  } catch (e) {
    throw new BuildError(`schema: ${(e as Error).message}`);
  }

  try {
    const brands = new Map<string, Brand>();
    const tables = engine.tables();
    const byName = new Map(tables.map((t) => [sqliteName(t.name), t]));
    for (const t of tables) {
      const pk = t.columns.filter((c) => c.pk > 0);
      const m = owner.get(t.name);
      if (!m || t.virtual) continue;
      if (pk.length === 0) throw new BuildError(`table ${t.name} has no primary key. Declare one: id text primary key not null.`);
      // A STRICT table makes its primary key NOT NULL by itself, so the id
      // brand is never nullable (ADR 0018, ADR 0029).
      if (!t.strict) {
        throw new BuildError(`table ${t.name} is not STRICT. Add \`strict\` after the closing parenthesis, so the engine rejects a value that does not match the declared type.`);
      }
      // pragma_foreign_key_list echoes whatever a REFERENCES clause
      // declares, with no check that the target resolves. SQLite itself
      // only validates a foreign key against real rows at write time, so a
      // stale or misspelled target would otherwise pass every build check
      // here, apply cleanly as a migration, and only fail on the table's
      // first write in production.
      for (const fk of t.foreignKeys) {
        const target = byName.get(sqliteName(fk.table));
        if (!target) throw new BuildError(`table ${t.name} has a foreign key to ${fk.table}, which no module declares. Fix the table name, or declare the missing table.`);
        // An omitted column list resolves to the target's own primary key.
        const targetColumn = fk.to ?? target.columns.find((c) => c.pk > 0)?.name ?? null;
        if (!targetColumn || !target.columns.some((c) => sqliteName(c.name) === sqliteName(targetColumn!))) {
          throw new BuildError(`table ${t.name} has a foreign key to ${fk.table}(${fk.to ?? "its primary key"}), which has no such column. Fix the column name, or declare it on ${fk.table}.`);
        }
      }
      // A DEFERRABLE INITIALLY DEFERRED foreign key resolves at commit, not
      // at the write that violates it. D1 and the Durable Object adapter
      // cannot classify that failure the way an immediate foreign key's
      // failure is classified: on D1, run() falls through to an
      // unclassified throw; on a Durable Object, run()'s caller observes a
      // false success before the platform discards the response and resets
      // storage. Fixing either target's classification is possible but
      // rejected: a D1-only diagnostics fix would not reach the Durable
      // Object's false success, and giving run() the per-call
      // pragma_foreign_key_check scan migrate() already has would cost
      // every command to guard a shape this declaration-time refusal
      // already prevents.
      const deferred = declaredTableSql.has(t.name) ? deferredForeignKeyDeclaration(declaredTableSql.get(t.name)!) : null;
      if (deferred) {
        const where = "column" in deferred ? `column ${deferred.column}` : `table constraint \`${deferred.constraint}\``;
        throw new BuildError(
          `table ${t.name} declares a foreign key as DEFERRABLE INITIALLY DEFERRED (${where}). D1 and the Durable Object adapter cannot classify or catch a violation of it: it surfaces as an opaque platform error, or, on a Durable Object, as a false success the caller cannot detect before the platform resets storage. Declare the key immediate instead (SQLite's own default: omit DEFERRABLE, or write NOT DEFERRABLE or DEFERRABLE INITIALLY IMMEDIATE), and order the command's plan to insert the referenced row first. solarsql's own generated migrations use \`pragma defer_foreign_keys = on\` for a rebuild, but that is a session-scoped pragma, not a permanent schema declaration, and this refusal does not apply to it.`,
        );
      }
      // Id is a string contract. Other primary keys retain their storage type.
      if (pk.length === 1 && pk[0]!.type.toUpperCase() === "TEXT") brands.set(t.name, { table: t.name, column: pk[0]!.name, typeName: brandName(t.name), module: m.name });
    }
    const typer = new Typer(engine, brands);
    const brandModule = new Map([...brands.values()].map((b) => [b.typeName, b.module]));
    const results: BuildResult["modules"] = [];
    const scans: BuildResult["scans"] = [];
    const reads: BuildResult["reads"] = [];
    const notes: BuildResult["notes"] = [];
    const operations: OperationInspection[] = [];
    // Every statement failure across every module, so a rename that breaks
    // five statements is one build, not five (ADR pending). A module with a
    // failure skips its own tail below (checkCommands, the readsAll reads,
    // and the generated write): those all assume every statement typed.
    const failures: { message: string; sql: string; at: string[]; kind: "schema" | "statement" }[] = [];
    // Every module's own typed entries, by key, built up as modules type in
    // config order (resolveIncludes already required an included range's
    // owner to come first). An including command's checkCommands, and
    // inspect's provenance entries, read an included range's Analysis from
    // its owner here instead of retyping it under the including module.
    const entriesByModule = new Map<string, Map<string, Analysis>>();

    for (const m of modules) {
      // A module whose schema failed to build is not typed at all: every
      // statement would fail against a table, view, or search table that is
      // not there, and that failure would say nothing the schema failure
      // above did not already say.
      const schemaFailed = schemaFailuresByModule.get(m.name);
      if (schemaFailed) {
        schemaFailed[schemaFailed.length - 1]!.message += `\n  statements of module ${m.name} not checked until its schema builds`;
        continue;
      }
      const entries: { key: string; analysis: Analysis; returning: boolean }[] = [];
      const used = new Set<string>();
      // A DELETE (or WITH ... DELETE) plan item with RETURNING is the one
      // write whose rows the adapter keeps (ADR 0135): its reply already
      // holds the deleted rows, so commands() can use it as the command's
      // row source in place of `returns`. Recorded per key so emitGenerated
      // can mark the entry and checkCommands can refuse a command that
      // pairs it with a second row source.
      const returningKeys = new Set<string>();
      const typeStarted = performance.now();
      let moduleFailed = false;
      for (const [key, sql] of m.statements) {
        let analysis: Analysis;
        try {
          // The typer's own prepare, and its refusals for a shape SQLite's
          // raw prepare error does not name (ADR 0138), run before this
          // read-only precheck's own engine.accesses(sql) call, which also
          // prepares: prepared first, a statement the typer refuses (a
          // rule and a remedy) would otherwise surface here as SQLite's own
          // raw message instead, since engine.accesses does not know the
          // typer's own refusals. A command plan item (never in
          // readStatements) already reached the typer first; this makes a
          // queries()/returns entry match it.
          analysis = typer.analyze(sql, m.name);
          if (m.readStatements.has(key) && engine.accesses(sql).some((access) => ["insert", "update", "delete"].includes(access.action))) {
            throw new BuildError("A query or returns must not write to the database.", sql);
          }
          // A plan item's own rows are never collected at run time; only a
          // command's `returns` clause, or (ADR 0135) a DELETE item's own
          // RETURNING reply, is. Any other write plan item with its own
          // RETURNING clause would silently drop that data, so refuse it
          // here. A select/values plan item is unaffected: it is a
          // documented, valid plan item on its own terms.
          if (!m.readStatements.has(key) && !isSelect(sql) && analysis.returnsRows) {
            const target = engine.accesses(sql).find((access) => access.action === "insert" || access.action === "update" || access.action === "delete");
            if (target?.action !== "delete") {
              throw new BuildError("A plan item's RETURNING clause is discarded at run time. Move the read into the command's `returns` field instead.", sql);
            }
            // A subquery in the RETURNING list that reads the delete's own
            // target table sees the table mid-delete: SQLite documents that
            // value as indeterminate (lang_returning.html section 2.2), so
            // it is refused rather than typed as if it were stable.
            if (target.table && returningReadsTargetTable(sql, target.table)) {
              throw new BuildError(`the RETURNING clause reads ${quoteIdent(target.table)} again in a subquery, while a row of it is being deleted. Its value there is indeterminate. Read it before the DELETE instead.`, sql);
            }
            returningKeys.add(key);
          }
          checkBoundary(engine, m, owner, configDir, sql);
        } catch (error) {
          const diagnostic = withLocations(error, m.statementUses.get(key)!, sql);
          const failedSql = diagnostic.sql ?? sql;
          failures.push({ message: columnsHint(engine, failedSql, diagnostic.message), sql: failedSql, at: [...diagnostic.locations], kind: "statement" });
          moduleFailed = true;
          continue;
        }
        for (const b of analysis.brands) used.add(b);
        if (analysis.scans.length > 0) scans.push({ module: m.name, sql: key, tables: analysis.scans });
        const written = writeScans(engine, sql);
        if (written.length > 0) scans.push({ module: m.name, sql: key, tables: written });
        entries.push({ key, analysis, returning: returningKeys.has(key) });
      }
      if (moduleFailed) continue;
      const typeMs = performance.now() - typeStarted;
      if (m.readsAll) {
        const analysisBySql = new Map(entries.map((entry) => [entry.key, entry.analysis]));
        for (const query of m.queries) reads.push({ module: m.name, query: query.name, tables: analysisBySql.get(query.sql)!.reads });
      }
      entriesByModule.set(m.name, new Map(entries.map((e) => [e.key, e.analysis])));
      checkCommands(m, entries, entriesByModule, notes);
      if (options.inspect) {
        for (const { key, analysis } of entries) {
          operations.push({ module: m.name, sql: key, locations: m.statementUses.get(key)!, params: analysis.params,
            columns: analysis.columns, origins: engine.columns(analysis.sql), accesses: engine.accesses(analysis.sql), reads: analysis.reads,
            plan: isSelect(analysis.sql) ? summarizePlan(engine.plan(analysis.sql)) : null, source: null });
        }
        // An included item, expanded into this module's own command: the
        // same statement the owner already typed and reported above (with
        // source: null), shown again here with the including command's own
        // provenance, so `inspect` on this module's command needs no
        // second look at the owner's module to see what it runs.
        for (const c of m.commands) {
          for (const range of c.included) {
            const ownerEntries = entriesByModule.get(range.module!);
            if (!ownerEntries) continue;
            for (const item of c.plan.slice(range.from, range.to)) {
              const key = typeof item === "string" ? item : item.predicate;
              const analysis = ownerEntries.get(key)!;
              operations.push({ module: m.name, sql: key, locations: m.statementUses.get(key) ?? [`${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name} includes ${range.name}`],
                params: analysis.params, columns: analysis.columns, origins: engine.columns(analysis.sql), accesses: engine.accesses(analysis.sql), reads: analysis.reads,
                plan: isSelect(analysis.sql) ? summarizePlan(engine.plan(analysis.sql)) : null, source: { module: range.module!, command: range.name } });
            }
          }
        }
      }
      const importedBrands = new Map<string, string[]>();
      for (const b of used) {
        const from = brandModule.get(b);
        if (!from || from === m.name) continue;
        const ownerDir = modules.find((x) => x.name === from)!.dir;
        const publicPath = join(ownerDir, "public.ts");
        if (!existsSync(publicPath) || !publicExports(readFileSync(publicPath, "utf8")).has(b)) {
          throw new BuildError(`module ${m.name} uses ${b} of module ${from}, and ${from}/public.ts does not export it. Add: export type { ${b} } from "./solarsql.generated.ts";`);
        }
        let specifier = relative(m.dir, publicPath).split("\\").join("/");
        if (!specifier.startsWith(".")) specifier = `./${specifier}`;
        importedBrands.set(specifier, [...(importedBrands.get(specifier) ?? []), b]);
      }
      const text = emitGenerated({
        library,
        module: m.name,
        ownBrands: [...brands.values()].filter((b) => b.module === m.name).sort((a, b) => a.table.localeCompare(b.table)),
        importedBrands: [...importedBrands].map(([specifier, names]) => ({ specifier, names })),
        entries,
      });
      const generatedPath = join(m.dir, GENERATED_FILE);
      // The keys of the file as it is now come from importing it: load()
      // wrote a stub when it was missing, so the import always succeeds.
      const before = Object.keys(((await importFresh(generatedPath)) as { generated?: Record<string, unknown> }).generated ?? {});
      const { added, removed } = keyDiff(before, entries.map((e) => e.key));
      const changed = readFileSync(generatedPath, "utf8") !== text;
      if (changed && write) writeGeneratedFile(generatedPath, text);
      results.push({ name: m.name, generatedPath, entries: entries.length, changed, added, removed, ms: Math.round(m.importMs + typeMs) });
    }

    // Schema failures first, in module order, then statement failures: a
    // module's schema always builds before its statements are typed, so its
    // failures read the same way.
    const allFailures = [...modules.flatMap((m) => schemaFailuresByModule.get(m.name) ?? []), ...failures];
    if (allFailures.length > 0) throw new StatementFailures(allFailures);

    const migration = migrationStatus(configDir, config, modules);
    const index = await migrationsIndex(resolve(configDir, config.migrations), write);
    const sqlite = String(engine.db.prepare("select sqlite_version() as version").get()!.version);
    const sqliteNote = sqlite === WORKERD_SQLITE_VERSION ? null
      : `the build engine runs SQLite ${sqlite}; the release's pinned workerd build runs ${WORKERD_SQLITE_VERSION}. A node() value (REAL through json_array/json_object and CAST digit count; STRICT generated-column enforcement) or a full-scan note can differ. See README Requirements.`;
    const inspection = options.inspect ? { sqlite, workerdSqlite: WORKERD_SQLITE_VERSION, operations } : undefined;
    return { modules: results, migration, index, scans, reads, notes, sqlite, workerdSqlite: WORKERD_SQLITE_VERSION, sqliteNote, ms: Math.round(performance.now() - buildStarted), ...(inspection ? { inspection } : {}) };
  } finally {
    engine.close();
  }
}

// The names an owner's public.ts makes available to another module: an
// identifier inside an `export type { ... }` or `export { ... }` list (its
// external name, after `as` when the list renames it), or the name of an
// `export type <Name> = ...` declaration. A regex over the statements, not
// a TypeScript parse: public.ts is a short, hand-written file (ADR 0128).
function publicExports(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const item of match[1]!.split(",")) {
      const name = item.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  for (const match of text.matchAll(/export\s+type\s+(\w+)\s*=/g)) names.add(match[1]!);
  return names;
}

// A module imports another module through its public.ts only (ADR 0008).
// The check reads the import and export specifiers of the module's own
// files. The generated file is the build's own, and it now imports the id
// types of other modules through their public.ts too, the same door as
// every hand-written file (ADR 0128, which amends ADR 0025's earlier
// exception for the generated file).
function checkImports(modules: readonly Module[]): void {
  for (const m of modules) {
    for (const file of readdirSync(m.dir).filter((f) => f.endsWith(".ts") && f !== GENERATED_FILE).sort()) {
      const text = readFileSync(join(m.dir, file), "utf8");
      for (const match of text.matchAll(/\b(?:from|import)\s*["']([^"']+)["']/g)) {
        const specifier = match[1]!;
        if (!specifier.startsWith(".")) continue;
        const target = resolve(m.dir, specifier);
        const other = modules.find((o) => o !== m && (target === o.dir || target.startsWith(o.dir + sep)));
        if (other && basename(target) !== "public.ts") {
          throw new BuildError(`module ${m.name}: ${file} imports ${specifier}. Module ${other.name} shows public.ts; import from there.`);
        }
      }
    }
  }
}

// ADR 0127: a plan item may be another module's exported command. The
// build resolves each included range's owner -- the module whose own
// statement set (m.statements, which load() never adds an included item's
// keys to) contains every key of the range -- and requires that module to
// come before the including one in `modules`, the same order a public
// import across modules already requires.
function resolveIncludes(modules: readonly Module[]): void {
  for (const m of modules) {
    for (const c of m.commands) {
      for (const range of c.included) {
        const at = `${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name} includes ${range.name}`;
        // A command whose own plan already includes another command: the
        // range's statements would then belong to more than one owner, and
        // the from/to range this build works with covers only one level.
        // Include the inner commands directly instead of through the
        // in-between command.
        if (range.nested) {
          throw new BuildError(`command ${m.name}.${c.name} includes ${range.name}, which itself includes a command; include the inner commands directly.\n  at: ${at}`);
        }
        const keys = c.plan.slice(range.from, range.to).map((item) => (typeof item === "string" ? item : item.predicate));
        const candidates = modules.filter((o) => keys.length > 0 && keys.every((k) => o.statements.has(k)));
        if (candidates.length === 0) {
          throw new BuildError(`command ${m.name}.${c.name} includes ${range.name}, whose statements no module owns.\n  at: ${at}`);
        }
        if (candidates.length > 1) {
          throw new BuildError(`command ${m.name}.${c.name} includes ${range.name}, whose statements more than one module owns: ${candidates.map((o) => o.name).join(", ")}.\n  at: ${at}`);
        }
        const owner = candidates[0]!;
        if (modules.indexOf(owner) > modules.indexOf(m)) {
          throw new BuildError(`command ${m.name}.${c.name} includes ${range.name}: module ${owner.name} must come before module ${m.name} in modules.\n  at: ${at}`);
        }
        range.module = owner.name;
      }
    }
  }
}

// An assert statement (ADR 0086 amendment) binds the
// invocation token as its own value, appended after the predicate's own
// named parameters, so D1 and a Durable Object's 100-bound-value prepare
// limit (limits.md) leaves 99 slots for the predicate. The build types the
// predicate alone, with no placeholder for the token (assertStatement()
// called with no token), so a predicate at 100 named parameters would pass
// here and still fail on every engine once the token is appended at run
// time; refusing it here keeps every engine behaving the same.
function checkAssertParamBudget(modules: readonly Module[]): void {
  for (const m of modules) {
    for (const c of m.commands) {
      for (const [position, item] of c.plan.entries()) {
        if (typeof item === "string") continue;
        const count = namedParams(item.predicate).names.length;
        if (count > 99) {
          throw new BuildError(
            `command ${m.name}.${c.name}: assert ${JSON.stringify(item.name)}'s predicate names ${count} parameters. An assert statement binds a run-time token as its own value, leaving 99 slots for the predicate; give it 99 or fewer.\n  at: ${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name}`,
          );
        }
      }
    }
  }
}

// Assert names must be unique across a command's whole expanded plan (ADR
// 0127), own items and an included command's items together: two asserts
// of the same name would make CommandResult's `assert` field ambiguous
// about which one failed.
function checkAssertCollisions(modules: readonly Module[]): void {
  for (const m of modules) {
    for (const c of m.commands) {
      const seen = new Map<string, number>();
      for (const [position, item] of c.plan.entries()) {
        if (typeof item === "string") continue;
        const label = (i: number): string => {
          const range = c.included.find((r) => i >= r.from && i < r.to);
          return range ? `${range.name}'s plan item ${i + 1 - range.from}` : `this command's plan item ${i + 1}`;
        };
        const prior = seen.get(item.name);
        if (prior !== undefined) {
          throw new BuildError(
            `command ${m.name}.${c.name}: assert name ${JSON.stringify(item.name)} is used twice: ${label(prior)} and ${label(position)}.\n  at: ${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name}`,
          );
        }
        seen.set(item.name, position);
      }
    }
  }
}

// A module may touch its own tables, the primary key of a table its foreign
// keys reference, the foreign key columns of tables that reference its own
// (a delete from a parent table reads them), the guard table, and
// everything when it reads all.
// Tables outside the declared schema (json_each, pragma_*) are not checked.
// `subject` names what is checked when it is not the statement itself: a
// view, read whole, or a trigger body, seen through a statement that fires
// it. `via` keeps the accesses of one trigger only.
function checkBoundary(engine: Engine, m: Module, owner: Map<string, Module>, configDir: string, sql: string, subject?: string, via?: string): void {
  for (const a of engine.accesses(sql)) {
    if (a.action === "function" || a.action === "other" || !a.table) continue;
    if (via !== undefined && a.via !== via) continue;
    const table = a.table;
    const o = owner.get(table);
    if (!o || table === GUARD_TABLE || o === m) continue;
    if (a.action === "read" && m.readsAll) continue;
    if (a.action === "read" && a.column && (isReferencedKey(engine, m, table, a.column) || isReferencingKey(engine, m, owner, table, a.column))) continue;
    const what = a.action === "read" ? `reads ${table}.${a.column}` : a.action === "insert" ? `inserts into ${table}` : a.action === "update" ? `updates ${table}` : `deletes from ${table}`;
    const who = subject ? `module ${m.name}: ${subject}` : `module ${m.name}`;
    if (a.action === "read") {
      throw new BuildError(`${who} ${what}. Module ${o.name} owns ${table}. Use its public.ts, or declare readsAll for a report module.`, subject ? undefined : sql);
    }
    const catalog = o.commands[0]?.catalog ?? "its commands catalog";
    const ownerDir = `./${relative(configDir, o.dir).split("\\").join("/")}`;
    throw new BuildError(
      `${who} ${what}. Module ${o.name} owns ${table}: add a command to ${ownerDir}/module.ts (catalog ${catalog}) and export it from its public.ts.`,
      subject ? undefined : sql,
    );
  }
}

// The engine compiles a trigger body with the statement that fires it, and
// the authorizer reports the body's accesses with the trigger's name. So a
// statement of the trigger's event is prepared, and the accesses it
// reports through the trigger are checked. An `update of c1, c2` trigger
// is compiled only when the statement sets one of those columns, so the
// statement sets the first of them.
function checkTriggerBoundary(engine: Engine, m: Module, owner: Map<string, Module>, configDir: string, sql: string): void {
  const t = triggerTarget(sql)!;
  const table = quoteIdent(t.table);
  const column = t.columns[0] ?? engine.firstSettableColumn(t.table);
  if (column === null) throw new BuildError(`module ${m.name}: trigger ${t.name}: ${t.table} has no column to set`, sql);
  const set = quoteIdent(column);
  const firing = t.event === "insert" ? `insert into ${table} default values` : t.event === "delete" ? `delete from ${table}` : `update ${table} set ${set} = ${set}`;
  // The engine checks a trigger body when it compiles the body into a
  // statement, not at CREATE TRIGGER, so its message arrives here.
  // checkBoundary below reads this same compile's table accesses through
  // engine.accesses(), a permissive authorizer that never denies a
  // function; engine.prepare() first, with the deny authorizer, is what
  // catches a trigger body's own disallowed function call. Without it, an
  // orphan trigger (no plan item fires it) would never be prepared with a
  // deny authorizer at all (ADR 0114).
  try {
    engine.prepare(firing);
    checkBoundary(engine, m, owner, configDir, firing, `trigger ${t.name}`, t.name);
  } catch (e) {
    if (e instanceof BuildError) throw e;
    throw new BuildError(`module ${m.name}: trigger ${t.name}: ${(e as Error).message}`, sql);
  }
}

function isReferencedKey(engine: Engine, m: Module, table: string, column: string): boolean {
  for (const sql of m.tables) {
    const c = created(sql)!;
    const t = engine.table(c.name);
    if (t.foreignKeys.some((f) => f.table === table && f.to === column)) return true;
  }
  return false;
}

// The engine checks a delete from, or an update of the key of, a parent
// table by reading the foreign key columns of every child, in whichever
// module the child lives.
function isReferencingKey(engine: Engine, m: Module, owner: Map<string, Module>, table: string, column: string): boolean {
  return engine.table(table).foreignKeys.some((f) => f.from === column && owner.get(f.table) === m);
}

// Whether a DELETE's own RETURNING list contains a subquery that reads the
// delete's own target table again (lang_returning.html section 2.2: that
// value is indeterminate, since rows are being removed as the statement
// runs). aliasCandidates walks every FROM/JOIN/UPDATE/INSERT-target entry at
// any depth inside the clause text, so a subquery nested inside another
// subquery inside RETURNING is caught the same way a top-level one is. A
// bare column reference in RETURNING (`returning id, value`) never appears
// here: it has no FROM/JOIN entry of its own, only a subquery does.
function returningReadsTargetTable(sql: string, table: string): boolean {
  const clause = returningClause(sql);
  if (!clause) return false;
  for (const candidates of aliasCandidates(clause).values()) {
    for (const candidate of candidates) {
      if (candidate !== null && sqliteName(candidate) === sqliteName(table)) return true;
    }
  }
  return false;
}

// Rules a plan must follow: one type per parameter name across the plan,
// and changes() only right after the statement it measures. A parameter
// the build could not place in one statement (SqlValue) takes the type,
// and the JSON encoding, of its typed use elsewhere in the plan, so the
// command's parameter object has one type and every statement binds the
// value the same way.
// An included command's own statements (ADR 0127) are typed under their
// owner, not under `m`, so `entriesByModule` (every module's own entries,
// filled as modules type in config order) supplies their Analysis; that
// analysis is the owner's own object, so a SqlValue refinement here can
// only be detected, not written back into the owner's already-emitted
// generated file -- a real gap, accepted because a statement an included
// command runs is typically typed by its own column already, and a plan
// that still needs cross-module refinement can give the statement its own
// type or split it, the existing remedy this function already offers.
function checkCommands(m: Module, entries: readonly { key: string; analysis: Analysis; returning: boolean }[], entriesByModule: ReadonlyMap<string, ReadonlyMap<string, Analysis>>, notes: BuildResult["notes"]): void {
  const byKey = new Map(entries.map((e) => [e.key, e.analysis]));
  const returningKeys = new Set(entries.filter((e) => e.returning).map((e) => e.key));
  // ADR 0135: a command's row source is `returns`, or its own DELETE ...
  // RETURNING plan item, never both, and never two such items. An included
  // command's own row source is not a candidate here: ADR 0127 already
  // drops an included item's `returns`, and an included row-source item
  // follows the same rule (its rows run as an ordinary write and are
  // dropped), so it never competes with the including command's own source.
  for (const c of m.commands) {
    const own = c.plan.filter((_, i) => !c.included.some((r) => i >= r.from && i < r.to));
    const ownReturningKeys = own.map((item) => (typeof item === "string" ? item : item.predicate)).filter((key) => returningKeys.has(key));
    const sources = [...(c.returns ? [c.returns] : []), ...ownReturningKeys];
    if (sources.length > 1) {
      throw withLocations(
        new BuildError(`command ${m.name}.${c.name} has more than one row source: ${sources.join(", ")}. A command has at most one of \`returns\` or a DELETE ... RETURNING plan item.`),
        [`${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name}`, ...sources.flatMap((key) => m.statementUses.get(key) ?? [])],
      );
    }
  }
  // A command whose included range's owner module itself failed to type
  // (schema or statement failure) is skipped here: that failure is already
  // in the build's own failures list, and this command's own checks would
  // otherwise crash on the missing owner entries rather than add anything.
  const skipped = new Set<string>();
  for (const c of m.commands) {
    for (const range of c.included) {
      if (!entriesByModule.has(range.module!)) skipped.add(c.name);
    }
  }
  for (const c of m.commands) {
    if (skipped.has(c.name)) continue;
    for (const range of c.included) {
      const owned = entriesByModule.get(range.module!)!;
      for (const item of c.plan.slice(range.from, range.to)) {
        const key = typeof item === "string" ? item : item.predicate;
        if (!byKey.has(key)) byKey.set(key, owned.get(key)!);
      }
    }
  }
  // ADR 0127 leaves the pairing between an included command's parameter and
  // the including row to the including plan's own asserts (commands.md);
  // that pairing is not typed, so the build can only point at a parameter
  // no own statement or assert names, not refuse it.
  for (const c of m.commands) {
    if (skipped.has(c.name)) continue;
    const ownNames = new Set<string>();
    for (const [i, item] of c.plan.entries()) {
      if (c.included.some((r) => i >= r.from && i < r.to)) continue;
      const key = typeof item === "string" ? item : item.predicate;
      for (const p of byKey.get(key)!.params) ownNames.add(p.name);
    }
    if (c.returns) for (const p of byKey.get(c.returns)!.params) ownNames.add(p.name);
    for (const range of c.included) {
      const includedNames = new Set<string>();
      for (const item of c.plan.slice(range.from, range.to)) {
        const key = typeof item === "string" ? item : item.predicate;
        for (const p of byKey.get(key)!.params) includedNames.add(p.name);
      }
      for (const name of includedNames) {
        if (!ownNames.has(name)) notes.push({ module: m.name, command: c.name, parameter: name, included: { module: range.module!, command: range.name } });
      }
    }
  }
  // Where a statement's parameter was refined, so two commands that share
  // the statement cannot pull it two ways.
  const refined = new Map<string, Map<string, { type: string; command: string }>>();
  for (const c of m.commands) {
    if (skipped.has(c.name)) continue;
    let failureKeys: string[] = [];
    try {
      const types = new Map<string, { type: string; encode: boolean; sql: string }>();
      const keys = [...c.plan.map((i) => (typeof i === "string" ? i : i.predicate)), ...(c.returns ? [c.returns] : [])];
      for (const key of keys) {
        for (const p of byKey.get(key)!.params) {
          const seen = types.get(p.name);
          if (seen && p.type === "SqlValue") continue;
          if (seen && seen.type === "SqlValue") {
            types.set(p.name, { type: p.type, encode: p.encode, sql: key });
            continue;
          }
          // One type is the other plus null: the statements agree on the
          // value and differ only on whether their own column accepts
          // NULL, so the command takes the not-null type (ADR 0148). A
          // value the NOT NULL column accepts always fits the nullable
          // one, so nothing the engine would have applied is refused, and
          // the plan needs no extra statement to copy the value across.
          if (seen && withoutNull(seen.type) === withoutNull(p.type)) {
            if (isNullable(seen.type)) types.set(p.name, { type: p.type, encode: p.encode, sql: key });
            continue;
          }
          if (seen && seen.type !== p.type) {
            failureKeys = [seen.sql, key];
            throw new BuildError(
              `command ${m.name}.${c.name}: parameter ${JSON.stringify(p.name)} is ${seen.type} in one statement and ${p.type} in another.\n  ${seen.sql}\n  ${key}`,
            );
          }
          types.set(p.name, { type: p.type, encode: p.encode, sql: key });
        }
      }
      for (const key of keys) {
        for (const p of byKey.get(key)!.params) {
          const t = types.get(p.name)!;
          if (p.type !== "SqlValue" || t.type === "SqlValue") continue;
          const earlier = refined.get(key)?.get(p.name);
          if (earlier && earlier.type !== t.type) {
            failureKeys = [key, t.sql];
            throw new BuildError(`parameter ${JSON.stringify(p.name)} of this statement is ${earlier.type} in command ${m.name}.${earlier.command} and ${t.type} in command ${m.name}.${c.name}. Give the statement a type of its own, or split it.`, key);
          }
          p.type = t.type;
          p.encode = t.encode;
          refined.set(key, new Map([...(refined.get(key) ?? []), [p.name, { type: t.type, command: c.name }]]));
        }
      }
      for (const [i, item] of c.plan.entries()) {
        if (typeof item === "string") continue;
        const previous = c.plan[i - 1];
        if (/\bchanges\s*\(/i.test(item.predicate) && (previous === undefined || typeof previous !== "string")) {
          failureKeys = [item.predicate];
          throw new BuildError(`command ${m.name}.${c.name}: assert ${item.name} uses changes(), which counts the statement right before it. Put it right after that statement.`);
        }
      }
      if (c.returns && /\bchanges\s*\(/i.test(c.returns)) {
        failureKeys = [c.returns];
        throw new BuildError(`command ${m.name}.${c.name}: the returns clause uses changes(), which counts the plan's last statement. Read the command's changes result instead.`);
      }
    } catch (error) {
      const locations = new Set([
        `${join(m.dir, "module.ts")}: command ${c.catalog}.${c.name}`,
        ...failureKeys.flatMap((key) => m.statementUses.get(key) ?? []),
      ]);
      throw withLocations(error, [...locations]);
    }
  }
}

// Keep the engine's message and SQL intact; catalog identity comes from the
// imported exports, which also covers dynamically constructed catalogs.
function withLocations(error: unknown, locations: readonly string[], sql?: string): BuildError {
  const diagnostic = error instanceof BuildError ? error : new BuildError(error instanceof Error ? error.message : String(error), sql);
  diagnostic.message += `\n  at: ${locations.join("\n  at: ")}`;
  diagnostic.locations.push(...locations);
  return diagnostic;
}

// A dropped or misspelled column breaks every statement that used it; the
// engine's own "no such column" carries no list of what is there instead, so
// this appends one for a table the failing statement's own text names. A
// query's own table set (its own module's tables plus what a public import
// exposes) is not recoverable from the parsed SQL alone without re-parsing
// every module's public.ts, so this checks every declared table instead --
// a table named in the SQL that the schema does not own is already refused
// elsewhere, and a coincidental word match only ever adds an extra, mostly
// harmless line.
function columnsHint(engine: Engine, sql: string, message: string): string {
  const firstLine = message.split("\n", 1)[0] ?? "";
  // A statement failure's own message starts with the engine's raw text
  // ("no such column: x"); a schema failure's is prefixed with "module m:
  // trigger t: " first (recordSchemaFailure, above), so this looks for the
  // fragment anywhere on the first line, not only at its start.
  if (!firstLine.includes("no such column:")) return message;
  const words = new Set((sql.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((w) => w.toLowerCase()));
  const lines = engine.tables()
    .filter((t) => !t.virtual && words.has(t.name.toLowerCase()))
    .map((t) => `  columns of ${t.name}: ${t.columns.map((c) => c.name).join(", ")}`);
  return lines.length > 0 ? `${message}\n${lines.join("\n")}` : message;
}

// Every statement failure of one build, in one run: a rename that breaks
// five statements costs one build instead of five. Each failure's message
// is the text withLocations() has always produced for one failure (plus,
// for a "no such column" failure, columnsHint()'s lines); this class joins
// them with a blank line so the human report and --json see every failure
// together. BuildError's own constructor appends "\n  in: <sql>" whenever
// `sql` is given, which would duplicate the line each failure already
// carries, so this calls super() with no sql and sets the field itself --
// `sql` is only readonly at compile time.
export class StatementFailures extends BuildError {
  readonly failures: { message: string; sql: string; at: string[]; kind: "schema" | "statement" }[];
  constructor(failures: readonly { message: string; sql: string; at: string[]; kind: "schema" | "statement" }[]) {
    super(failures.map((f) => f.message).join("\n\n"));
    this.name = "StatementFailures";
    (this as { sql?: string }).sql = failures[0]!.sql;
    this.locations.push(...failures[0]!.at);
    this.failures = [...failures];
  }
}

function migrationFiles(dir: string): { name: string; sql: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));
}

// index.ts follows the .sql files. The migration command writes both; a
// file edited by hand, or merged, would leave the Durable Object with other
// SQL than D1 gets, so the build keeps the two in step. A concurrent
// `solarsql migration` can add a file between this function's first read
// and its own write; the same lock migration() already holds for that
// write (ADR 0060) is reacquired here, and the read is repeated once
// inside it, so a build that raced a migration writes the migration's own
// result, not a snapshot from before it ran.
async function migrationsIndex(dir: string, write: boolean): Promise<BuildResult["index"]> {
  const files = migrationFiles(dir);
  if (files.length === 0) return { path: null, changed: false };
  const path = join(dir, "index.ts");
  const wanted = emitMigrationsIndex(files);
  const changed = !existsSync(path) || readFileSync(path, "utf8") !== wanted;
  if (!changed || !write) return { path, changed };
  return await withMigrationLock(dir, () => {
    const currentFiles = migrationFiles(dir);
    const currentWanted = emitMigrationsIndex(currentFiles);
    const stillChanged = !existsSync(path) || readFileSync(path, "utf8") !== currentWanted;
    if (stillChanged) writeGeneratedFile(path, currentWanted);
    return { path, changed: stillChanged };
  });
}

const emptyIntent: MigrationIntent = { drops: [], renames: [] };

function migrationStatus(configDir: string, config: Config, modules: readonly Module[], intent: MigrationIntent = emptyIntent): BuildResult["migration"] {
  const dir = resolve(configDir, config.migrations);
  const files = migrationFiles(dir);
  migrationSequence(files.map((f) => f.name));
  const current = applied(files.map((f) => f.sql), files.map((f) => f.name));
  const target = open(declaredDdl(modules));
  try {
    const plan = diff(introspect(current), introspect(target), intent.renames, intent.drops);
    if (plan.kind === "blocked") return { pending: true, statements: [], reason: plan.reason, ...(plan.drops ? { drops: plan.drops } : {}), ...(plan.renames ? { renames: plan.renames } : {}), ...(plan.renameCandidates ? { renameCandidates: plan.renameCandidates } : {}) };
    // build, build --check and migration all read this status, so a plan that
    // would not reach the declared schema stops each of them, including an
    // empty plan that leaves an object behind; migration stops before its
    // migration file exists.
    requireReplayReachesTarget(files.map((f) => f.sql), files.map((f) => f.name), plan.statements, plan.rebuilds ?? [], introspect(target), plan.views ?? []);
    return { pending: plan.statements.length > 0, statements: plan.statements, reason: null, ...(plan.rebuilds ? { rebuilds: plan.rebuilds } : {}), ...(plan.views ? { views: plan.views } : {}) };
  } finally {
    current.close();
    target.close();
  }
}

// Write the next migration file, and the bundle a Durable Object imports.
export async function migration(configPath: string, name: string, intent: MigrationIntent = emptyIntent): Promise<{ filename: string | null; path: string | null; statements: string[]; reason: string | null; drops?: DropIntent[]; renames?: Rename[]; renameCandidates?: RenameRepair[] }> {
  if (!/^[a-z0-9_]+$/.test(name)) throw new BuildError(`migration name must match [a-z0-9_]+: ${name}`);
  // build() enforces the module boundary, STRICT/primary-key, foreign-key
  // target, and command-plan rules before this function ever touches the
  // migrations directory. Loading the configuration once and running
  // build's own check body on that one load, write: false, means a
  // schema or command change that would fail build() also fails
  // migration() before a file exists, instead of only surfacing on a
  // later, separate build --check (ADR 0096). A second full import would
  // run the configuration's own import-time side effects twice.
  const loaded = await load(configPath);
  await buildLoaded(loaded, { write: false });
  const { config, configDir, modules } = loaded;
  const dir = resolve(configDir, config.migrations);
  mkdirSync(dir, { recursive: true });
  return await withMigrationLock(dir, () => {
    const files = migrationFiles(dir);
    migrationSequence(files.map(file => file.name));
    const status = migrationStatus(configDir, config, modules, intent);
    if (status.reason) return { filename: null, path: null, statements: [], reason: status.reason, ...(status.drops ? { drops: status.drops } : {}), ...(status.renames ? { renames: status.renames } : {}), ...(status.renameCandidates ? { renameCandidates: status.renameCandidates } : {}) };
    let filename: string | null = null;
    if (status.pending) {
      const file = nextMigrationFile(files.map(file => file.name), name, status.statements, status.rebuilds ?? [], status.views ?? []);
      writeNewMigration(dir, file);
      filename = file.filename;
    }
    writeGeneratedFile(join(dir, "index.ts"), emitMigrationsIndex(migrationFiles(dir)));
    return { filename, path: filename ? join(dir, filename) : null, statements: filename ? status.statements : [], reason: null };
  });
}
