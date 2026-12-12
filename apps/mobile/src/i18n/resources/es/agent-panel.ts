export const agentPanel = {
  quotaResume: {
    paused: "Tarea en pausa por límite de uso",
    title: "Se alcanzó el límite de la suscripción a {{provider}}",
    reset: "Se restablece a las {{time}} · Faltan {{remaining}}",
    unknown: "Se desconoce la hora de restablecimiento. Elige cuándo continuar.",
    description:
      "La tarea se reanuda 2 minutos después del restablecimiento previsto o a la hora exacta que elijas. Puedes cerrar la aplicación si el host y el servicio AIT siguen en línea. Si continúas manualmente, se cancelará la programación.",
    name: "Programar reanudación",
    prompt:
      "Continúa la tarea pendiente desde donde se interrumpió. Revisa el progreso para evitar repetir acciones ya completadas.",
    confirm: "Reanudar automáticamente",
    custom: "Elegir otra hora",
    scheduled: "Reanudación programada",
    waiting: "Se reanudará a las {{time}} · Faltan {{remaining}}",
    cancel: "Cancelar reanudación",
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
