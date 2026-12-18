export const statusBar = {
  label: "Barra de estado",
  menu: {
    groups: {
      host: "Equipo host",
      workspace: "Espacio de trabajo actual",
      session: "Sesión actual",
      global: "General",
    },
    items: {
      host: "Equipo host",
      cpu: "Procesador",
      branch: "Rama",
      sync: "Adelanto y atraso",
      diff: "Líneas cambiadas",
      pr: "Solicitud de incorporación",
      sessionCost: "Costo de la sesión",
      tasks: "Tareas",
      appVersion: "Versión de la app",
    },
  },
  host: {
    connected: "{{host}} · Conectado",
    uptime: "activo desde hace {{hours}} h",
    offlineDetail: "Ait se reconecta solo; las tareas del host siguen en curso",
    reconnect: "Reconectar",
    action: "Haz clic para ver el estado del host",
  },
  cpu: {
    headline: "Uso del procesador {{value}}",
    high: "90 % o más",
  },
  memory: {
    headline: "Memoria usada {{value}}",
    pressureHeadline: "Presión de memoria {{value}}",
  },
  disk: {
    headline: "Disco del sistema usado {{value}}",
  },
  branch: {
    headline: "Rama {{name}}",
  },
  sync: {
    headline: "{{ahead}} por delante del remoto, {{behind}} por detrás",
  },
  diff: {
    lines: "{{added}} añadidas, {{removed}} eliminadas",
  },
  changesAction: "Haz clic para ver los cambios",
  pr: {
    passed_one: "La única comprobación pasó",
    passed_many: "Las {{count}} comprobaciones pasaron",
    passed_other: "Las {{count}} comprobaciones pasaron",
    failed_one: "{{count}} comprobación falló: {{names}}",
    failed_many: "{{count}} comprobaciones fallaron: {{names}}",
    failed_other: "{{count}} comprobaciones fallaron: {{names}}",
    failedUnnamed: "Comprobaciones fallidas",
    passedAlongside: "{{passed}} pasaron",
    pending_one: "{{count}} comprobación pendiente",
    pending_many: "{{count}} comprobaciones pendientes",
    pending_other: "{{count}} comprobaciones pendientes",
    pendingUnnamed: "Comprobaciones pendientes",
    action: "Haz clic para abrir la solicitud de incorporación",
    action_mr: "Haz clic para abrir la solicitud de fusión",
  },
  context: {
    high: "Se está llenando",
    critical: "Casi lleno; el contexto anterior se compactará pronto",
  },
  tasks: {
    running_one: "{{count}} tarea en curso",
    running_many: "{{count}} tareas en curso",
    running_other: "{{count}} tareas en curso",
    failed_one: "{{count}} tarea falló",
    failed_many: "{{count}} tareas fallaron",
    failed_other: "{{count}} tareas fallaron",
    idle: "No hay tareas en curso",
    idleDetail: "Todos los agentes están inactivos",
    action: "Haz clic para abrir Tareas",
  },
  usage: {
    headline: "Uso del plan de {{source}}",
    action: "Haz clic para abrir la configuración de uso",
  },
  appVersion: {
    headline: "Versión de la app {{version}}",
  },
};
