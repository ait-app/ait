export const remoteDesktop = {
  unattendedAccessSessionActive:
    "Déconnectez la session de bureau à distance en cours, puis activez l’accès sans surveillance depuis cet ordinateur.",
  unattendedAccess: "Autoriser l’accès sans surveillance",
  unattendedAccessHint:
    "Les propriétaires authentifiés peuvent voir et contrôler cet ordinateur sans approbation à chaque connexion. Le système peut encore demander des autorisations de capture d’écran ou de contrôle de la saisie.",
  disabled:
    "Activez les fonctionnalités expérimentales dans Réglages → À propos pour utiliser le bureau à distance.",
  restricted: "Seul le propriétaire de cet hôte peut utiliser le bureau à distance.",
  declined: "L’hôte a refusé la demande.",
  timeout: "L’hôte est indisponible ou le délai d’approbation a expiré.",
  busy: "L’hôte est occupé. Réessayez après la session en cours.",
  title: "Bureau à distance",
  open: "Ouvrir le bureau",
  offline: "Hôte hors ligne.",
  unsupported:
    "Ouvrez une session graphique sur cet hôte et démarrez une version à jour d’Ait Desktop.",
  consent: "Les paramètres de l’hôte déterminent si une approbation est nécessaire.",
  browser: "Ouvrez cet hôte dans Ait Desktop ou un navigateur compatible WebRTC.",
  unavailable: "Le partage de bureau est indisponible dans cette session.",
  loading: "Vérification du bureau…",
  gathering: "Préparation de la connexion…",
  approval: "En attente de l’hôte. Code de demande {{code}}.",
  connecting: "Connexion à l’écran…",
  connected: "Connecté",
  disconnect: "Déconnecter",
  watch: "Voir l’écran",
  control: "Demander le contrôle",
  retry: "Réessayer",
  keys: "Cliquez sur l’écran pour envoyer les frappes. Maj + Échap libère le clavier.",
  lost: "La connexion à l’hôte a pris fin.",
  network: "Bureau inaccessible. Vérifiez le réseau et la configuration TURN de l’hôte.",
} as const;
