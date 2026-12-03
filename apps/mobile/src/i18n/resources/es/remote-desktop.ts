export const remoteDesktop = {
  unattendedAccessSessionActive:
    "Desconecta la sesión de escritorio remoto actual y activa el acceso desatendido desde este equipo.",
  unattendedAccess: "Permitir el acceso desatendido",
  unattendedAccessHint:
    "Los propietarios autenticados pueden ver y controlar este equipo sin aprobación en cada conexión. El sistema operativo puede seguir solicitando permisos de captura de pantalla o de entrada.",
  disabled:
    "Activa las funciones experimentales en Ajustes → Acerca de para usar el escritorio remoto.",
  restricted: "Solo el propietario de este equipo puede usar el escritorio remoto.",
  declined: "El host rechazó la solicitud.",
  timeout: "El host no está disponible o se agotó el tiempo de aprobación.",
  busy: "El host está ocupado. Inténtalo al finalizar la sesión actual.",
  title: "Escritorio remoto",
  open: "Abrir escritorio",
  offline: "El host está desconectado.",
  unsupported:
    "Abre una sesión gráfica en este host e inicia una versión actualizada de Ait Desktop.",
  consent: "La configuración del host determina si se requiere aprobación.",
  browser: "Abre este host en Ait Desktop o en un navegador compatible con WebRTC.",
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
  network: "No se pudo conectar al escritorio. Comprueba la red y la configuración TURN del host.",
} as const;
