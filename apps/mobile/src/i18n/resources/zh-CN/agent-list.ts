export const agentList = {
  pageDescription: "所有主机上的会话，按最近活动排序。",
  columns: {
    session: "会话",
    project: "项目",
    host: "主机",
    branch: "分支",
    lastActive: "最近活动",
  },
  fallbackTitle: "新会话",
  dateSections: {
    today: "今天",
    yesterday: "昨天",
    thisWeek: "本周",
    thisMonth: "本月",
    older: "更早",
  },
  badges: {
    archived: "已归档",
    pending: "{{count}} 个待处理",
  },
  archiveSheet: {
    hostOffline: "Host 离线",
    runningAgent: "此 Agent 仍在运行。归档会停止该 Agent。",
    archive: "归档",
  },
};
