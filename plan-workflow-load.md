# 作業計画：`daab:workflow:load` を追加し、ワークフローのステップを別のファイルにまとめて共通で使えるようにする

- 作成日：2026-12-07
- 対象：daab-workflow（`develop`：`de82ed7`）
- 状態：承認済み（2026-12-07）。5章は、案のとおりに進める。
- このファイルは、履歴に残すためにコミットする。実装が終わったら削除する。

## 1. 背景

- daab-workflow は、イベントに一致したワークフローのうち、最初の1つだけを実行する。
- そのため、同じステップの並びを複数のワークフローで実行したいときは、今はステップを各ワークフローに複製するしかない。
  - 複製すると、変更のたびにすべての複製を直す必要があり、直し漏れが起きやすい。
- 共通のステップを1つのファイルにまとめ（ステップのライブラリ）、各ワークフローから読み込めるようにする。
  - 別のファイルのステップを実行時に読み込むアクション `daab:workflow:load` を追加する。

### 採らなかった方式：起動時に展開する（`include`）

- ステップに `include` を書き、起動時にファイルの内容を展開する方式も検討したが、採らない。
- ステップの `if` は、そのステップを実行するたびに評価する。一方で `include` は起動時に展開されるので、同じステップの中で、評価のタイミングが整合しない。
  - 起動時に展開するなら、トップレベルに書くべきもの。
  - 実行時に展開するなら、GitHub Actions のような呼び出しの形が合う。
- そこで、実行時にアクションとして読み込む方式にする。読み込むかどうかは、ほかのステップと同じく `if` で決まる。

## 2. 変更内容（`develop` から）

### 2.1 書き方

```yaml
- if: '{{ check.response.ok }}'      # 書かなくてもよい
  action: daab:workflow:load
  with:
    path: ./workflows/common/search-steps.yml
```

読み込まれる側のファイル

```yaml
steps:
  - id: search
    action: custom:actions/search
  - action: daab:message:text
    with: { text: '{{ search.response.text }}' }
```

### 2.2 動き

| 項目 | 動き |
|---|---|
| 読み込むタイミング | load のステップを実行したとき。`if` が偽なら、読み込まない（ほかのステップと同じく、`if` はそのステップで1回だけ評価する） |
| 挿入する位置 | load のステップの直後。読み込んだステップを実行したら、元の次のステップに進む |
| 挿入する先 | その実行のステップの並びだけ。ワークフローの定義は変えない（2.4） |
| 読み込まれる側の形 | `steps:` を含むオブジェクト。`steps` 以外のキー（`version`・`name`・`on`・`defaults`）は使わない。そのため、ワークフローファイルもそのまま読み込める |
| `id`・結果 | 読み込む側と共有する。読み込む前のステップの結果を参照でき、読み込んだステップの結果を後のステップで参照できる。重複しないようにするのは書き手の責任 |
| `exitFlow` | 読み込んだステップの `exitFlow` は、ワークフロー全体を終了する |
| `nowait` | 読み込んだステップは、そのステップに書いた値に従う。書いていなければ、読み込む側の `defaults` に従う |
| load のステップ自体 | ほかのアクションと同じく、`nowait`・`exitFlow`・`id` に従う。読み込んだステップへ続けて進むには、ほかのカスタムアクションと同じく `nowait: true`（または `defaults.nowait: true`）が必要。`id` を書くと、結果に読み込んだファイルのパスとステップの数が入る |
| 入れ子 | 読み込んだファイルの中でも `daab:workflow:load` を使える |
| パスの基準 | 実行時のカレントディレクトリ（5章の 1） |
| パスのテンプレート | 使える。ほかのアクションの `with` と同じく評価する |
| ファイルを読む回数 | load のステップを実行するたびに読む。読み込まれる側のファイルは、再起動しなくても変更が反映される（ワークフローファイルは、今までどおり再起動が必要） |
| 置き場所 | ワークフローとして読み込むのは、今の仕様どおり、フォルダ直下の `.yml`・`.yaml` だけ。読み込み専用のファイルは、サブフォルダ（例：`common/`）に置く |

### 2.3 エラー

