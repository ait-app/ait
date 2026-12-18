export const statusBar = {
  label: "ステータスバー",
  menu: {
    groups: {
      host: "ホスト",
      workspace: "現在のワークスペース",
      session: "現在のセッション",
      global: "全体",
    },
    items: {
      host: "ホスト",
      cpu: "プロセッサ",
      branch: "ブランチ",
      sync: "先行と遅れ",
      diff: "変更行数",
      pr: "プルリクエスト",
      sessionCost: "セッション費用",
      tasks: "タスク",
      appVersion: "アプリのバージョン",
    },
  },
  host: {
    connected: "{{host}} · 接続済み",
    uptime: "稼働 {{hours}} 時間",
    offlineDetail: "Ait は自動で再接続します。ホスト上のタスクは実行を続けます",
    reconnect: "再接続",
    action: "クリックしてホストの状態を表示",
  },
  cpu: {
    headline: "プロセッサ使用率 {{value}}",
    high: "90% 以上",
  },
  memory: {
    headline: "メモリ使用量 {{value}}",
    pressureHeadline: "メモリプレッシャー {{value}}",
  },
  disk: {
    headline: "システムディスク使用量 {{value}}",
  },
  branch: {
    headline: "ブランチ {{name}}",
  },
  sync: {
    headline: "リモートより {{ahead}} 件先行、{{behind}} 件遅れ",
  },
  diff: {
    lines: "{{added}} 行追加、{{removed}} 行削除",
  },
  changesAction: "クリックして変更を表示",
  pr: {
    passed_one: "唯一のチェックが成功しました",
    passed_other: "{{count}} 件のチェックがすべて成功",
    failed_one: "{{count}} 件のチェックが失敗: {{names}}",
    failed_other: "{{count}} 件のチェックが失敗: {{names}}",
    failedUnnamed: "チェックが失敗しました",
    passedAlongside: "{{passed}} 件成功",
    pending_one: "{{count}} 件のチェックが実行中",
    pending_other: "{{count}} 件のチェックが実行中",
    pendingUnnamed: "チェック実行中",
    action: "クリックしてプルリクエストを開く",
    action_mr: "クリックしてマージリクエストを開く",
  },
  context: {
    high: "残りわずか",
    critical: "ほぼ満杯です。古いコンテキストはまもなく圧縮されます",
  },
  tasks: {
    running_one: "{{count}} 件のタスクが実行中",
    running_other: "{{count}} 件のタスクが実行中",
    failed_one: "{{count}} 件のタスクが失敗",
    failed_other: "{{count}} 件のタスクが失敗",
    idle: "実行中のタスクはありません",
    idleDetail: "すべてのエージェントが待機中です",
    action: "クリックしてタスクを開く",
  },
  usage: {
    headline: "{{source}} のプラン使用量",
    action: "クリックして使用量の設定を開く",
  },
  appVersion: {
    headline: "アプリのバージョン {{version}}",
  },
};
