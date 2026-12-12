# solarsql

[![npm version](https://img.shields.io/npm/v/solarsql?logo=npm)](https://www.npmjs.com/package/solarsql)

solarsql は Cloudflare の D1 と Durable Objects で SQLite を使うための型付き SQL レイヤーです。
モジュールを 1 つずつ読むコーディングエージェントと、その作業をレビューする人を想定しています。
1.0 まではマイナーバージョンでも API が変わることがあります。
詳細は[変更履歴](CHANGELOG.md)を参照してください。

SQL を書くと、ビルド時に実際のエンジンに問い合わせて戻り値の型を生成します。
コマンドは SQL 文とアサーションの列で、どちらの環境でも 1 つのトランザクションとして実行され、失敗は値として返ります。
各テーブルはモジュールに属し、別のモジュールのテーブルにアクセスする文はビルド時にエラーになります。

既存の SQLite スキーマがある場合は、モジュールや識別子のルールを適用せずに DDL を使える[スキーマだけからのクエリ生成](skills/solarsql/references/analyze.md)から始めてください。
[SQL の変更手順](skills/solarsql/references/sql-workflow.md)では、クエリを CTE を使ったレポートに発展させ、生成された型の契約を修正し、保存済みの行でマイグレーションを予行演習します。

## プロジェクトを始める

```sh
npm install solarsql
npm install --save-dev typescript @types/node
npx solarsql init orders
node --test
```

`init` は `solarsql.config.ts` と、仮のテーブル、クエリカタログ、2 つのコマンド、node:sqlite 用テストを含む `modules/orders/` を作成します。
`tsconfig.json` がなければそれも作成します。
続いて初回ビルドを実行し、`migrations/0001_initial.sql` を生成します。
テーブルを自分のものに置き換え、`npx solarsql build` を実行して次のマイグレーションを書きます。
Worker は wrangler の init で作成し、そこからアダプターをインポートします。
ファイルは ES モジュールなので、`package.json` で type を指定する場合は `"type": "module"` にしてください。

## コードの構成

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

## 関連ドキュメント

使い方はエージェント向けのスキルにまとめています。
[skills/solarsql/SKILL.md](skills/solarsql/SKILL.md) に作業手順があり、参照先にルールが載っています。
スキルはパッケージに同梱されているので、プロジェクトの AGENTS.md から `node_modules/solarsql/skills/solarsql/SKILL.md` を参照してください。

| 目的 | 参照先 |
|---|---|
| テーブル、インデックス、ビュー、トリガー、検索テーブルの宣言と DDL から得られる型 | [schema.md](skills/solarsql/references/schema.md) |
| クエリの記述、パラメーターと列の型、リスト、行、任意の絞り込み、並べ替え、ページ分割、JSON、検索 | [queries.md](skills/solarsql/references/queries.md) |
| コマンドの記述、プラン、アサーション、`kind` ごとの結果、アクセス範囲 | [commands.md](skills/solarsql/references/commands.md) |
| 実行、アダプター、`all`／`first`／`run`／`batch`、監視、ID、モジュールのテスト | [running.md](skills/solarsql/references/running.md) |
| CLI、ビルド、設定、全メッセージと対処方法 | [build.md](skills/solarsql/references/build.md) |
| マイグレーションの内容と環境別の適用方法 | [migrations.md](skills/solarsql/references/migrations.md) |
| 実データのスナップショットでデプロイ前にマイグレーションを試す方法 | [rehearse.md](skills/solarsql/references/rehearse.md) |
| サンプルをデプロイしてリモートの D1 と Durable Object で実行する手順 | [deploy.md](skills/solarsql/references/deploy.md) |
| ビルド時の `node:sqlite` では検査されない D1 と Durable Object の制限 | [limits.md](skills/solarsql/references/limits.md) |

## 動作要件

ビルドには Node `^24.20.0 || >=26.7.0` と、node:sqlite で SQLite 3.53.4 以降が必要です。
これは Miniflare でリリースを検証する際のバージョンです（ADR 0129、0145）。
このリポジトリでは Node 24 と 26、および各系列の最低対応バージョンでテストします。
`node()` は同じ SQLite 要件を満たす Bun 1.4.3 以降でも動作しますが、CLI は対象外です（ADR 0147）。
他のランタイムでの挙動は [running.md](skills/solarsql/references/running.md#adapters) を参照してください。
2026 年 9 月 19 日の計測では node:sqlite（Node 26.7.0）と workerd（miniflare 5.20260828.0-alpha）はともに SQLite 3.53.4 を報告しました。
メジャー・マイナーバージョンが同じでも同じ式の結果が異なるビルドがあったため、ライブラリの CI ではバージョン文字列に加え、代表的な SQL 文の結果を node:sqlite、D1、Durable Object で比較します（`test/miniflare/sqlite-version.test.ts`）。
TypeScript は 5.8 以降が必要です。
`init` が生成する tsconfig は Node の型除去で実行可能な構文に制限する `erasableSyntaxOnly` を設定し、必要な `.ts` 拡張子付きインポートに対応します（`noEmit` 時は `allowImportingTsExtensions`、tsc で出力する場合は `rewriteRelativeImportExtensions`）。

## 設計

[docs/](docs/README.md) には設計上の判断と根拠となる計測結果を 1 件ずつ ADR にまとめています。
[example/](example/) は D1、Durable Object、node:sqlite でのテストに使うサンプルプロジェクトです。

## ライセンス

MIT

[English](README.md)