次の場合は、ほかのアクションのエラーと同じく、ログを出してワークフローを終了する（今の `runCurrentStep` の `action.execute().catch(…)` の処理で扱う）。

- `with.path` がない、または空
- ファイルがない、YAML として読めない
- `steps:` のリストがない（ステップのリストだけを書いたファイルもエラー）
- ステップがオブジェクトでない
- 1回の実行のステップの数が上限を超えた（5章の 2）

### 2.4 実装

`daab:workflow:*` を、`daab:message:*` と同じ形の、新しい種類の組み込みアクションとして追加する。

| | `daab:message:*`（今） | `daab:workflow:*`（追加） |
|---|---|---|
| アクション名の定数 | `DefaultAction` | `WorkflowActionName` |
| 種類の判定 | `isDefaultAction` | `isWorkflowAction` |
| 実行するクラス | `MessageAction`（`action` で処理を分ける） | `WorkflowAction`（`action` で処理を分ける） |

- 名前の重なり：`develop` に `WorkflowAction` という名前はない（似た名前は、メソッドの `evaluateWorkflowAction` だけ）。外に公開しているのは `logger` と `workflow` だけ（`src/index.ts`）。
- 定数を `WorkflowAction` にしない理由：クラスの `switch` で定数を使うため、`src/actions.ts` に同じ名前の定数とクラスが並び、コンパイルエラーになる。

既存のコードの変更は、`src/engine.ts` の2か所だけ。`runCurrentStep`、保存・復元、ステップの判定（`currentStep`・`goNextStep`・`isLastStep`）、`reset()` は変更しない。

| ファイル | 内容 |
|---|---|
| `src/engine.ts` の `WorkflowContext.create` | 定義を浅く複製して渡す（`{ ...workflow }`） |
| `src/engine.ts` の `evaluateWorkflowAction` | `isWorkflowAction` なら、`WorkflowAction` を作って返す。その実行の定義（`this.workflow`）と、今のステップの位置（`this.stepIndex`）を渡す |
| `src/workflow.ts`（追加） | `WorkflowActionName`（`Load: 'daab:workflow:load'`）、`WorkflowActionType`、`isWorkflowAction`、`with` の型 `WorkflowActionWith` |
| `src/actions.ts`（追加） | `WorkflowAction` クラス：`execute()` は `action` で分けて、`action` ごとの private のメソッドを呼ぶだけにする。`Load` の処理（`load()`）では、ファイルを読んで検査し、渡された定義の `steps` に新しい配列を代入する。ファイルを読んで検査する関数 `readSteps` も、ここに置く |

```ts
// src/workflow.ts：DefaultAction・isDefaultAction と同じ形
export const WorkflowActionName = {
  Load: 'daab:workflow:load',
} as const;
export type WorkflowActionType = typeof WorkflowActionName[keyof typeof WorkflowActionName];

export function isWorkflowAction(s: string): s is WorkflowActionType {
  return !!s && Object.values(WorkflowActionName).some((a) => a === s);
}

// src/engine.ts：evaluateWorkflowAction に、種類の判定を1つ加える
if (isWorkflowAction(action)) {
  return new WorkflowAction(action, wstep.with as WorkflowActionWith, this.workflow, this.stepIndex);
}

// src/actions.ts：MessageAction と同じく、action で処理を分ける
export class WorkflowAction implements Action {
  constructor(
    readonly action: WorkflowActionType,
    readonly args: WorkflowActionWith,
    readonly workflow: Workflow,   // その実行の定義（create で浅く複製したもの）
    readonly stepIndex: number     // 今のステップの位置
  ) {}

  // action ごとの処理は、private のメソッドに分ける（MessageAction の createContent と同じ）
  async execute(): Promise<ActionResponse | undefined> {
    switch (this.action) {
      case WorkflowActionName.Load:
        return this.load();
    }
  }

  // daab:workflow:load：ファイルのステップを、今のステップの直後に挿入する
  private load(): ActionResponse {
    const loaded = readSteps(this.args.path);  // 読めない・形式が違うときは例外
    const steps = this.workflow.steps;
    this.workflow.steps = [
      ...steps.slice(0, this.stepIndex + 1),
      ...loaded,
      ...steps.slice(this.stepIndex + 1),
    ];
    return new ActionResponse({ path: this.args.path, count: loaded.length });
  }
}
```

