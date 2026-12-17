export const agentPanel = {
  quotaResume: {
    paused: "En pausa por límite",
    title: "Límite de {{provider}} alcanzado",
    reset: "Se restablece {{time}} · en {{remaining}}",
    name: "Reanudación automática",
    prompt:
      "Continúa la tarea pendiente desde donde se interrumpió. Revisa el progreso para evitar repetir acciones ya completadas.",
    confirm: "Reanudar automáticamente",
    confirmAt: "Reanudar {{time}}",
    custom: "Hora personalizada",
    scheduled: "Reanudación programada",
    scheduledAt: "Reanuda a las {{time}}",
    waiting: "en {{remaining}}",
    cancel: "Cancelar",
  },
  states: {
    notFound: "Agente no encontrado",
    failedToLoad: "No se pudo cargar el agente",
    reconnecting: "Reconectando al host",
    updating: "Actualizando mensajes",
    timelineSyncFailed: "No se pudo actualizar el historial del agente.",
    timelineSyncRetrying: "Reintentando…",
    archivingTitle: "Archivando agente...",
    archivingSubtitle: "Espere mientras archivamos este agente.",
  },
  unavailable: {
    selectedHost: "Host seleccionado",
    unknownHost:
      "No se puede abrir este agente porque {{serverLabel}} no está configurado en este dispositivo.",
    addHost:
      "Agregue el host en Configuración o abra un agente en un servidor configurado para continuar.",
    preparingSession: "Preparando la sesión de {{serverLabel}}...",
    connecting: "Conectando a {{serverLabel}}...",
    showSoon: "Mostraremos este agente en un momento.",
    showWhenOnline: "Mostraremos este agente cuando el host esté en línea.",
    reconnectingTo: "Reconectando a {{serverLabel}}...",
    showAgainWhenReachable: "Volveremos a mostrar este agente en cuanto se pueda acceder al host.",
  },
  archived: {
    callout: "Este agente está archivado.",
    unarchive: "Desarchivar",
  },
};
