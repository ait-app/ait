export const remoteDesktop = {
  unattendedAccessSessionActive:
    "Desconecta la sesión de escritorio remoto actual y activa el acceso desatendido desde este equipo.",
  unattendedAccess: "Permitir el acceso desatendido",
  unattendedAccessHint:
    "Otros equipos conectados a esta cuenta de Ait pueden ver y controlar este equipo sin aprobación para cada conexión. El sistema operativo aún puede pedir permisos de pantalla o entrada.",
  disabled:
    "Activa las funciones experimentales en Ajustes → Acerca de para usar el escritorio remoto.",
  restricted: "Inicia sesión con la misma cuenta en Ait Desktop en ambos equipos.",
  declined: "El host rechazó la solicitud.",
  timeout: "El host no está disponible o se agotó el tiempo de aprobación.",
  busy: "El host está ocupado. Inténtalo al finalizar la sesión actual.",
  title: "Escritorio remoto",
  noDevices:
    "No hay otros equipos en línea. Abre Ait Desktop en el otro equipo e inicia sesión con esta cuenta.",
  open: "Abrir escritorio",
  consent: "La configuración del host determina si se requiere aprobación.",
  desktopRequired: "El escritorio remoto requiere Ait Desktop.",
  unavailable: "No se puede compartir el escritorio en esta sesión.",
  loading: "Comprobando el escritorio…",
  gathering: "Preparando la conexión…",
  approval: "Esperando al host. Código de solicitud {{code}}.",
  connecting: "Conectando a la pantalla…",
  connected: "Conectado",
  disconnect: "Desconectar",
  watch: "Ver pantalla",
  control: "Solicitar control",
  retry: "Reintentar",
  keys: "Haz clic en la pantalla para enviar pulsaciones. Pulsa Mayús + Esc para liberar el teclado.",
  lost: "La conexión con el host ha finalizado.",
  network:
    "No se pudo conectar al escritorio. Comprueba la red de ambos equipos y la configuración TURN del servicio en línea.",
} as const;