今の `runCurrentStep` の処理がそのまま使えるもの

| 項目 | load での動き |
|---|---|
| エラー | `action.execute().catch(…)` でログを出し、ワークフローを終了する。別の `try`・`catch` は要らない |
| `isLastStep` | アクションの実行のあとに判定するので、挿入したあとの並びで判定される。最後のステップに load を置いても、読み込んだステップに進む |
| `nowait`・`exitFlow` | ほかのアクションと同じ規則で扱う |
| `id` | 結果（読み込んだファイルのパスとステップの数）が `data` に入る |

定義を浅く複製する理由

- 定義は、同じワークフローのすべての実行で共有している。トリガーから最初の入力待ちまで、`this.workflow` は共有している定義のオブジェクトそのもの（`createWorkflowContextByEvent` → `WorkflowContext.create`）。
- アクションは、渡された定義の `steps` に代入する。共有している定義がそのまま渡されると、定義が書き換わり、次の実行や同時に動いている実行にも、読み込んだステップが入ってしまう。
- 浅く複製しておけば、`steps` に新しい配列を代入しても、変わるのは複製の `steps` だけで、定義の配列はそのまま残る。`create` での浅い複製が、共有している定義を守る唯一の仕組みになるので、テストで確かめる（2.5）。
- 浅い複製でコピーするのは、一番上の5つのキー（`version`・`name`・`steps`・`on`・`defaults`）の参照だけ。`on`・`defaults`・`steps` の配列の中身は、定義と同じオブジェクトを参照する。
- 入力を待ったあとは、今までどおり JSON から作った複製になる。保存する JSON には定義全体が入っているので、挿入したステップもそのまま保存・復元される。
- `readonly` は、`this.workflow` そのものへの代入だけを止める。`steps` への代入はできるので、`private readonly workflow` は変えない。

`Object.create(定義)` で、定義をプロトタイプにする方法を使わない理由

- `JSON.stringify` は、オブジェクト自身のプロパティしか扱わない。状態を保存する JSON に、`version`・`name` などが入らなくなる。
- 入力を待ったあと、`WorkflowContext.restore` の `Workflows.validate` が通らなくなり、load を使わないワークフローも続きを実行できなくなる。

### 2.5 テスト（`src/engine.test.ts` に追加）

一時フォルダにファイルを作り、`Workflows.init` で読み込んで、ステップを実行する。

- load のステップの直後に、読み込んだステップを実行し、そのあと元の次のステップに進む
- 最後のステップに load を置いても、読み込んだステップを実行する
- `if` が偽なら、読み込まない
- load のステップに `id` を書くと、読み込んだファイルのパスとステップの数が入る
- 読み込んだファイルの中で、さらに読み込める
- 読み込んだステップの `exitFlow` で、ワークフロー全体が終わる
- 読み込んだステップは、読み込む側の `defaults.nowait` に従う。読み込まれる側の `defaults` は使われない
- パスのテンプレートが評価される
- 実行のあとも、定義のステップの数が変わらない
- 同じワークフローを2回続けて実行しても、2回目に読み込んだステップが重複しない
- 2つの実行を交互に進めても、互いに影響しない
- 入力を待ったあと（JSON から戻したあと）も、読み込んだステップから続きを実行できる
- 2.3 の各エラーで、ログを出してワークフローが終わり、後のステップは実行されない。ユーザーの「今のワークフロー」も消え、次のメッセージで新しくワークフローが始まる

既存のテスト（27件）と型チェック（`tsc`）も通ることを確かめる。

### 2.6 SPEC.md

SPEC.md は英語なので、英語で書く。

- 「Built-in Workflow Actions」の節を追加し、`daab:workflow:load` の書き方・動き・エラーを書く（2.1〜2.3 の内容）。続けて実行するには `nowait: true` が必要なことも書く
- パスの基準が、`daab:message:file` の `path` と同じく、実行時のカレントディレクトリであることを明記する

