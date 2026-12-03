// Responsibility: build-time statement roles and transaction containment.
// Boundary: runtime behavior of valid plans is covered by adapter tests.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { build } from "../src/build/build.ts";
import { fixtureDir, librarySpecifier } from "./fixture-dir.ts";

async function fixtureProject(prefix: string, module: (dir: string) => string, rejects: boolean | RegExp): Promise<void> {
  const dir = fixtureDir(prefix);
  try {
    mkdirSync(join(dir, "items"));
    writeFileSync(join(dir, "items/module.ts"), module(dir));
    const config = join(dir, "solarsql.config.ts");
    writeFileSync(config, 'export default { modules: ["./items"], migrations: "./migrations" };');
    if (rejects) await assert.rejects(build(config), rejects instanceof RegExp ? rejects : /module\.ts:.*(?:query|command)/s);
    else await build(config);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function project(body: string, rejects: boolean | RegExp): Promise<void> {
  return fixtureProject("solarsql-role-", dir => `import { table, queries, commands, assert } from ${JSON.stringify(librarySpecifier(join(dir, "items")))};
import { generated } from "./solarsql.generated.ts";
export const items = table("create table items(id text primary key not null, value text not null) strict");
${body}`, rejects);
}

async function schemaProject(body: string, rejects: boolean | RegExp): Promise<void> {
  return fixtureProject("solarsql-schema-role-", dir => `import { table, trigger } from ${JSON.stringify(librarySpecifier(join(dir, "items")))};
${body}`, rejects);
}

for (const sql of ["delete from items", "update items set value='x' returning id", "with x as (select id from items) delete from items"]) {
  test(`query refuses ${sql}`, () => project(`export const q = queries(generated, { bad: ${JSON.stringify(sql)} });`, true));
  test(`returns refuses ${sql}`, () => project(`export const c = commands(generated, { bad: { plan: ["select id from items"], returns: ${JSON.stringify(sql)} } });`, true));
}
for (const sql of ["COMMIT", "BEGIN", "ROLLBACK", "SAVEPOINT s", "PRAGMA user_version=1", "create table escape(x)", "update items set value='x'; delete from items"]) {
  test(`plan refuses ${sql}`, () => project(`export const c = commands(generated, { bad: { plan: [${JSON.stringify(sql)}] } });`, true));
}
test("shared SQL must satisfy each catalog role", () => project(`const sql = "delete from items";
export const c = commands(generated, { change: { plan: [sql] } });
export const q = queries(generated, { bad: sql });`, true));
test("assert predicate cannot append a statement", () => project(`export const c = commands(generated, { bad: { plan: [assert("guard", "1); delete from items; --")] } });`, true));
for (const sql of ["insert into items (id, value) values ('a','b') returning id", "update items set value='x' where id='a' returning id"]) {
  test(`plan refuses ${sql}`, () => project(`export const c = commands(generated, { bad: { plan: [${JSON.stringify(sql)}] } });`, /RETURNING clause is discarded/));
}

test("plan allows a DELETE ... RETURNING item (ADR 0135)", () => project(`export const c = commands(generated, { good: { plan: ["delete from items where id = :id returning id, value"] } });`, false));
test("plan allows a WITH ... DELETE ... RETURNING item", () => project(`export const c = commands(generated, { good: { plan: ["with x as (select 1) delete from items where id = :id returning id, value"] } });`, false));
test("a command with `returns` and a DELETE ... RETURNING item refuses, naming both", () => project(`export const c = commands(generated, { bad: {
  plan: ["delete from items where id = :id returning id, value"],
  returns: "select id from items",
} });`, /more than one row source.*select id from items.*delete from items where id = :id returning id, value/s));
test("a command with two DELETE ... RETURNING items refuses, naming both", () => project(`export const c = commands(generated, { bad: { plan: [
  "delete from items where id = :id returning id",
  "delete from items where value = :value returning id",
] } });`, /more than one row source.*delete from items where id = :id returning id.*delete from items where value = :value returning id/s));
test("a RETURNING subquery on the DELETE's own target table refuses", () => project(`export const c = commands(generated, { bad: { plan: ["delete from items where id = :id returning id, cast((select count(*) from items) as integer)"] } });`, /indeterminate/));

for (const sql of [
  "insert or rollback into items (id, value) values ('a','b')",
  "update or rollback items set value='x'",
  "with x as (select 1) insert or rollback into items (id, value) values ('a','b')",
]) {
  test(`plan refuses ${sql}`, () => project(`export const c = commands(generated, { bad: { plan: [${JSON.stringify(sql)}] } });`, /OR ROLLBACK/));
}
for (const sql of [
  "insert or ignore into items (id, value) values ('a','b')",
  "insert or replace into items (id, value) values ('a','b')",
  "insert or abort into items (id, value) values ('a','b')",
  "insert or fail into items (id, value) values ('a','b')",
  "update or ignore items set value='x'",
]) {
  test(`plan still allows ${sql}`, () => project(`export const c = commands(generated, { good: { plan: [${JSON.stringify(sql)}] } });`, false));
}
test("plan still allows a bare select with output columns", () => project(`export const c = commands(generated, { good: { plan: ["select id from items"] } });`, false));

test("schema refuses ON CONFLICT ROLLBACK in a table constraint", () => schemaProject(
  `export const items = table("create table items(id text primary key not null, value text, unique(value) on conflict rollback) strict");`,
  /schema cannot use ON CONFLICT ROLLBACK/,
));
test("schema refuses RAISE(ROLLBACK, ...) in a trigger body", () => schemaProject(
  `export const items = table("create table items(id text primary key not null, value integer not null) strict");
export const guard = trigger("create trigger items_guard before insert on items when new.value < 0 begin select raise(rollback, 'negative'); end");`,
  /trigger cannot use RAISE\(ROLLBACK/,
));
test("schema leaves invalid WHEN columns to SQLite after the rollback check", () => schemaProject(
  `export const items = table("create table items(id text primary key not null, value integer not null, rollback integer not null) strict");
export const guard = trigger("create trigger items_guard after insert on items when new.value = 1 or rollback = 2 begin select 1; end");`,
  /no such column: rollback/,
));
test("schema permits OR ROLLBACK words in a valid trigger WHEN subquery", () => schemaProject(
  `export const items = table("create table items(id text primary key not null, value integer not null, rollback integer not null) strict");
export const guard = trigger("create trigger items_guard after insert on items when exists(select 1 from items where value = 1 or rollback = 2) begin select 1; end");`,
  false,
));
for (const statement of [
  "insert or rollback into log(k) values (new.id)",
  "update or rollback log set k = new.id",
]) {
  test(`schema refuses ${statement} in a trigger body`, () => schemaProject(
    `export const items = table("create table items(id text primary key not null) strict");
export const log = table("create table log(k text primary key not null) strict");
export const guard = trigger(${JSON.stringify(`create trigger items_guard after insert on items begin ${statement}; end`)});`,
    /trigger body cannot use OR ROLLBACK.*default \(ABORT\).*OR IGNORE/s,
  ));
}
test("CTEs, read plans, and quoted or commented semicolons remain valid", () => project(`
export const q = queries(generated, { good: "with x as (select id from items) select id from x; -- trailing ;" });
export const c = commands(generated, { good: { plan: [
  "select id from items",
  "with x as (select id from items) update items set value='a;b' where id in (select id from x); /* ; */"
], returns: "select id from items" } });`, false));

test('cross-statement type conflicts quote the generated parameter key', () => project(`
export const c=commands(generated,{ change:{ plan:[
  "update items set value=@id where :id=1",
  "update items set value=:id where @id=1"
]}});`, /parameter ":id" is number in one statement and string in another/));

// One array parameter carries one element shape (queries.md, "The type of
// a parameter"): a plan that reads the array as objects in one statement
// and as bare ids in another has to pass the ids as their own array.
test("one array parameter cannot hold two element shapes", () => project(`
export const c=commands(generated,{ replace:{ plan:[
  "delete from items where id in (select value ->> 'id' from json_each(:rows))",
  "insert into items (id, value) select value ->> 'id', value ->> 'text' from json_each(:rows)"
]}});`, /parameter "rows" is readonly \{ "id": SqlValue \| null \}\[\] in one statement and readonly \{ "id": ItemsId; "text": string \}\[\] in another/));

test("a flat :keys array beside the object array builds", () => project(`
export const c=commands(generated,{ replace:{ plan:[
  "delete from items where id in (select value from json_each(:keys))",
  "insert into items (id, value) select value ->> 'id', value ->> 'text' from json_each(:rows)"
]}});`, false));
