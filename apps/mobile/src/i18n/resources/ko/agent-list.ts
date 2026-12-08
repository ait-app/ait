export const agentList = {
  pageDescription: "모든 호스트의 세션을 최근 활동 순으로 보여줍니다.",
  columns: {
    session: "세션",
    project: "프로젝트",
    host: "호스트",
    branch: "브랜치",
    lastActive: "최근 활동",
  },
  fallbackTitle: "새 세션",
  dateSections: {
    today: "오늘",
    yesterday: "어제",
    thisWeek: "이번 주",
    thisMonth: "이번 달",
    older: "이전",
  },
  badges: {
    archived: "보관됨",
    pending: "대기 {{count}}개",
  },
  archiveSheet: {
    hostOffline: "호스트 오프라인",
    runningAgent: "이 에이전트는 아직 실행 중입니다. 보관하면 에이전트가 중지됩니다.",
    archive: "보관",
  },
};
