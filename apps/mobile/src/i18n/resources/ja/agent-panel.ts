export const agentPanel = {
  quotaResume: {
    paused: "利用上限に達したため一時停止",
    title: "{{provider}} の利用上限に達しました",
    reset: "{{time}} にリセット · 残り {{remaining}}",
    unknown: "リセット時刻を取得できません。再開時刻を選んでください。",
    description:
      "自動再開はリセット予定時刻の 2 分後です。時刻を指定した場合はその時刻に再開します。ホストと AIT サービスが稼働していればアプリを閉じられます。手動で再開すると予約は解除されます。",
    name: "再開を予約",
    prompt: "中断したタスクの進捗を確認し、完了済みの操作を繰り返さずに続きから再開してください。",
    confirm: "自動で再開",
    custom: "別の時刻を選ぶ",
    scheduled: "再開を予約しました",
    waiting: "{{time}} に再開 · 残り {{remaining}}",
    cancel: "予約を取り消す",
  },
  states: {
    notFound: "エージェントが見つかりません",
    failedToLoad: "エージェントの読み込みに失敗しました",
    reconnecting: "ホストに再接続中",
    updating: "メッセージを更新中",
    timelineSyncFailed: "エージェントの履歴を更新できませんでした。",
    timelineSyncRetrying: "再試行しています…",
    archivingTitle: "エージェントをアーカイブ中...",
    archivingSubtitle: "このエージェントをアーカイブするまでお待ちください。",
  },
  unavailable: {
    selectedHost: "選択中のホスト",
    unknownHost:
      "{{serverLabel}}がこのデバイスで設定されていないため、このエージェントを開けません。",
    addHost:
      "続行するには設定でホストを追加するか、設定済みのサーバーでエージェントを開いてください。",
    preparingSession: "{{serverLabel}}セッションを準備中...",
    connecting: "{{serverLabel}}に接続中...",
    showSoon: "このエージェントはすぐに表示されます。",
    showWhenOnline: "ホストがオンラインになったらこのエージェントを表示します。",
    reconnectingTo: "{{serverLabel}}に再接続中...",
    showAgainWhenReachable: "ホストに到達できるようになり次第、このエージェントを再び表示します。",
  },
  archived: {
    callout: "このエージェントはアーカイブされています",
    unarchive: "アーカイブ解除",
  },
};
