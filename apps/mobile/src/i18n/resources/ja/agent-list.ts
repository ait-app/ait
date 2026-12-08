export const agentList = {
  pageDescription: "すべてのホストのセッションを、最近の活動順に表示します。",
  columns: {
    session: "セッション",
    project: "プロジェクト",
    host: "ホスト",
    branch: "ブランチ",
    lastActive: "最終アクティビティ",
  },
  fallbackTitle: "新しいセッション",
  dateSections: {
    today: "今日",
    yesterday: "昨日",
    thisWeek: "今週",
    thisMonth: "今月",
    older: "以前",
  },
  badges: {
    archived: "アーカイブ済み",
    pending: "{{count}}件保留中",
  },
  archiveSheet: {
    hostOffline: "ホストオフライン",
    runningAgent: "このエージェントはまだ実行中です。アーカイブするとエージェントが停止します。",
    archive: "アーカイブ",
  },
};
