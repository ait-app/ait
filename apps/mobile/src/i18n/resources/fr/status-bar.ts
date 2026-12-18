export const statusBar = {
  label: "Barre d’état",
  menu: {
    groups: {
      host: "Hôte",
      workspace: "Espace de travail actuel",
      session: "Session actuelle",
      global: "Général",
    },
    items: {
      host: "Hôte",
      cpu: "Processeur",
      branch: "Branche",
      sync: "Avance et retard",
      diff: "Lignes modifiées",
      pr: "Demande de tirage",
      sessionCost: "Coût de la session",
      tasks: "Tâches",
      appVersion: "Version de l’app",
    },
  },
  host: {
    connected: "{{host}} · Connecté",
    uptime: "actif depuis {{hours}} h",
    offlineDetail: "Ait se reconnecte tout seul ; les tâches de l’hôte continuent",
    reconnect: "Se reconnecter",
    action: "Cliquez pour voir l’état de l’hôte",
  },
  cpu: {
    headline: "Utilisation du processeur {{value}}",
    high: "90 % ou plus",
  },
  memory: {
    headline: "Mémoire utilisée {{value}}",
    pressureHeadline: "Pression mémoire {{value}}",
  },
  disk: {
    headline: "Disque système utilisé {{value}}",
  },
  branch: {
    headline: "Branche {{name}}",
  },
  sync: {
    headline: "{{ahead}} en avance sur le distant, {{behind}} en retard",
  },
  diff: {
    lines: "{{added}} ajoutées, {{removed}} supprimées",
  },
  changesAction: "Cliquez pour voir les modifications",
  pr: {
    passed_one: "La seule vérification a réussi",
    passed_many: "Les {{count}} vérifications ont réussi",
    passed_other: "Les {{count}} vérifications ont réussi",
    failed_one: "{{count}} vérification en échec : {{names}}",
    failed_many: "{{count}} vérifications en échec : {{names}}",
    failed_other: "{{count}} vérifications en échec : {{names}}",
    failedUnnamed: "Vérifications en échec",
    passedAlongside: "{{passed}} réussies",
    pending_one: "{{count}} vérification en cours",
    pending_many: "{{count}} vérifications en cours",
    pending_other: "{{count}} vérifications en cours",
    pendingUnnamed: "Vérifications en cours",
    action: "Cliquez pour ouvrir la demande de tirage",
    action_mr: "Cliquez pour ouvrir la demande de fusion",
  },
  context: {
    high: "Se remplit",
    critical: "Presque plein ; l’ancien contexte sera bientôt compacté",
  },
  tasks: {
    running_one: "{{count}} tâche en cours",
    running_many: "{{count}} tâches en cours",
    running_other: "{{count}} tâches en cours",
    failed_one: "{{count}} tâche en échec",
    failed_many: "{{count}} tâches en échec",
    failed_other: "{{count}} tâches en échec",
    idle: "Aucune tâche en cours",
    idleDetail: "Tous les agents sont inactifs",
    action: "Cliquez pour ouvrir les tâches",
  },
  usage: {
    headline: "Utilisation du forfait {{source}}",
    action: "Cliquez pour ouvrir les réglages d’utilisation",
  },
  appVersion: {
    headline: "Version de l’app {{version}}",
  },
};
