// Responsibility: ADR 0148, a parameter that one statement of a command
// writes to a NOT NULL column and another writes to a nullable column of
// the same type. Three layers, because the rule spans three: the spelling
// typegen gives a nullable site, the command check in build.ts that reads
// that spelling back, and the type and the run a caller gets.
// Boundary: a parameter whose base types differ is still refused; the
// message's own wording is pinned in test/statement-contract.test.ts.
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { Engine } from "../src/build/facts.ts";
import { Typer, brandName, isNullable, withoutNull, type Brand } from "../src/build/typegen.ts";
import { build } from "../src/build/build.ts";
import { GUARD_DDL } from "../src/runtime/plan.ts";
import { commands, type Meta, type Params } from "../src/index.ts";
import { node } from "../src/node.ts";
import { fixtureDir, librarySpecifier } from "./fixture-dir.ts";

// --- the spelling the narrowing rests on ---

// One pair per shape a column type can take: each STRICT type, a CHECK
// list (a union, so the suffix lands after a "|" of its own), and a
// reference (a brand). `any` is in the list although its parameter type,
// SqlValue, already admits null: the pair still has to differ by the
// suffix alone, since build.ts reads the suffix, not the type's meaning.
const pairs = [
  ["i", "i_n"], ["t", "t_n"], ["r", "r_n"], ["b", "b_n"], ["a", "a_n"], ["k", "k_n"], ["ref", "ref_n"],
] as const;

test("a nullable column's parameter type is its NOT NULL twin plus the null suffix", () => {
  const engine = new Engine([
    "create table c (id text primary key not null) strict",
    `create table t (
      id text primary key not null,
      i integer not null, i_n integer,
      t text not null, t_n text,
      r real not null, r_n real,
      b blob not null, b_n blob,
      a any not null, a_n any,
      k text not null check (k in ('draft', 'sent')), k_n text check (k_n in ('draft', 'sent')),
      ref text not null references c(id), ref_n text references c(id)
    ) strict`,
  ]);
  try {
    const brands = new Map<string, Brand>([["c", { table: "c", column: "id", typeName: brandName("c"), module: "m" }]]);
    const typer = new Typer(engine, brands);
    const typeOf = (column: string) =>
      typer.analyze(`update t set ${column} = :v where id = :id`, "m").params.find((p) => p.name === "v")!.type;
    hegel.test((tc) => {
      const [notNull, nullable] = tc.draw(gs.sampledFrom(pairs));
      const strict = typeOf(notNull);
      const loose = typeOf(nullable);
      assert.equal(isNullable(strict), false);
      assert.equal(isNullable(loose), true);
      assert.equal(withoutNull(loose), strict);
    });
  } finally { engine.close(); }
});

// --- the build accepts the command and keeps each statement's own type ---

async function buildModule(body: string): Promise<string> {
  const dir = fixtureDir("solarsql-narrowing-");
  try {
    mkdirSync(join(dir, "rooms"));
    writeFileSync(join(dir, "rooms/module.ts"), `import { table, commands } from ${JSON.stringify(librarySpecifier(join(dir, "rooms")))};
import { generated } from "./solarsql.generated.ts";
export const rooms = table("create table rooms(id text primary key not null, last_touched_at integer not null, revealed_at integer, note text) strict");
${body}`);
    const config = join(dir, "solarsql.config.ts");
    writeFileSync(config, 'export default { modules: ["./rooms"], migrations: "./migrations" };');
    await build(config);
    return readFileSync(join(dir, "rooms/solarsql.generated.ts"), "utf8");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("one parameter writes a NOT NULL column and a nullable column of the same type in one command", async () => {
  const generated = await buildModule(`export const c = commands(generated, { touch: { plan: [
  "update rooms set last_touched_at = :now where id = :id",
  "update rooms set revealed_at = :now where id = :id"
] } });`);
  // Each statement keeps the type of its own column: the statement is the
  // contract, and the same statement can belong to a command that writes
  // nothing else. The command's own parameter is their intersection, which
  // the compile-time check below pins.
  assert.match(generated, /"update rooms set last_touched_at = :now where id = :id": \{\n    params: \{ now: number; id: RoomsId \};/);
  assert.match(generated, /"update rooms set revealed_at = :now where id = :id": \{\n    params: \{ now: number \| null; id: RoomsId \};/);
});

test("a parameter whose base types differ is still refused", async () => {
  await assert.rejects(buildModule(`export const c = commands(generated, { touch: { plan: [
  "update rooms set last_touched_at = :v where id = :id",
  "update rooms set note = :v where id = :id"
] } });`), /parameter "v" is number in one statement and string \| null in another/);
});

// --- the caller's type and one real run ---

const touchRoom = "update rooms set last_touched_at = :now where id = :id";
const revealRound = "update rounds set revealed_at = :now where room_id = :id";

type G = {
  [touchRoom]: { params: { now: number; id: string }; row: {} };
  [revealRound]: { params: { now: number | null; id: string }; row: {} };
};
const meta: Meta<G> = {
  [touchRoom]: { params: ["now", "id"], encode: [], json: [], reads: ["rooms"] },
  [revealRound]: { params: ["now", "id"], encode: [], json: [], reads: ["rounds"] },
};
const cmd = commands(meta, { reveal: { plan: [touchRoom, revealRound] } });

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type AssertTrue<T extends true> = T;
// The not-null statement decides the command's parameter, so a caller
// cannot pass null to a plan that writes a NOT NULL column.
type _notNull = AssertTrue<Equal<Params<typeof cmd.reveal>, { now: number; id: string }>>;

test("one not-null value from the caller reaches both columns", async () => {
  const raw = new DatabaseSync(":memory:");
  try {
    raw.exec([
      ...GUARD_DDL,
      "create table rooms (id text primary key not null, last_touched_at integer not null) strict",
      "create table rounds (id text primary key not null, room_id text not null, revealed_at integer) strict",
      "insert into rooms (id, last_touched_at) values ('r1', 0)",
      "insert into rounds (id, room_id) values ('n1', 'r1')",
    ].join(";\n"));
    const db = node(raw);
    assert.deepEqual(await db.run(cmd.reveal, { now: 1700, id: "r1" }), { ok: true, rows: [], changes: 2 });
    assert.deepEqual(raw.prepare("select last_touched_at from rooms").all().map((r) => ({ ...r })), [{ last_touched_at: 1700 }]);
    assert.deepEqual(raw.prepare("select revealed_at from rounds").all().map((r) => ({ ...r })), [{ revealed_at: 1700 }]);
  } finally { raw.close(); }
});
