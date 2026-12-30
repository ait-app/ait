export const workspaceStorage = {
  title: "Stockage des espaces de travail",
  description: "Espace disque utilisé par le dossier de chaque espace de travail sur cet hôte.",
  calculate: "Calculer",
  recalculate: "Recalculer",
  calculating: "Calcul en cours…",
  empty:
    "Rien n’a encore été mesuré. Le calcul lit le dossier de chaque espace de travail et peut prendre quelques minutes s’il y a beaucoup de gros dossiers.",
  noWorkspaces: "Cet hôte n’a aucun espace de travail à mesurer.",
  offline: "Connectez-vous à cet hôte pour voir le stockage des espaces de travail",
  upgrade: "Mettez cet hôte à jour pour voir le stockage des espaces de travail.",
  restricted:
    "Le stockage des espaces de travail n’est affiché qu’aux personnes ayant accès à l’hôte entier.",
  loading: "Lecture du dernier calcul…",
  progress: "Mesure en cours… {{done}} sur {{total}}",
  summary: "{{size}} au total · calculé {{time}}",
  summaryAtLeast: "Plus de {{size}} au total · calculé {{time}}",
  total: "{{size}} au total",
  totalAtLeast: "Plus de {{size}} au total",
  notListed:
    "Espaces de travail ajoutés depuis ce calcul : {{added}}. Recalculez pour les inclure.",
  selectAll: "Tout sélectionner",
  selectWorkspace: "Sélectionner {{name}}",
  archive: "Archiver",
  archiveWorkspace: "Archiver {{name}}",
  archiveSelected: "Archiver la sélection ({{selected}})",
  archivingSelected: "Archivage {{done}} sur {{total}}…",
  frees: "Libère {{size}}",
  freesAtLeast: "Libère plus de {{size}}",
  freesUnknown: "Libère un espace qui n’a pas été mesuré",
  measuring: "Mesure en cours…",
  atLeast: "Plus de {{size}}",
  keepsFiles: "L’archivage conserve ces fichiers sur le disque",
  insideFolder:
    "Dans {{folder}}, supprimé lorsque le dernier espace de travail qu’il contient est archivé",
  freesNothing: "Aucun espace disque n’est libéré : l’archivage ne supprime aucun fichier.",
  commitsStay: "Les commits présents sur une branche restent dans le dépôt du worktree.",
  missing: "Dossier introuvable",
  failed: "Impossible de lire le dossier",
  single: {
    closes: "Ses agents et terminaux sont fermés.",
    frees: "L’archivage supprime {{folder}} et libère {{size}}.",
    freesAtLeast: "L’archivage supprime {{folder}} et libère plus de {{size}}.",
    freesUnknown: "L’archivage supprime {{folder}}. Sa taille n’a pas été mesurée.",
    missing:
      "{{folder}} était introuvable lors de la mesure. S’il existe de nouveau, l’archivage le supprime.",
    held: "{{folder}} reste sur le disque tant que d’autres espaces de travail s’y trouvent : {{names}}. Sans eux, l’archivage le supprime.",
    wholeFolder:
      "C’est le dernier espace de travail de ce dossier : tout son contenu est donc supprimé. Cela comprend chaque worktree avec ses modifications non validées, et tout dépôt cloné à cet endroit avec tous ses commits.",
    unsaved:
      "Cet espace de travail contient des modifications non validées. Elles sont supprimées avec le dossier.",
    repository:
      "Cet espace de travail est un dépôt à part entière, pas un worktree. Il est supprimé avec tous ses commits, y compris ceux qui n’ont jamais été envoyés.",
  },
  bulk: {
    title: "Archiver les espaces de travail sélectionnés ?",
    closes:
      "Espaces de travail sélectionnés : {{selected}}. Leurs agents et terminaux sont fermés.",
    frees:
      "{{size}} sont libérés en supprimant les dossiers créés par Ait pour ces espaces de travail.",
    freesAtLeast:
      "Plus de {{size}} sont libérés en supprimant les dossiers créés par Ait pour ces espaces de travail.",
    freesUnknown:
      "Les dossiers créés par Ait pour ces espaces de travail sont supprimés. Leur taille n’a pas été mesurée.",
    missing:
      "Ces dossiers étaient introuvables lors de la mesure. Ceux qui existent de nouveau sont supprimés : {{names}}",
    held: "Ces dossiers restent sur le disque tant que d’autres espaces de travail s’y trouvent. Sans eux, l’archivage les supprime : {{names}}",
    unsaved:
      "Ces espaces de travail contiennent des modifications non validées, supprimées avec leurs dossiers : {{names}}",
    isolated:
      "Ces espaces de travail sont des copies isolées de dossiers. Les modifications non appliquées aux dossiers d’origine seront perdues : {{names}}",
    folders:
      "Ces dossiers sont supprimés avec tout leur contenu, ce qui comprend chaque worktree avec ses modifications non validées et tout dépôt cloné à cet endroit avec tous ses commits : {{names}}",
    repositories:
      "Ce sont des dépôts à part entière, pas des worktrees. Ils sont supprimés avec tous leurs commits, y compris ceux qui n’ont jamais été envoyés : {{names}}",
    failed: "Archivage impossible : {{names}}",
  },
  shared: {
    title: "Stockage partagé des espaces de travail",
    subtitle: "{{workspaces}} espace de travail utilise le stockage dédupliqué",
    subtitlePlural: "{{workspaces}} espaces de travail utilisent le stockage dédupliqué",
    logicalTotal: "Taille logique totale",
    physicalUsage: "Utilisation réelle du disque",
    dedupSaved: "Économie par déduplication",
    dedupSavedWithPercent: "{{size}} ({{percent}} %)",
    reclaimable: "Espace récupérable",
    needsCompactHint: "Le compactage est recommandé pour récupérer l’espace de stockage libéré.",
    compact: "Compacter et récupérer l’espace",
    compacting: "Compactage…",
    doctor: "Vérification d’intégrité",
    checking: "Vérification…",
    sharedHint:
      "Partage un stockage dédupliqué — archiver un espace de travail ne libère pas immédiatement toute sa taille ; compactez ci-dessus pour récupérer l’espace",
    compactFreed: "Compactage terminé : {{freed}} libérés ({{before}} → {{after}}).",
    compactAlreadyCompact: "Compactage terminé : le stockage est déjà compact ({{after}}).",
    compactBusy:
      "{{busy}} espace(s) de travail occupé(s) ignoré(s) ; fermez les sessions ou terminaux actifs puis réessayez.",
    compactFreedWithBusy:
      "{{freed}} libérés ({{before}} → {{after}}), {{busy}} espace(s) de travail occupé(s) ignoré(s).",
    doctorAllOk: "Vérification d’intégrité réussie.",
    doctorIssues: "La vérification d’intégrité a détecté des problèmes : {{details}}",
    doctorIssuesUnspecified:
      "La vérification d’intégrité a détecté des problèmes. Consultez le journal de l’hôte pour plus de détails.",
  },
};
