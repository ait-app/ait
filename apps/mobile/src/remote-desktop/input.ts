import type { DesktopInput } from "./session";

export function desktopPointer(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  videoWidth: number,
  videoHeight: number,
  clientX: number,
  clientY: number,
  clamp: boolean,
) {
  if (!videoWidth || !videoHeight || !rect.width || !rect.height) return null;
  const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  const x = (clientX - rect.left - (rect.width - width) / 2) / width;
  const y = (clientY - rect.top - (rect.height - height) / 2) / height;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}

export function bindDesktopInput(video: HTMLVideoElement, send: (input: DesktopInput) => void) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const buttons = new Set<number>();
  const reset = () => {
    buttons.clear();
    send({ type: "reset" });
  };
  const position = (event: MouseEvent, clamp: boolean) => {
    const point = desktopPointer(
      video.getBoundingClientRect(),
      video.videoWidth,
      video.videoHeight,
      event.clientX,
      event.clientY,
      clamp,
    );
    if (point) send({ type: "pointer", ...point });
    return Boolean(point);
  };
  video.addEventListener(
    "mousedown",
    (event) => {
      if (event.button > 2 || !position(event, false)) return;
      event.preventDefault();
      video.focus();
      buttons.add(event.button);
      send({ type: "button", button: event.button, down: true });
    },
    options,
  );
  window.addEventListener(
    "mousemove",
    (event) => {
      if (buttons.size || event.target === video) position(event, buttons.size > 0);
    },
    options,
  );
  window.addEventListener(
    "mouseup",
    (event) => {
      if (!buttons.delete(event.button)) return;
      position(event, true);
      send({ type: "button", button: event.button, down: false });
    },
    options,
  );
  video.addEventListener(
    "wheel",
    (event) => {
      if (!position(event, false)) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? video.clientHeight : 1;
      send({ type: "wheel", dx: event.deltaX * scale, dy: event.deltaY * scale });
    },
    { ...options, passive: false },
  );
  for (const type of ["keydown", "keyup"] as const) {
    video.addEventListener(
      type,
      (event) => {
        if (!event.code) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.code === "Escape" && event.shiftKey) {
          video.blur();
          return;
        }
        send({ type: "key", code: event.code, down: type === "keydown" });
      },
      options,
    );
  }
  video.addEventListener("contextmenu", (event) => event.preventDefault(), options);
  video.addEventListener("blur", reset, options);
  window.addEventListener("blur", reset, options);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) reset();
    },
    options,
  );
  return () => {
    controller.abort();
    reset();
  };
}
