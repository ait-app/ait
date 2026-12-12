export const agentPanel = {
  quotaResume: {
    paused: "Tarefa pausada por limite de uso",
    title: "Limite da assinatura do {{provider}} atingido",
    reset: "Redefinição às {{time}} · Faltam {{remaining}}",
    unknown: "O horário de redefinição não foi informado. Escolha quando retomar.",
    description:
      "A retomada ocorre 2 minutos após a redefinição prevista ou no horário exato que você escolher. Você pode fechar o aplicativo se o host e o serviço AIT continuarem online. Retomar manualmente cancela o agendamento.",
    name: "Agendar retomada",
    prompt:
      "Continue a tarefa de onde parou. Verifique o progresso antes de prosseguir para evitar repetir ações já concluídas.",
    confirm: "Retomar automaticamente",
    custom: "Escolher outro horário",
    scheduled: "Retomada agendada",
    waiting: "Retomada em {{time}} · Faltam {{remaining}}",
    cancel: "Cancelar retomada",
  },
  states: {
    notFound: "Agente não encontrado",
    failedToLoad: "Falha ao carregar agente",
    reconnecting: "Reconectando ao host",
    updating: "Atualizando mensagens",
    timelineSyncFailed: "Não foi possível atualizar o histórico do agente.",
    timelineSyncRetrying: "Tentando novamente…",
    archivingTitle: "Arquivando agente...",
    archivingSubtitle: "Aguarde enquanto arquivamos este agente.",
  },
  unavailable: {
    selectedHost: "Host selecionado",
    unknownHost:
      "Não é possível abrir este agente porque {{serverLabel}} não está configurado neste dispositivo.",
    addHost:
      "Adicione o host nas Configurações ou abra um agente em um servidor configurado para continuar.",
    preparingSession: "Preparando sessão de {{serverLabel}}...",
    connecting: "Conectando a {{serverLabel}}...",
    showSoon: "Mostraremos este agente em instantes.",
    showWhenOnline: "Mostraremos este agente quando o host estiver online.",
    reconnectingTo: "Reconectando a {{serverLabel}}...",
    showAgainWhenReachable: "Mostraremos este agente novamente assim que o host estiver acessível.",
  },
  archived: {
    callout: "Este agente está arquivado",
    unarchive: "Desarquivar",
  },
};
