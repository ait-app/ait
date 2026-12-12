import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { getDesktopHost } from "@/desktop/host";

type CursorPoint = { browserId: string; x: number; y: number; pressed: boolean };

// The arrow's tip is the drawing's origin. The box spans the press ring (radius up to 13.5 around
// the tip) and the arrow with its outline (about 19 x 20.3 below and right of the tip).
const CURSOR_ORIGIN = 14;
const CURSOR_BOX = 35;

function isCursorPoint(event: unknown): event is CursorPoint {
  if (!event || typeof event !== "object") return false;
  return (
    "browserId" in event &&
    typeof event.browserId === "string" &&
    "x" in event &&
    typeof event.x === "number" &&
    Number.isFinite(event.x) &&
    "y" in event &&
    typeof event.y === "number" &&
    Number.isFinite(event.y) &&
    "pressed" in event &&
    typeof event.pressed === "boolean"
  );
}

/** A sibling of the guest on its clipped resident surface, not part of the page or its screenshots. */
export function AgentCursor({
  browserId,
  webviewRef,
}: {
  browserId: string;
  webviewRef: RefObject<HTMLElement | null>;
}) {
  const [point, setPoint] = useState<
    (CursorPoint & { sequence: number; surface: HTMLElement }) | null
  >(null);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let guest: HTMLElement | null = null;
    let sequence = 0;
    let disposed = false;
    const clear = () => {
      clearTimeout(timeout);
      setPoint(null);
    };
    const unsubscribe = getDesktopHost()?.events?.on?.("browser-agent-cursor", (event) => {
      if (disposed || !isCursorPoint(event) || event.browserId !== browserId) return;
      const webview = webviewRef.current;
      const surface = webview?.parentElement;
      if (!webview || !surface || surface.getAttribute("aria-hidden") !== "false") return;
      if (webview !== guest) {
        guest?.removeEventListener("did-start-navigation", clear);
        guest = webview;
        guest.addEventListener("did-start-navigation", clear);
      }
      clearTimeout(timeout);
      const bounds = webview.getBoundingClientRect();
      const clip = surface.getBoundingClientRect();
      setPoint({
        ...event,
        surface,
        sequence: ++sequence,
        x: event.x + bounds.left - clip.left,
        y: event.y + bounds.top - clip.top,
      });
      timeout = setTimeout(clear, 1100);
    });
    return () => {
      disposed = true;
      clearTimeout(timeout);
      guest?.removeEventListener("did-start-navigation", clear);
      if (typeof unsubscribe === "function") unsubscribe();
      else void unsubscribe?.then((off) => off());
    };
  }, [browserId, webviewRef]);

  if (!point) return null;
  return createPortal(
    <svg
      key={point.sequence}
      aria-hidden="true"
      data-agent-cursor=""
      width={CURSOR_BOX}
      height={CURSOR_BOX}
      viewBox={`${-CURSOR_ORIGIN} ${-CURSOR_ORIGIN} ${CURSOR_BOX} ${CURSOR_BOX}`}
      style={{
        position: "absolute",
        top: point.y - CURSOR_ORIGIN,
        left: point.x - CURSOR_ORIGIN,
        zIndex: 1,
        pointerEvents: "none",
      }}
    >
      <g>
        <animate attributeName="opacity" from="1" to="0" begin="0.8s" dur="0.25s" fill="freeze" />
        {point.pressed && (
          <circle r="10" fill="#20744a" fillOpacity="0.15" stroke="#71c99a">
            <animate attributeName="r" from="4" to="13" dur="0.3s" />
            <animate attributeName="opacity" from="1" to="0" dur="0.3s" fill="freeze" />
          </circle>
        )}
        <path
          d="M0 0 4.3 18.3 8.2 12.6 13 19.6 16.5 17.3 11.7 10.4 18.3 9.5Z"
          fill="#20744a"
          stroke="white"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </g>
    </svg>,
    point.surface,
  );
}
