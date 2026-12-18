export const statusBar = {
  label: "Barra de status",
  menu: {
    groups: {
      host: "Máquina host",
      workspace: "Workspace atual",
      session: "Sessão atual",
      global: "Geral",
    },
    items: {
      host: "Máquina host",
      cpu: "Processador",
      branch: "Branch",
      sync: "À frente e atrás",
      diff: "Linhas alteradas",
      pr: "Solicitação de pull",
      sessionCost: "Custo da sessão",
      tasks: "Tarefas",
      appVersion: "Versão do app",
    },
  },
  host: {
    connected: "{{host}} · Conectado",
    uptime: "ativo há {{hours}} h",
    offlineDetail: "O Ait reconecta sozinho; as tarefas do host continuam em execução",
    reconnect: "Reconectar",
    action: "Clique para ver o status do host",
  },
  cpu: {
    headline: "Uso do processador {{value}}",
    high: "90% ou mais",
  },
  memory: {
    headline: "Memória usada {{value}}",
    pressureHeadline: "Pressão de memória {{value}}",
  },
  disk: {
    headline: "Disco do sistema usado {{value}}",
  },
  branch: {
    headline: "Branch {{name}}",
  },
  sync: {
    headline: "{{ahead}} à frente do remoto, {{behind}} atrás",
  },
  diff: {
    lines: "{{added}} adicionadas, {{removed}} removidas",
  },
  changesAction: "Clique para ver as alterações",
  pr: {
    passed_one: "A única verificação passou",
    passed_many: "Todas as {{count}} verificações passaram",
    passed_other: "Todas as {{count}} verificações passaram",
    failed_one: "{{count}} verificação falhou: {{names}}",
    failed_many: "{{count}} verificações falharam: {{names}}",
    failed_other: "{{count}} verificações falharam: {{names}}",
    failedUnnamed: "Verificações falharam",
    passedAlongside: "{{passed}} passaram",
    pending_one: "{{count}} verificação pendente",
    pending_many: "{{count}} verificações pendentes",
    pending_other: "{{count}} verificações pendentes",
    pendingUnnamed: "Verificações pendentes",
    action: "Clique para abrir a solicitação de pull",
    action_mr: "Clique para abrir a solicitação de merge",
  },
  context: {
    high: "Enchendo",
    critical: "Quase cheio; o contexto mais antigo será compactado em breve",
  },
  tasks: {
    running_one: "{{count}} tarefa em execução",
    running_many: "{{count}} tarefas em execução",
    running_other: "{{count}} tarefas em execução",
    failed_one: "{{count}} tarefa falhou",
    failed_many: "{{count}} tarefas falharam",
    failed_other: "{{count}} tarefas falharam",
    idle: "Nenhuma tarefa em execução",
    idleDetail: "Todos os agentes estão ociosos",
    action: "Clique para abrir Tarefas",
  },
  usage: {
    headline: "Uso do plano {{source}}",
    action: "Clique para abrir as configurações de uso",
  },
  appVersion: {
    headline: "Versão do app {{version}}",
  },
};
