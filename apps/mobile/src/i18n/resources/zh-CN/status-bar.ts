export const statusBar = {
  label: "状态栏",
  menu: {
    groups: {
      host: "主机",
      workspace: "当前工作区",
      session: "当前会话",
      global: "全局",
    },
    items: {
      host: "主机",
      cpu: "处理器",
      branch: "分支",
      sync: "领先与落后",
      diff: "改动行数",
      pr: "拉取请求",
      sessionCost: "会话费用",
      tasks: "任务",
      appVersion: "应用版本",
    },
  },
  host: {
    connected: "{{host}} · 已连接",
    uptime: "已运行 {{hours}} 小时",
    offlineDetail: "Ait 会自动重连，主机上的任务不受影响",
    reconnect: "重新连接",
    action: "点击查看主机状态",
  },
  cpu: {
    headline: "处理器使用率 {{value}}",
    high: "达到或高于 90%",
  },
  memory: {
    headline: "内存已用 {{value}}",
    pressureHeadline: "内存压力 {{value}}",
  },
  disk: {
    headline: "系统盘已用 {{value}}",
  },
  branch: {
    headline: "分支 {{name}}",
  },
  sync: {
    headline: "领先远端 {{ahead}} 个提交，落后 {{behind}} 个",
  },
  diff: {
    lines: "新增 {{added}} 行，删除 {{removed}} 行",
  },
  changesAction: "点击查看更改",
  pr: {
    passed_one: "唯一的检查已通过",
    passed_other: "{{count}} 项检查全部通过",
    failed_one: "{{count}} 项检查失败：{{names}}",
    failed_other: "{{count}} 项检查失败：{{names}}",
    failedUnnamed: "检查失败",
    passedAlongside: "{{passed}} 项通过",
    pending_one: "{{count}} 项检查进行中",
    pending_other: "{{count}} 项检查进行中",
    pendingUnnamed: "检查进行中",
    action: "点击打开拉取请求",
    action_mr: "点击打开合并请求",
  },
  context: {
    high: "快满了",
    critical: "快满了，之后较早的内容会被压缩",
  },
  tasks: {
    running_one: "{{count}} 个任务运行中",
    running_other: "{{count}} 个任务运行中",
    failed_one: "{{count}} 个任务执行失败",
    failed_other: "{{count}} 个任务执行失败",
    idle: "没有任务在运行",
    idleDetail: "所有 Agent 都空闲",
    action: "点击打开任务总览",
  },
  usage: {
    headline: "{{source}} 套餐用量",
    action: "点击查看全部额度",
  },
  appVersion: {
    headline: "应用版本 {{version}}",
  },
};
