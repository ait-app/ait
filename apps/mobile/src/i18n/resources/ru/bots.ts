import { bots as enBots } from "../en/bots";

export const bots = {
  modeCapWarning:
    "Режимы, позволяющие агентам выполнять команды, также позволяют им читать учётные данные Ait на этом компьютере и обходить ограничения Ait для Bot. Разрешайте их только для работы, которую вы готовы доверить агенту без присмотра.",
  terminalsWarning:
    "Терминалы выполняют команды на этом компьютере, поэтому могут читать его учётные данные Ait и обходить ограничения Ait для Bot. Включайте их только для работы, которую вы готовы доверить агенту без присмотра.",
  noteInstructionsInInput:
    "Этот провайдер не поддерживает обновляемый системный промпт, поэтому встроенные инструкции и память Bot добавляются ко входным данным диалога.",
  noteNoReadOnlyMode:
    "У этого провайдера нет режима только для чтения, поэтому Bot работает в режиме по умолчанию. Записи, требующие подтверждения, автоматически отклоняются, но действия, которые провайдер разрешает без подтверждения, не блокируются, включая чтение учётных данных Ait на этом компьютере и обход ограничений Ait для Bot.",
  noteToolsNeedApproval:
    "Этот провайдер не может заранее одобрять инструменты Ait, поэтому вызовы инструментов Ait, требующие подтверждения, автоматически отклоняются. Bot, возможно, сможет только общаться, но не запускать агентов и не управлять ими.",
  noteNoAitTools:
    "Этот провайдер не поддерживает подключение инструментов Ait, поэтому Bot может только общаться.",
  permissions: "Разрешения",
  permissionsHint: "Изменения разрешений вступают в силу со следующего хода Bot.",
  groupObserve: "Просмотр агентов, расписаний и провайдеров, правка блокнота",
  sectionAutomation: "Рабочие области и автоматизация",
  modeCap: "Агенты, которых может запускать Bot",
  agentEmpty: "Список пуст. Добавьте настройки сеанса, чтобы Bot мог запускать агента.",
  agentAdd: "Добавить агента",
  agentEdit: "Изменить",
  agentRemove: "Убрать",
  agentDuplicate: "Такие настройки уже есть в списке.",
  agentUnavailable: "Модель или режим разрешений недоступны.",
  agentUpgrade: "Обновите Host, чтобы настраивать каждого агента.",
  agentLegacy:
    "Старые разрешения допускают любые модели этих провайдеров. Первая конфигурация заменит все разрешения ниже.",
  agentClearLegacy: "Очистить старые разрешения",
  modeNotAllowed: "Не использовать",
  levelTitle: "Что может Bot",
  level: {
    observe: "Наблюдение",
    assistant: "Помощник",
    manager: "Менеджер",
    custom: "Свой набор",
  },
  levelSummary: {
    observe: "Отвечает о состоянии агентов и расписаний. Ничего не меняет.",
    assistant:
      "Запускает и останавливает агентов, направляет запущенных им самим и управляет расписаниями. Не создаёт worktree, не запускает скрипты и терминалы.",
    manager:
      "Также направляет агентов, запущенных вами, создаёт worktree в этом проекте и запускает скрипты рабочей области. Терминалы остаются выключены.",
    custom: "Выберите каждое разрешение ниже.",
  },
  channelAccess: {
    title: "Права",
    option: {
      same: "Как в Ait",
      observe: "Только просмотр",
      chat: "Только чат",
    },
    summary: {
      same: "Любой, кто может написать этому аккаунту, получает всё, что Bot может в Ait.",
      observe:
        "Можно спрашивать о статусе агентов, расписаний и тикетов; Bot ничего не меняет по их просьбе.",
      chat: "Можно только общаться с Bot; инструменты Ait для них не используются.",
    },
  },
  manageScope: {
    off: "Выключено",
    bot: "Только агенты, запущенные Bot",
    all: "Все агенты",
  },
  alwaysAllowed: "Всегда включено",
  highRisk: "Высокий риск",
  commandRiskHint:
    "Выполняет команды на этом компьютере, а значит может прочитать учётные данные Ait и обойти ограничения Bot.",
  commandReachHint:
    "Затрагивает и агентов, запущенных вами. У них остаются собственные разрешения.",
  unattendedModeHint:
    "Выполняет команды без подтверждения, поэтому агенты могут обойти ограничения Bot.",
  agentModeFor: "Режим агентов {{provider}}",
  providerUnavailableHint: "Недоступен. Выберите «Не использовать», чтобы убрать.",
  noProviders: "Пока нет готовых провайдеров.",
  groupAgents: "Создание, инструкции и настройка агентов",
  groupCreateAgents: "Создание агентов",
  groupManageAgents: "Инструкции и настройка агентов",
  groupCreateWorkspaces: "Создание рабочих деревьев в этом проекте",
  sectionAgents: "Агенты",
  groupStop: "Отмена и остановка агентов",
  groupSchedules: "Создание и управление расписаниями",
  groupScripts: "Запуск скриптов рабочей области",
  groupTerminals: "Создание терминалов и ввод команд",
  readOnlyHint:
    "Bot работает в самом строгом режиме, который предлагает его провайдер (для Claude это режим по умолчанию, где ваши собственные правила разрешений по-прежнему действуют), а изменения оставляет запускаемым им агентам.",
  title: "Бот",
  settings: "Настройки",
  provider: "Провайдер",
  model: "Модель",
  mode: "Режим разрешений",
  thinking: "Рассуждение",
  defaultOption: "По умолчанию у провайдера",
  save: "Сохранить",
  enable: "Включить Бота",
  setup: "Настроить Бота",
  clearMemory: "Очистить сохранённую память",
  notConfigured:
    "У этого рабочего пространства ещё нет Бота. Настроить его может только владелец хоста.",
  disabled:
    "Включите экспериментальные функции в разделе «Настройки → О приложении», чтобы использовать Ботов.",
  unsupported: "Обновите этот хост, чтобы использовать Ботов.",
  disconnected: "Подключитесь к этому хосту, чтобы использовать Ботов.",
  message: "Сообщение",
  cancel: "Отменить ход",
  emptyChat: "Отправьте сообщение, чтобы начать разговор.",
  conversation: "Разговор",
  conversationOwner: "Ait (вы)",
  conversationOtherChannel: "Другой канал",
  conversationReadOnly:
    "Только чтение: этот разговор идёт в {{channel}}. Здесь сообщения принимает только ваш разговор в Ait.",
  session: "Сессия бота",
  reset: "Reset conversation",
  resetSharedConfirm:
    "Reset the Bot conversation for all connected chats? Message history, memory and chat settings will be kept.",
  resetConfirm:
    "Reset this conversation? Existing messages will be kept and the latest Bot settings will take effect.",
  configurationHint: "Model changes take effect after you reset the Bot conversation.",
  memory: "Память",
  saveMemory: "Сохранить память",
  memoryConflict:
    "Память была изменена в другом месте. Перезагрузите её перед повторным сохранением.",
  resumeToEdit: "Возобновите Бота, чтобы вносить изменения.",
  reload: "Перезагрузить",
  remove: "Удалить Бота",
  removeConfirm:
    "Удалить этого Бота? История его разговоров перестанет быть видна, память сохранится, а подключения Telegram и Feishu будут отключены.",
  paused: "Приостановлен",
  directoryMissing:
    "Каталог рабочего пространства отсутствует, поэтому Бот приостановлен. Восстановите каталог и возобновите работу.",
  requestFailed: "Не удалось выполнить запрос",
  tooLong: "Сообщение не должно превышать 16 КиБ.",
  memoryTooLong: "Память не должна превышать 32 КиБ.",
  channels: "Каналы",
  githubChannel: enBots.githubChannel,
  addChannel: "Добавить канал",
  channelType: "Тип канала",
  telegram: "Telegram",
  feishu: "Feishu",
  lark: "Lark",
  tokenRef: "Ссылка на токен Бота",
  secretRef: "Ссылка на секрет приложения",
  appId: "ID приложения",
  allowGroups: "Разрешить групповые чаты",
  channelRefHint:
    "Учётные данные берутся из переменных окружения процесса, запускающего демон. Укажите только ссылку, например env:AIT_SERVER_CREDENTIAL_TELEGRAM.",
  receptionOff: "Off",
  receptionMentions: "Mentions only",
  receptionAll: "All messages",
  receptionDirect: "On",
  chatReception: "Chat reception",
  chatReceptionHint:
    "Each chat has its own reception settings. Chats connected to this Bot share its conversation.",
  noExternalChats: "Chats appear here when the platform first delivers a message.",
  groupChat: "Group chat",
  directChat: "Direct message",
  listenAllPermissions:
    "Requires {{platform}} permission to receive group messages from users and bots.",
  noReplyNeeded: "No reply needed.",
  channelEnabled: "Включён",
  channelConnected: "Подключён",
  channelIdle: "Простаивает",
  feishuScanHint:
    "Scan a QR code with the Feishu app to create and connect a Bot. Configure message reception for each chat in Settings.",
  feishuScanStart: "Показать QR-код",
  feishuScanWaiting:
    "Отсканируйте этот код в приложении Feishu и подтвердите создание бота. Не закрывайте страницу до завершения.",
  feishuScanOpen: "Открыть в Feishu",
  feishuScanQrLabel: "QR-код настройки Feishu",
  feishuScanRetry: "Повторить",
  feishuScanDenied: "Запрос отклонён в Feishu.",
  feishuScanExpired: "Срок действия QR-кода истёк. Начните заново.",
  feishuScanLark:
    "Этот QR-код предназначен для Feishu. Для аккаунта Lark выберите Lark и введите данные приложения вручную.",
  feishuScanUnavailable:
    "Не удалось завершить настройку Feishu. Повторите попытку или введите учётные данные вручную.",
  feishuManualEntry: "Ввести учётные данные вручную",
  feishuScanInstead: "Сканировать QR-код",
  feishuAppSecret: "App Secret",
  feishuAppSecretHint:
    "Вставьте App Secret. Ait проверит его в {{platform}} и сохранит в закрытом виде на этом хосте. Подойдёт и ссылка env:AIT_SERVER_CREDENTIAL_*.",
  feishuManualStep1:
    "Создайте собственное приложение на {{developerUrl}} и включите возможность бота.",
  feishuManualStep2:
    "В разделе разрешений добавьте im:message:send_as_bot, im:message.p2p_msg:readonly, im:message.group_at_msg.include_bot:readonly, im:message.group_msg.include_bot:read.",
  feishuManualStep3: "Скопируйте сюда App ID и App Secret, затем добавьте канал.",
  feishuManualStep4:
    "Затем в разделе событий и обратных вызовов {{platform}} выберите постоянное соединение и подпишитесь на im.message.receive_v1. {{platform}} сохранит это только после подключения канала.",
  feishuManualStep5: "Опубликуйте версию приложения, чтобы боту можно было писать.",
  telegramGuideStep1:
    "Отсканируйте этот код или нажмите кнопку, чтобы открыть BotFather в Telegram.",
  telegramGuideStep2:
    "Отправьте /newbot, затем задайте имя и имя пользователя, оканчивающееся на bot.",
  telegramGuideStep3: "Скопируйте токен от BotFather и вставьте его ниже.",
  telegramBotFatherOpen: "Открыть BotFather",
  telegramBotFatherQrLabel: "QR-код для открытия BotFather",
  telegramToken: "Токен бота",
  telegramTokenHint: "Ait проверит токен в Telegram и сохранит его в закрытом виде на этом хосте.",
  telegramContinue: "Продолжить",
  telegramPairWaiting:
    "Отсканируйте код или откройте ссылку и нажмите Start в чате с @{{bot}}, чтобы завершить подключение. Не закрывайте страницу до завершения.",
  telegramPairOpen: "Открыть в Telegram",
  telegramPairQrLabel: "QR-код для открытия нового бота",
  telegramInvalidToken: "Telegram отклонил этот токен. Скопируйте его из BotFather ещё раз.",
  telegramAlreadyConnected:
    "Этот бот уже подключён к каналу на этом хосте. Сначала удалите этот канал или создайте нового бота.",
  telegramWebhookConflict:
    "У этого бота настроен webhook. Удалите его через deleteWebhook и повторите попытку.",
  telegramPollingConflict:
    "Другая программа получает сообщения этого бота. Остановите её и повторите попытку.",
  telegramExpired: "Срок действия ссылки истёк. Нажмите «Продолжить», чтобы получить новую.",
  telegramUnavailable:
    "Не удалось подключиться к Telegram. Проверьте подключение этого хоста и повторите попытку.",
  telegramUseEnvironment: "Использовать переменную окружения",
  telegramUseGuided: "Использовать пошаговую настройку",
  weixin: "WeChat",
  qq: "QQ",
  weixinScanHint:
    "Отсканируйте QR-код в WeChat, чтобы подключить бота. Писать ему в личных чатах сможете только вы.",
  weixinScanWaiting:
    "Отсканируйте этот код в WeChat и подтвердите на телефоне. Не закрывайте страницу до завершения.",
  weixinScanOpen: "Открыть в WeChat",
  weixinScanQrLabel: "QR-код настройки WeChat",
  weixinScanUnavailable: "Не удалось завершить настройку WeChat. Повторите попытку.",
  qqScanHint:
    "Отсканируйте QR-код в QQ. QQ создаст бота, а Ait подключит его; писать ему сможете только вы, пока не измените это.",
  qqScanWaiting:
    "Отсканируйте этот код в QQ и одобрите нового бота. Не закрывайте страницу до завершения.",
  qqScanOpen: "Открыть в QQ",
  qqScanQrLabel: "QR-код настройки QQ",
  qqScanUnavailable:
    "Не удалось завершить настройку QQ. Повторите попытку или введите учётные данные вручную.",
  scanAlreadyConnected:
    "Этот бот уже подключён к каналу на этом хосте. Удалите этот канал и повторите попытку.",
  qqManualStep1: "Создайте бота на q.qq.com и скопируйте сюда его App ID и App Secret.",
  qqManualStep2:
    "После подключения любой пользователь может писать боту в личном чате. Включите групповые чаты, чтобы получать сообщения групп.",
  qqAppSecretHint: "Ait проверит App Secret через QQ и сохранит его в закрытом виде на этом хосте.",
  imessage: "iMessage",
  webhook: "Webhook",
  webhookHint:
    "Ait Hub создаст для этого бота HTTPS-адрес и секрет. Любая система, которая умеет отправлять HTTP-запросы, сможет с их помощью писать боту и получать его ответ.",
  webhookCreate: "Создать webhook",
  webhookUrl: "Адрес",
  webhookSecret: "Секрет",
  webhookSecretOnce:
    "Секрет показывается только один раз. Скопируйте его сейчас; если потеряете, создайте новый.",
  webhookExample: "Пример",
  webhookExampleHint:
    "В ответ на вызов приходит адрес статуса. Запрашивайте его с тем же секретом (добавьте ?wait=30, чтобы дождаться ответа) или укажите callback_url в вызове, и ответ будет отправлен туда. Вызовы с одинаковым thread продолжают один разговор.",
  webhookCopy: "Копировать",
  webhookCopied: "Скопировано",
  webhookDone: "Готово",
  webhookRotate: "Создать новый секрет",
  webhookRotateConfirm:
    "Текущий секрет сразу перестанет работать. Тем, кто его использует, понадобится новый.",
  webhookCenterOffline:
    "Этот хост не подключён к Ait Hub. Войдите и включите подключение к Hub, затем повторите попытку.",
  webhookCenterUnsupported: "Этот Ait Hub пока не поддерживает webhook.",
  webhookAutomationUnavailable: "В этом Ait Hub не включена автоматизация.",
  webhookLimitReached:
    "В вашем аккаунте достигнут лимит webhook. Удалите неиспользуемый и повторите попытку.",
  webhookCenterError: "Ait Hub не удалось настроить webhook. Повторите попытку позже.",
  imessageGuideStep1: "Создайте проект Photon Beta на app.beta.photon.codes.",
  imessageGuideStep2:
    "В этом проекте создайте API-ключ с разрешениями project:read, project:write, platforms:read и platforms:write.",
  imessageGuideStep3:
    "Введите ниже Project ID, API-ключ и свой номер телефона или адрес электронной почты iMessage.",
  imessagePhotonOpen: "Открыть Photon",
  imessagePrivacyNotice:
    "Сообщения этого бота проходят через сервис Photon. Поддерживаются только личные сообщения, групповые чаты не поддерживаются.",
  imessageProjectId: "Project ID",
  imessageApiKey: "API-ключ",
  imessageApiKeyHint: "Ait проверит ключ в Photon и сохранит его в закрытом виде на этом хосте.",
  imessageHandle: "Ваш номер телефона или адрес электронной почты iMessage",
  imessageHandleHint:
    "Адрес, с которого вы отправляете сообщения iMessage. Номера телефонов указывайте в международном формате, например +14155550123.",
  imessageContinue: "Продолжить",
  imessagePairPhoneNumber: "Получатель",
  imessagePairCode: "Код",
  imessagePairWaiting:
    "Отправьте этот код через iMessage, а не SMS, именно с адреса {{handle}}. Если отсканировать QR-код или открыть ссылку, код подставится автоматически. Не закрывайте страницу до завершения.",
  imessagePairExpires: "Срок действия кода истекает через {{minutes}} мин.",
  imessagePairOpen: "Открыть в Сообщениях",
  imessagePairQrLabel: "QR-код, открывающий Сообщения с готовым кодом",
  imessageInvalidKey:
    "Photon отклонил этот Project ID или API-ключ. Проверьте оба значения и убедитесь, что у ключа есть все четыре разрешения.",
  imessageInvalidHandle:
    "Введите номер телефона в международном формате, например +14155550123, или адрес электронной почты iMessage.",
  imessageDedicatedLine:
    "Этот проект Photon использует выделенные линии, которые не поддерживаются. Используйте проект с общими линиями.",
  imessageAlreadyConnected:
    "Этот проект Photon уже подключён к каналу на этом хосте. Сначала удалите этот канал или используйте другой проект.",
  imessageExpired: "Срок действия кода истёк. Нажмите «Продолжить», чтобы получить новый.",
  imessageUnavailable:
    "Не удалось подключиться к Photon. Проверьте подключение этого хоста и повторите попытку.",
  deleteChannel: "Удалить канал",
  deleteChannelConfirm: "Удалить этот канал? Его внешнее подключение будет отключено.",
  notifications: {
    title: "Уведомления",
    wokeBy: "Событие в рабочем пространстве",
    silent: "Сообщать нечего.",
    wakeScope: "Будить Бота для",
    wakeScopeOwn: "Только своей работы (по умолчанию)",
    wakeScopeAll: "Всего в этом рабочем пространстве",
    wakeScopeHint:
      "По умолчанию учитываются агенты и расписания бота. Все уведомления могут увеличить расход ресурсов модели.",
    recent: "Последние уведомления",
    empty: "Уведомлений пока нет.",
    state: {
      logged: "Вне области пробуждения",
      pending: "Ожидает пробуждения Бота",
      woke: "Разбудило Бота",
      other: "Другое состояние",
    },
    skipped: {
      over_budget: "Не доставлено: достигнут часовой лимит пробуждений",
      inbox_full: "Не доставлено: слишком много ожидающих уведомлений",
      paused: "Не доставлено: Бот был приостановлен",
      observed: "Не повторено: Бот уже проверил этого агента в том разговоре",
      blocked: "Не доставлено: тот разговор прерван и требует сброса",
      reported: "Не повторено: агент уже сообщил этот результат по своей задаче",
      other: "Не разбудило Бота",
    },
    kind: {
      agent_finished: "Агент завершил работу",
      agent_failed: "Ошибка агента",
      agent_permission: "Агенту нужно разрешение",
      schedule_succeeded: "Запуск по расписанию выполнен",
      schedule_failed: "Запуск по расписанию не удался",
      terminal_attention: "Терминал требует внимания",
      ticket_blocked: "Агент застрял на задаче",
      ticket_done: "Агент выполнил свою часть задачи",
      ticket_failed: "Агент не смог выполнить свою часть задачи",
      pull_merged: "Пул-реквест слит",
      pull_closed: "Пул-реквест закрыт без слияния",
      pull_checks_passed: "Проверки пул-реквеста снова проходят",
      pull_activity: "Активность в пул-реквесте задачи",
      other: "Событие в рабочем пространстве",
    },
  },
  tickets: {
    title: "Задачи",
    pillOpen: "В работе: {{count}}",
    pillWaiting: "Ждут вас: {{count}}",
    pillLabel: "Задачи Бота: в работе {{open}}, ждут вас {{waiting}}",
    empty: "Нет открытых задач. Задача появляется, когда Бот передаёт работу агенту.",
    showClosed: "Показать недавно закрытые",
    hideClosed: "Скрыть закрытые задачи",
    closedHeading: "Недавно закрытые",
    noClosed: "Нет закрытых задач.",
    agentCount: "Агентов: {{count}}",
    agentFallback: "Агент {{id}}",
    agents: "Агенты",
    noAgents: "Агенты пока не назначены.",
    request: "Запрос",
    history: "История",
    noReports: "Отчётов пока нет.",
    outcome: "Итог",
    noOutcome: "Итог не записан.",
    outcomePlaceholder: "Итог (необязательно)",
    markDone: "Отметить выполненной",
    cancel: "Отменить задачу",
    cancelConfirm:
      "Отменить эту задачу? Её агенты продолжат работу; при необходимости остановите их отдельно. Задачу можно открыть снова позже.",
    keep: "Оставить задачу",
    reopen: "Открыть снова",
    openLimit:
      "Слишком много открытых задач. Закройте завершённые, прежде чем открывать эту снова.",
    conflict: "Задача тем временем изменилась. Проверьте её состояние и повторите попытку.",
    linked: "Задача: {{title}}",
    untitled: "Задача без названия",
    movedTo: "теперь: {{status}}",
    pulls: "Пул-реквесты",
    pullState: {
      open: "Открыт",
      merged: "Слит",
      closed: "Закрыт",
      other: "Неизвестно",
    },
    checksFailing: "Не пройдено проверок: {{count}}",
    pullError: "Последнее чтение не удалось: {{error}}",
    question: "Вопрос",
    answerPlaceholder: "Ответьте на вопрос агента",
    sendAnswer: "Отправить ответ",
    answerQueued: "Ответ сохранён. Ait передаст его, как только агент сможет его принять.",
    answerConflict:
      "Этот агент больше не ждёт этого ответа; ожидание могло перейти к другому агенту. Задача перезагружена.",
    status: {
      open: "В работе",
      waiting: "Ждёт вас",
      done: "Выполнена",
      failed: "Не удалась",
      cancelled: "Отменена",
      other: "Другое состояние",
    },
    waiting: {
      permission: "Агенту нужно ваше разрешение",
      blocked: "Агент застрял и ждёт вашего ответа",
      other: "Требует вашего внимания",
    },
    source: {
      agent: "Агент",
      bot: "Бот",
      user: "Вы",
      system: "Ait",
      other: "Другое",
    },
    report: {
      progress: "Ход работы",
      blocked: "Застрял",
      done: "Выполнил свою часть",
      failed: "Отказался от своей части",
      agent_finished: "Агент завершил ход",
      agent_failed: "Ошибка агента",
      agent_permission: "Агенту нужно разрешение",
      note: "Заметка",
      status: "Смена состояния",
      pull: "Пул-реквест",
      answer: "Ответ",
      other: "Событие",
    },
  },
  status: {
    queued: "В очереди",
    sending: "Запуск…",
    running: "Работает…",
    needs_approval: "Требуется одобрение",
    completed: "Завершено",
    failed: "Не удалось",
    uncertain: "Interrupted. Reset the Bot conversation to continue.",
    cancelled: "Отменено",
  },
  directory: {
    pageDescription:
      "Передавайте сообщения из чатов агенту. Каждый Бот привязан к одному рабочему пространству и одной модели.",
    title: "Боты",
    empty: "Ботов пока нет",
    emptyDescription: "Включите Бота в настройках рабочего пространства.",
    active: "Активен",
    directoryMissing: "Каталог отсутствует",
    open: "Открыть Бота в {{workspace}}",
    failed: "Рабочие пространства, которые не удалось проверить: {{count}}",
    unreachable: "Хосты, к которым не удалось подключиться: {{count}}",
  },
};
