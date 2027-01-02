export const workspaceStorage = {
  title: "Armazenamento dos workspaces",
  description: "Espaço em disco usado pela pasta de cada workspace neste host.",
  calculate: "Calcular",
  recalculate: "Recalcular",
  calculating: "Calculando…",
  empty:
    "Nada foi medido ainda. O cálculo lê a pasta de cada workspace e pode levar alguns minutos quando há muitas pastas grandes.",
  noWorkspaces: "Este host não tem workspaces para medir.",
  offline: "Conecte-se a este host para ver o armazenamento dos workspaces",
  upgrade: "Atualize este host para ver o armazenamento dos workspaces.",
  restricted: "O armazenamento dos workspaces é mostrado apenas a quem tem acesso ao host inteiro.",
  loading: "Lendo o último cálculo…",
  progress: "Medindo… {{done}} de {{total}}",
  summary: "{{size}} no total · calculado {{time}}",
  summaryAtLeast: "Mais de {{size}} no total · calculado {{time}}",
  total: "{{size}} no total",
  totalAtLeast: "Mais de {{size}} no total",
  notListed: "Workspaces adicionados desde este cálculo: {{added}}. Recalcule para incluí-los.",
  selectAll: "Selecionar tudo",
  selectWorkspace: "Selecionar {{name}}",
  archive: "Arquivar",
  archiveWorkspace: "Arquivar {{name}}",
  archiveSelected: "Arquivar selecionados ({{selected}})",
  archivingSelected: "Arquivando {{done}} de {{total}}…",
  frees: "Libera {{size}}",
  freesAtLeast: "Libera mais de {{size}}",
  freesUnknown: "Libera um espaço que não foi medido",
  measuring: "Medindo…",
  atLeast: "Mais de {{size}}",
  keepsFiles: "Arquivar mantém estes arquivos no disco",
  insideFolder: "Em {{folder}}, que é excluída quando o último workspace dentro dela é arquivado",
  freesNothing: "Nenhum espaço em disco é liberado: arquivar não exclui nenhum arquivo.",
  commitsStay: "Os commits que estão em uma branch permanecem no repositório do worktree.",
  missing: "Pasta não encontrada",
  failed: "Não foi possível ler a pasta",
  single: {
    closes: "Seus agentes e terminais são encerrados.",
    frees: "Arquivar exclui {{folder}} e libera {{size}}.",
    freesAtLeast: "Arquivar exclui {{folder}} e libera mais de {{size}}.",
    freesUnknown: "Arquivar exclui {{folder}}. O tamanho não foi medido.",
    missing:
      "{{folder}} não foi encontrada quando foi medida. Se existir de novo, arquivar a exclui.",
    held: "{{folder}} permanece no disco enquanto houver outros workspaces nela: {{names}}. Sem eles, arquivar a exclui.",
    wholeFolder:
      "Este é o último workspace nessa pasta, então tudo o que há nela é excluído. Isso inclui cada worktree com suas alterações sem commit e qualquer repositório clonado ali com todos os seus commits.",
    unsaved: "Este workspace tem alterações sem commit. Elas são excluídas com a pasta.",
    repository:
      "Este workspace é um repositório próprio, não um worktree. Ele é excluído com todos os seus commits, incluindo os que nunca foram enviados.",
  },
  bulk: {
    title: "Arquivar os workspaces selecionados?",
    closes: "Workspaces selecionados: {{selected}}. Seus agentes e terminais são encerrados.",
    frees: "{{size}} são liberados ao excluir as pastas que o Ait criou para estes workspaces.",
    freesAtLeast:
      "Mais de {{size}} são liberados ao excluir as pastas que o Ait criou para estes workspaces.",
    freesUnknown:
      "As pastas que o Ait criou para estes workspaces são excluídas. O tamanho delas não foi medido.",
    missing:
      "Estas pastas não foram encontradas quando foram medidas. As que existirem de novo são excluídas: {{names}}",
    held: "Estas pastas permanecem no disco enquanto houver outros workspaces nelas. Sem eles, arquivar as exclui: {{names}}",
    unsaved:
      "Estes workspaces têm alterações sem commit, que são excluídas com suas pastas: {{names}}",
    isolated:
      "Estes workspaces são cópias isoladas de pastas. As alterações não aplicadas às pastas originais serão perdidas: {{names}}",
    folders:
      "Estas pastas são excluídas com tudo o que há nelas, o que inclui cada worktree com suas alterações sem commit e qualquer repositório clonado ali com todos os seus commits: {{names}}",
    repositories:
      "Estes são repositórios próprios, não worktrees. Eles são excluídos com todos os seus commits, incluindo os que nunca foram enviados: {{names}}",
    failed: "Não foi possível arquivar: {{names}}",
  },
  shared: {
    title: "Armazenamento compartilhado de workspaces",
    subtitle: "{{workspaces}} workspace usa armazenamento deduplicado",
    subtitlePlural: "{{workspaces}} workspaces usam armazenamento deduplicado",
    logicalTotal: "Tamanho lógico total",
    physicalUsage: "Uso real em disco",
    dedupSaved: "Economia com deduplicação",
    dedupSavedWithPercent: "{{size}} ({{percent}}%)",
    reclaimable: "Espaço recuperável",
    needsCompactHint: "Recomenda-se compactar para recuperar o espaço de armazenamento liberado.",
    compact: "Compactar e recuperar espaço",
    compacting: "Compactando…",
    doctor: "Verificação de integridade",
    checking: "Verificando…",
    sharedHint:
      "Compartilha armazenamento deduplicado — arquivar um workspace não libera imediatamente todo o seu tamanho; compacte acima para recuperar espaço",
    compactFreed: "Compactação concluída: {{freed}} liberados ({{before}} → {{after}}).",
    compactAlreadyCompact: "Compactação concluída: o armazenamento já está compactado ({{after}}).",
    compactBusy:
      "{{busy}} workspace(s) em uso ignorado(s); feche sessões ou terminais ativos e tente novamente.",
    compactFreedWithBusy:
      "{{freed}} liberados ({{before}} → {{after}}), {{busy}} workspace(s) em uso ignorado(s).",
    doctorAllOk: "Verificação de integridade aprovada.",
    doctorIssues: "A verificação de integridade encontrou problemas: {{details}}",
    doctorIssuesUnspecified:
      "A verificação de integridade encontrou problemas. Consulte o log do host para ver os detalhes.",
  },
};
