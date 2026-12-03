export const remoteDesktop = {
  unattendedAccessSessionActive:
    "Déconnectez la session de bureau à distance en cours, puis activez l’accès sans surveillance depuis cet ordinateur.",
  unattendedAccess: "Autoriser l’accès sans surveillance",
  unattendedAccessHint:
    "Les autres ordinateurs connectés à ce compte Ait peuvent voir et contrôler cet ordinateur sans approbation à chaque connexion. Le système peut encore demander des autorisations de capture d’écran ou de saisie.",
  disabled:
    "Activez les fonctionnalités expérimentales dans Réglages → À propos pour utiliser le bureau à distance.",
  restricted: "Connectez-vous au même compte dans Ait Desktop sur les deux ordinateurs.",
  declined: "L’hôte a refusé la demande.",
  timeout: "L’hôte est indisponible ou le délai d’approbation a expiré.",
  busy: "L’hôte est occupé. Réessayez après la session en cours.",
  title: "Bureau à distance",
  noDevices:
    "Aucun autre ordinateur en ligne. Ouvrez Ait Desktop sur l’autre ordinateur et connectez-vous à ce compte.",
  open: "Ouvrir le bureau",
  consent: "Les paramètres de l’hôte déterminent si une approbation est nécessaire.",
  desktopRequired: "Le bureau à distance nécessite Ait Desktop.",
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
  network:
    "Impossible de se connecter au bureau. Vérifiez le réseau des deux ordinateurs et la configuration TURN du service en ligne.",
} as const;
