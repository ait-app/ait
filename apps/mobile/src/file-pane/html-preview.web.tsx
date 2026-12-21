import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { previewDocument, previewHeight, type FileHtmlPreviewProps } from "./html-preview-height";

// `allow-scripts` alone: the file gets an opaque origin, so a plan page can run
// its own scripts (Excalidraw, charts) but cannot reach the Paseo app's DOM,
// cookies, or storage, and cannot navigate the top window. Agent-written HTML is
// not trusted markup. No popup tokens — a preview is a viewer, not a browser, and
// escaping the sandbox to open one buys nothing for reading a local plan. The same
// isolation means storage APIs throw inside the frame; pages that want to persist
// state have to export.
//
// A sandboxed frame may still navigate *itself*, and nothing in CSP stops that
// (see html-preview-csp.ts). That is the one hole left on web, it is bounded to
// the page's own contents, and it is documented in SECURITY.md rather than papered
// over with a directive browsers ignore.
const SANDBOX = "allow-scripts";

const iframeStyle = {
  flex: 1,
  minHeight: 0,
  border: "none",
} as const;

export function FileHtmlPreview({ html, testID, title, onContentHeight }: FileHtmlPreviewProps) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const measure = !!onContentHeight;
  const document = useMemo(() => previewDocument(html, measure), [html, measure]);
  useLayoutEffect(() => {
    if (!onContentHeight) return;
    function receive(event: MessageEvent) {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const height = previewHeight(event.data);
      if (height !== null) onContentHeight?.(height);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [onContentHeight]);
  return (
    <iframe
      ref={frame}
      data-testid={testID}
      title={title ?? t("panels.file.editor.preview")}
      srcDoc={document}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      style={{ ...iframeStyle, backgroundColor: measure ? "transparent" : "white" }}
    />
  );
}
