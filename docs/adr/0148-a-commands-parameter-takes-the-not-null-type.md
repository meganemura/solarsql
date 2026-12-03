# ADR 0148: A command's parameter takes the not-null type

Status: accepted (2026-12-03). Narrows the refusal ADR 0051 and ADR 0052 kept for a parameter used at two typed sites, for the one pair that differs only by null.

## Context

A command's parameter is one value across the whole plan. The build types each statement on its own, then merges the types the statements give one name, and refuses a name that two statements type differently: `command <m>.<c>: parameter ":now" is number in one statement and number | null in another`.

A nullable column and a NOT NULL column of the same declared type are such a pair. One real plan wrote the same instant into both: `update room set last_touched_at = :now` on `last_touched_at integer not null`, and `update round set revealed_at = :now` on `revealed_at integer`. The build refused it, so the plan ran the not-null write first and copied the value into the second statement with a subselect, `(select last_touched_at from room)`. That is a statement whose only job is to carry a value the caller already holds, and it reads a row the plan had just written.

The two types are not in conflict. `number` is a subtype of `number | null`: every value the NOT NULL column accepts, the nullable column accepts too. The merged type the caller sees is already the intersection of the statements' own types, so TypeScript computes `number` for this pair without being told.

## Decision

When the two types a command's statements give one parameter differ only by the trailing ` | null`, the command takes the type without it. Nothing is refused, and no diagnostic is printed.

Each statement keeps the type of its own column in the generated file: a statement is the contract, and the same text can belong to a second command that writes nothing else. Only the command's own parameter narrows, and it narrows by the intersection the type system already gives it.

`isNullable` and `withoutNull` in `src/build/typegen.ts` read the suffix back, in the module that writes it, so the merge in `src/build/build.ts` does not spell nullability a second time.

A pair whose base types differ (`number` and `string | null`) is refused as before, with the same message. A parameter whose type is `SqlValue` still defers to a narrower one, as before; `SqlValue` already admits null, so an `any` column's pair is unaffected either way.

The rule is one-directional on purpose. It does not run on the other refusal next to it, the one for a statement that two commands refine differently (`parameter ":x" of this statement is ... in command A and ... in command B`). There, narrowing would take a nullable column's own statement and forbid the caller of command B from passing the null that B's plan accepts.

## Evidence

`test/parameter-narrowing.test.ts` covers the three layers the rule spans.

A property test draws a column pair from one table that declares both halves of every shape a column type can take: each STRICT type (`integer`, `text`, `real`, `blob`, `any`), a CHECK list, and a reference. For every pair, the nullable site's parameter type is the not-null site's plus ` | null`, which is the spelling the merge reads.

A build test writes a module whose command holds the two UPDATE statements above, builds it, and asserts that each statement keeps its own type in the generated file (`now: number` and `now: number | null`).

A compile-time assertion pins the caller's own type: `Params` of such a command is `{ now: number; id: string }`, so a caller cannot pass null. One run through `node()` writes 1700 into both columns from one value.

A refusal test keeps a pair whose base types differ failing, and `test/statement-contract.test.ts` still pins that message's wording.

## Consequences

- A plan that writes one value into a NOT NULL column and a nullable column of the same type builds. A plan that worked around the refusal with a copying statement can drop it; the workaround still builds, so nothing has to change.
- A caller of such a command may no longer pass null for that parameter. No call that the engine would have applied is refused: the plan writes a NOT NULL column.
- A project that upgrades and had this refusal gets a build that passes. The reverse cannot happen: this rule only removes a refusal.
