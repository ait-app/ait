import { withPreviewCsp } from "./html-preview-csp";

export interface FileHtmlPreviewProps {
  html: string;
  testID?: string;
  title?: string;
  onContentHeight?: (height: number) => void;
  onFailure?: () => void;
}

// Inline previews can grow or shrink. Observe the body, not the viewport, so a
// previously tall preview can shrink when the user switches to a smaller scene.
// A 100vh scene plus padding would grow the viewport by that padding on every
// resize. Ignore the echoed delta when the host just applied our last height.
const REPORT_HEIGHT = `<script>
(() => {
  let lastHeight, lastDelta;
  new ResizeObserver(() => {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    const delta = height - window.innerHeight;
    if (delta && lastHeight === window.innerHeight && delta === lastDelta) return;
    lastHeight = height;
    lastDelta = delta;
    const message = "ait-html-height:" + height;
    if (window.parent !== window) window.parent.postMessage(message, "*");
    else window.ReactNativeWebView?.postMessage(message);
  }).observe(document.body);
})();
</script>`;

export function previewDocument(html: string, measure: boolean) {
  return withPreviewCsp(measure ? html + REPORT_HEIGHT : html);
}

// The document is untrusted. Its only input to the host is a bounded height.
export function previewHeight(message: unknown): number | null {
  if (typeof message !== "string" || !/^ait-html-height:\d{1,8}$/.test(message)) return null;
  return Math.max(48, Math.min(1024, Number(message.slice("ait-html-height:".length))));
}
