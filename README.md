# solarsql

[![npm version](https://img.shields.io/npm/v/solarsql?logo=npm)](https://www.npmjs.com/package/solarsql)

A typed SQL layer for SQLite on Cloudflare, for D1 and Durable Objects.
It is written for a coding agent that reads one module at a time, and for the human who reviews the agent's work.
Before 1.0 a minor version may change the API; the [changelog](CHANGELOG.md) says what changed.

You write SQL. The build step asks the real engine what the SQL returns, and writes the types down.
A command is a list of statements and asserts that runs as one transaction on both targets, and a failure comes back as a value.
A module owns its tables, and the build step refuses a statement that reaches into another module's tables.

Have an existing SQLite schema? Start with [schema-only query generation](skills/solarsql/references/analyze.md), which accepts your DDL without module or identity rules.
The [SQL change walkthrough](skills/solarsql/references/sql-workflow.md) grows a query into a CTE report, repairs its generated contract, and rehearses a migration with stored rows.

## Start a project

```sh
npm install solarsql
npm install --save-dev typescript @types/node
npx solarsql init orders
node --test
```

`init` writes `solarsql.config.ts`, the module `modules/orders/` with a placeholder table, a query catalog, two commands, and a test on node:sqlite, and `tsconfig.json` when there is none.
Then it runs the first build and writes `migrations/0001_initial.sql`.
Replace the table with your own, run `npx solarsql build`, and write the next migration.
A Worker imports an adapter; wrangler's own init makes the Worker.
The files are ES modules, so `package.json` needs `"type": "module"` if it names a type at all.

## The shape

```
solarsql.config.ts
modules/
  orders/
    module.ts               the schema (tables, indexes, search tables, views, triggers), the queries, and the commands, as SQL strings
    public.ts               what other modules may import
    solarsql.generated.ts   written by `solarsql build`, committed
migrations/
  0001_initial.sql          written by `solarsql migration <name>`
  index.ts                  the same files, for a Durable Object
```

```ts
export const orderCommands = commands(generated, {
  confirm: {
    plan: [
      assert("has_lines", "exists (select 1 from order_lines where order_id = :id)"),
      "update orders set status = 'confirmed' where id = :id and status = 'draft'",
      assert("was_draft", "changes() = 1"),
    ],
    returns: "select id, customer_id, status, note from orders where id = :id",
  },
});

const result = await db.run(orderCommands.confirm, { id });
// { ok: true; rows: [...] } | { ok: false; kind: "assert"; assert: "has_lines" | "was_draft" } | { ok: false; kind: "unique"; ... }
```

## Read next

The usage documentation is a skill, written for an agent first: [skills/solarsql/SKILL.md](skills/solarsql/SKILL.md) is the workflow, and its references hold the rules.
The package ships it; in a project, point AGENTS.md at `node_modules/solarsql/skills/solarsql/SKILL.md`.

| To | Read |
|---|---|
| declare tables, indexes, views, triggers, search tables; the types the DDL gives | [schema.md](skills/solarsql/references/schema.md) |
| write a query; how a parameter and a column get their types; lists, rows, optional filters, sorting, paging, JSON, search | [queries.md](skills/solarsql/references/queries.md) |
| write a command: plans, asserts, results by `kind`, what a plan may touch | [commands.md](skills/solarsql/references/commands.md) |
| run it: the adapters, `all`/`first`/`run`/`batch`, observe, ids, a module's test | [running.md](skills/solarsql/references/running.md) |
| the CLI, the build, the config, and every message with its fix | [build.md](skills/solarsql/references/build.md) |
| what a migration holds, and how each target applies it | [migrations.md](skills/solarsql/references/migrations.md) |
| rehearse a migration against a snapshot of real data before you deploy it | [rehearse.md](skills/solarsql/references/rehearse.md) |
| deploy the example and run its steps on remote D1 and a Durable Object | [deploy.md](skills/solarsql/references/deploy.md) |
| the platform limits of D1 and a Durable Object that `node:sqlite` does not enforce at build time | [limits.md](skills/solarsql/references/limits.md) |

## Requirements

Node `^24.20.0 || >=26.7.0` runs the build, and its node:sqlite must run SQLite 3.53.4 or later, the SQLite that the release tests in Miniflare (ADR 0129, ADR 0145). The tests of this repository run on Node 24 and 26, and on each line's floor.
`node()` also runs on Bun 1.4.3 or later with the same SQLite floor; the CLI does not (ADR 0147). What `node()` and the CLI do on another runtime is in [running.md](skills/solarsql/references/running.md#adapters).
On 2026-09-19, node:sqlite (Node 26.7.0) reported SQLite 3.53.4 and workerd (miniflare 5.20260828.0-alpha) reported SQLite 3.53.4. The library's own CI compares node:sqlite, D1, and a Durable Object by the values of representative probe statements, not by version string alone: two SQLite builds sharing a major.minor were measured returning different values for the same expression (`test/miniflare/sqlite-version.test.ts`).
TypeScript 5.8 or later: the tsconfig `init` writes sets `erasableSyntaxOnly`, which is the syntax Node's type stripping runs, and reads the imports with a `.ts` extension that the stripping needs (`allowImportingTsExtensions` under `noEmit`, or `rewriteRelativeImportExtensions` when tsc emits).

## Design

The design decisions are in [docs/](docs/README.md), one ADR each, with the measurements they rest on.
The example project in [example/](example/) is the one the tests run on D1, on a Durable Object, and on node:sqlite.

## License

MIT

---

[Japanese](README.ja.md)