### 2.7 既存のワークフローへの影響

- `daab:workflow:load` を使わないワークフローの動きは、変わらない。
  - 変わるのは、定義を浅く複製して渡すことだけ。実行中に定義を書き換える処理は今はないので、動きは同じ。
- バージョン番号（`0.1.0`）は変えない。
- `daab:workflow:load` を使うワークフローは、この変更より前の daab-workflow では動かない。
  - 前の daab-workflow は `daab:workflow:load` を知らないため、`evaluateWorkflowAction` で「Action is not implemented.」の例外になる。
  - この例外は `action.execute().catch(…)` の外で起きるので、ワークフローが終了しないまま残る。ユーザーの「今のワークフロー」がそのまま残るため、そのユーザーの次からのメッセージが無視されるおそれがある。
  - 利用する側は、この変更を含む daab-workflow に更新してから、`daab:workflow:load` を使うワークフローを入れる。

## 3. 動作確認

- `npm test`（既存の27件と追加分）、`tsc` の型チェック
- 手元の Node v24 では、依存の libxmljs のビルドに失敗するため、`npm ci --ignore-scripts` で入れる（テストには影響しない）
- 実際に使っているワークフローを、修正した daab-workflow で動かす。カスタムアクションは、決まった結果を返す模擬のものに差し替える。
  - 共通のステップを `daab:workflow:load` で読み込む形に書き換えても、送信内容が変更前と同じであることを確かめる。
  - ほかのワークフローのフォルダも、修正した daab-workflow で読み込めることを確かめる。
- 結果をまとめて報告し、レビューを受けてから、4章の 4 に進む。

## 4. 作業の順番

| # | 作業 | 担当 | 外部への影響 |
|---|---|---|---|
| 1 | 不採用の `include` の案の変更を退避する（`git stash`）。`develop` から新しいブランチを作る（案：`feature/workflow-load`） | Claude | なし（手元だけ） |
| 2 | 実装・テスト・SPEC.md（2章） | Claude | なし（手元だけ） |
| 3 | 動作確認と結果の報告（3章） | Claude | なし（手元だけ） |
| ― | 結果のレビュー・承認 | ユーザー | |
| 4 | コミットし、lisb/daab-workflow に push して、`develop` 向けの PR を作る | Claude | GitHub |
| 5 | PR のレビューとマージ | レビュー担当者 | GitHub |

## 5. レビューで決めること

| # | 項目 | 案 | ほかの選び方 |
|---|---|---|---|
| 1 | パスの基準 | 実行時のカレントディレクトリ。`daab:message:file` の `path` や、カスタムアクションの `with` のパスと同じ。追加の仕組みが要らない | ワークフローのフォルダ。フォルダ名を書かずに済むが、入力を待ったあとの復元でもフォルダが分かるように、状態にフォルダを保存するなどの変更が要る |
| 2 | 循環への備え | 1回の実行のステップの数が1000を超えたら、エラーで終了する。数行で済み、保存する状態も増えない | 入れない。循環（a が b を、b が a を読み込む）があると、止まらなくなる |
| 3 | 起動時の検査 | 入れない（変更を小さくする）。パスの間違いは、動作確認で見つける | 入れる。テンプレートを含まないパスは、起動時にファイルの有無と形式を確かめる。デプロイ前に気付けるが、起動時の処理と、そのテストが増える |
| 4 | アクション名 | `daab:workflow:load` | `daab:steps:load` など |
| 5 | クラス・定数の名前 | クラスは `WorkflowAction`、定数は `WorkflowActionName`、判定は `isWorkflowAction`（2.4） | 定数を `WorkflowAction` にし、クラスを別の名前（`WorkflowControlAction` など）にする |
| 6 | ブランチ名 | `feature/workflow-load` | |

## 6. 今回入れないもの

- 使う変数の宣言（`inputs`）。あとから、読み込まれる側に `inputs:` を追加すれば、読み込むときに、宣言した `id` の結果があるかを確かめられる
- 呼び出し（呼び出し先と変数を分ける方式）
- 読み込まれる側の `defaults` の適用
- 読み込んだファイルの内容をキャッシュすること
