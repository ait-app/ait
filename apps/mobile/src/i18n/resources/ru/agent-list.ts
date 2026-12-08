export const agentList = {
  pageDescription: "Сессии со всех ваших хостов, сначала новые.",
  columns: {
    session: "Сессия",
    project: "Проект",
    host: "Хост",
    branch: "Ветка",
    lastActive: "Активность",
  },
  fallbackTitle: "Новая сессия",
  dateSections: {
    today: "Сегодня",
    yesterday: "Вчера",
    thisWeek: "На этой неделе",
    thisMonth: "В этом месяце",
    older: "Более ранние",
  },
  badges: {
    archived: "В архиве",
    pending: "На рассмотрении: {{count}}",
  },
  archiveSheet: {
    hostOffline: "Хост не в сети",
    runningAgent: "Этот агент всё ещё работает. Перемещение в архив остановит его.",
    archive: "Архивировать",
  },
};
