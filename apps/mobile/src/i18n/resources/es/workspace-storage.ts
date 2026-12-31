export const workspaceStorage = {
  title: "Almacenamiento de espacios de trabajo",
  description: "Espacio en disco que usa la carpeta de cada espacio de trabajo en este host.",
  calculate: "Calcular",
  recalculate: "Recalcular",
  calculating: "Calculando…",
  empty:
    "Aún no se ha medido nada. El cálculo lee la carpeta de cada espacio de trabajo y puede tardar unos minutos si hay muchas carpetas grandes.",
  noWorkspaces: "Este host no tiene espacios de trabajo que medir.",
  offline: "Conéctate a este host para ver el almacenamiento de los espacios de trabajo",
  upgrade: "Actualiza este host para ver el almacenamiento de los espacios de trabajo.",
  restricted:
    "El almacenamiento de los espacios de trabajo solo se muestra a quienes tienen acceso a todo el host.",
  loading: "Leyendo el último cálculo…",
  progress: "Midiendo… {{done}} de {{total}}",
  summary: "{{size}} en total · calculado {{time}}",
  summaryAtLeast: "Más de {{size}} en total · calculado {{time}}",
  total: "{{size}} en total",
  totalAtLeast: "Más de {{size}} en total",
  notListed:
    "Espacios de trabajo añadidos desde este cálculo: {{added}}. Recalcula para incluirlos.",
  selectAll: "Seleccionar todo",
  selectWorkspace: "Seleccionar {{name}}",
  archive: "Archivar",
  archiveWorkspace: "Archivar {{name}}",
  archiveSelected: "Archivar seleccionados ({{selected}})",
  archivingSelected: "Archivando {{done}} de {{total}}…",
  frees: "Libera {{size}}",
  freesAtLeast: "Libera más de {{size}}",
  freesUnknown: "Libera espacio que no se ha medido",
  measuring: "Midiendo…",
  atLeast: "Más de {{size}}",
  keepsFiles: "Al archivar, estos archivos permanecen en el disco",
  insideFolder:
    "En {{folder}}, que se elimina al archivar el último espacio de trabajo que contiene",
  freesNothing: "No se libera espacio en disco: al archivar no se elimina ningún archivo.",
  commitsStay:
    "Las confirmaciones que están en una rama se conservan en el repositorio del worktree.",
  missing: "Carpeta no encontrada",
  failed: "No se pudo leer la carpeta",
  single: {
    closes: "Sus agentes y terminales se cierran.",
    frees: "Al archivar se elimina {{folder}} y se liberan {{size}}.",
    freesAtLeast: "Al archivar se elimina {{folder}} y se liberan más de {{size}}.",
    freesUnknown: "Al archivar se elimina {{folder}}. Su tamaño no se ha medido.",
    missing:
      "No se encontró {{folder}} cuando se midió. Si vuelve a existir, al archivar se elimina.",
    held: "{{folder}} permanece en el disco mientras haya otros espacios de trabajo en ella: {{names}}. Sin ellos, al archivar se elimina.",
    wholeFolder:
      "Es el último espacio de trabajo en esa carpeta, por lo que se elimina todo su contenido. Eso incluye cada worktree con sus cambios sin confirmar y cualquier repositorio clonado allí con todas sus confirmaciones.",
    unsaved: "Este espacio de trabajo tiene cambios sin confirmar. Se eliminan con la carpeta.",
    repository:
      "Este espacio de trabajo es un repositorio propio, no un worktree. Se elimina con todas sus confirmaciones, incluidas las que nunca se enviaron.",
  },
  bulk: {
    title: "¿Archivar los espacios de trabajo seleccionados?",
    closes: "Espacios de trabajo seleccionados: {{selected}}. Sus agentes y terminales se cierran.",
    frees:
      "Se liberan {{size}} al eliminar las carpetas que Ait creó para estos espacios de trabajo.",
    freesAtLeast:
      "Se liberan más de {{size}} al eliminar las carpetas que Ait creó para estos espacios de trabajo.",
    freesUnknown:
      "Se eliminan las carpetas que Ait creó para estos espacios de trabajo. Su tamaño no se ha medido.",
    missing:
      "Estas carpetas no se encontraron cuando se midieron. Las que vuelvan a existir se eliminan: {{names}}",
    held: "Estas carpetas permanecen en el disco mientras haya otros espacios de trabajo en ellas. Sin ellos, al archivar se eliminan: {{names}}",
    unsaved:
      "Estos espacios de trabajo tienen cambios sin confirmar, que se eliminan con sus carpetas: {{names}}",
    isolated:
      "Estos espacios de trabajo son copias aisladas de carpetas. Los cambios que no se hayan aplicado a las carpetas originales se perderán: {{names}}",
    folders:
      "Estas carpetas se eliminan con todo su contenido, lo que incluye cada worktree con sus cambios sin confirmar y cualquier repositorio clonado allí con todas sus confirmaciones: {{names}}",
    repositories:
      "Estos son repositorios propios, no worktrees. Se eliminan con todas sus confirmaciones, incluidas las que nunca se enviaron: {{names}}",
    failed: "No se pudo archivar: {{names}}",
  },
  shared: {
    title: "Almacenamiento compartido de espacios de trabajo",
    subtitle: "{{workspaces}} espacio de trabajo usa almacenamiento deduplicado",
    subtitlePlural: "{{workspaces}} espacios de trabajo usan almacenamiento deduplicado",
    logicalTotal: "Tamaño lógico total",
    physicalUsage: "Uso real en disco",
    dedupSaved: "Ahorro por deduplicación",
    dedupSavedWithPercent: "{{size}} ({{percent}}%)",
    reclaimable: "Espacio recuperable",
    needsCompactHint:
      "Se recomienda compactar para recuperar el espacio de almacenamiento liberado.",
    compact: "Compactar y recuperar espacio",
    compacting: "Compactando…",
    doctor: "Comprobación de estado",
    checking: "Comprobando…",
    sharedHint:
      "Comparte almacenamiento deduplicado: archivar un espacio de trabajo no libera de inmediato todo su tamaño; compacta arriba para recuperar espacio",
    compactFreed: "Compactación completada: {{freed}} liberados ({{before}} → {{after}}).",
    compactAlreadyCompact:
      "Compactación completada: el almacenamiento ya está compactado ({{after}}).",
    compactBusy:
      "Se omitieron {{busy}} espacio(s) de trabajo ocupados; cierra sesiones o terminales activos e inténtalo de nuevo.",
    compactFreedWithBusy:
      "{{freed}} liberados ({{before}} → {{after}}), {{busy}} espacio(s) de trabajo ocupados omitidos.",
    doctorAllOk: "Comprobación de estado correcta.",
    doctorIssues: "La comprobación de estado detectó problemas: {{details}}",
    doctorIssuesUnspecified:
      "La comprobación de estado detectó problemas. Consulta el registro del host para ver los detalles.",
  },
};
