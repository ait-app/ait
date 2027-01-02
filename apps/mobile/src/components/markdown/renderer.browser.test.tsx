import { isWeb } from "@/constants/platform";
import { WEB_RENDERERS } from "./renderers";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { AssistantFileLinkResolverProvider } from "@/assistant-file-links";
import { previewDocument, previewHeight } from "@/file-pane/html-preview-height";
import { UserMessageBody } from "../user-message-body";
import { MarkdownRenderer } from "./renderer";
import { createAssistantSelectionClipboardContent } from "@/assistant-selection-copy/content.web";
import { TAI_MATH_ANSWER, TAI_P95_FORMULA } from "./math-fixture";

vi.mock("react-native-enriched-markdown/src/web/parseMarkdown", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("react-native-enriched-markdown/src/web/parseMarkdown")>();
  return {
    ...actual,
    parseMarkdown: (...args: Parameters<typeof actual.parseMarkdown>) =>
      args[0] === "MATH_PARSE_FAILURE_FIXTURE"
        ? Promise.reject(new Error("Injected parser failure"))
        : actual.parseMarkdown(...args),
    parseMarkdownSync: (...args: Parameters<typeof actual.parseMarkdownSync>) => {
      if (args[0] === "MATH_PARSE_FAILURE_FIXTURE") throw new Error("Injected parser failure");
      return actual.parseMarkdownSync(...args);
    },
  };
});

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

let root: Root | null = null;
let client: QueryClient | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  client?.clear();
  root = null;
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

async function renderMath(text: string, streaming = false) {
  const host =
    document.querySelector<HTMLElement>("[data-testid=math-message]") ??
    document.body.appendChild(document.createElement("div"));
  host.dataset.testid = "math-message";
  root ??= createRoot(host);
  client ??= new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <MarkdownRenderer text={text} streaming={streaming} />
      </QueryClientProvider>,
    ),
  );
  return host;
}

it("loads a settled Codex block once and keeps the frame mounted through fullscreen and zoom", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient();
  const path = "/home/user/.codex/visualizations/thread/ait-handoff.html";
  const text = '切换场景\n\n\uE200visualize\uE202{"path":"' + path + '","title":"推演"}\uE201';
  const bytes = new TextEncoder().encode(
    '<div id="scene"></div><script>document.getElementById("scene").style.height="180px"</script>',
  );
  const readFile = vi.fn(async () => ({
    kind: "text" as const,
    path,
    bytes,
    mime: "text/html",
    size: bytes.length,
    modifiedAt: "now",
  }));
  async function renderReply(done: boolean) {
    await act(async () =>
      root!.render(
        <QueryClientProvider client={client!}>
          <MarkdownRenderer
            allowVisualizations
            text={done ? text + "\n\n**结论**" : text}
            streaming={!done}
            workspaceRoot="/repo"
            serverId="host"
            client={{ readFile }}
          />
        </QueryClientProvider>,
      ),
    );
  }
  await renderReply(false);
  await expect.poll(() => host.textContent).toBe("切换场景");
  expect(readFile).not.toHaveBeenCalled();
  expect(host.querySelector("iframe")).toBeNull();
  await renderReply(true);
  await expect.poll(() => host.querySelector("iframe")?.clientHeight).toBe(188);
  const frame = host.querySelector("iframe")!;
  expect(frame.title).toBe("推演");
  expect(frame.sandbox.value).toBe("allow-scripts");
  expect(frame.srcdoc).toContain("connect-src 'none'");
  expect(frame.srcdoc).toContain("--viz-series-1:");
  expect(frame.srcdoc).toMatch(/--background: #[\da-f]{6}/i);
  expect(host.querySelector("#scene")).toBeNull();
  await expect.poll(() => host.querySelector("strong")?.textContent).toBe("结论");
  await expect.poll(() => host.textContent).toBe("切换场景结论");
  expect(host.querySelector("iframe")).toBe(frame);

  const loaded = vi.fn();
  frame.addEventListener("load", loaded);
  const inlineWidth = frame.clientWidth;
  const inlineTop = frame.getBoundingClientRect().top;
  await act(() => page.getByTestId("visualization-fullscreen").click());
  await expect.poll(() => frame.getBoundingClientRect().width).toBeGreaterThan(inlineWidth);
  expect(frame.closest("dialog")?.matches(":modal")).toBe(true);
  const zoom = page.getByTestId("visualization-zoom-reset");
  await expect.element(zoom).toHaveTextContent("125%");
  await act(() => page.getByTestId("visualization-zoom-in").click());
  await expect.element(zoom).toHaveTextContent("150%");
  await act(() => zoom.click());
  await expect.element(zoom).toHaveTextContent("100%");
  await act(() => page.getByTestId("visualization-close").click());
  await expect.poll(() => host.querySelector("[data-testid=visualization-close]")).toBeNull();
  await expect.poll(() => frame.clientHeight).toBe(188);
  expect(frame.clientWidth).toBe(inlineWidth);
  expect(frame.getBoundingClientRect().top).toBe(inlineTop);
  expect(host.querySelector("iframe")).toBe(frame);
  expect(loaded).not.toHaveBeenCalled();
  expect(readFile).toHaveBeenCalledExactlyOnceWith(
    "~/.codex/visualizations",
    path,
    undefined,
    1024 * 1024,
  );
});

it("opens a fallback as the exact file path, including spaces, percent signs and hashes", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient();
  const path = "/repo/Mac 验收 #1%20.html";
  const onOpenWorkspaceFile = vi.fn();
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <AssistantFileLinkResolverProvider
          workspaceRoot="/repo"
          onOpenWorkspaceFile={onOpenWorkspaceFile}
        >
          <MarkdownRenderer
            allowVisualizations
            text={"\uE200visualize\uE202" + JSON.stringify({ path }) + "\uE201"}
            workspaceRoot="/repo"
          />
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>,
    ),
  );
  await act(() => page.getByText("Mac 验收 #1%20.html").click());
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ path }),
    "preferred",
  );
});

it("stops viewport-driven height feedback but still measures a change of scene", async () => {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.height = "240";
  const heights: number[] = [];
  function resize(event: MessageEvent) {
    if (event.source !== frame.contentWindow) return;
    const height = previewHeight(event.data);
    if (height === null) return;
    heights.push(height);
    frame.height = String(height);
  }
  window.addEventListener("message", resize);
  try {
    frame.srcdoc = previewDocument(
      `<body style="margin:0;padding:4px"><div style="height:100vh"></div>
      <script>
        addEventListener("resize", () => {
          if (innerHeight !== 248) return;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            document.querySelector("div").style.height = "180px";
          }));
        });
      </script>`,
      true,
    );
    document.body.appendChild(frame);
    await expect.poll(() => frame.clientHeight).toBe(188);
    expect(heights).toEqual([248, 188]);
  } finally {
    window.removeEventListener("message", resize);
  }
});

it("typesets the real Tai display formula and inline follow-up using local MathML", async () => {
  const host = await renderMath(TAI_MATH_ANSWER);
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(2);
  const display = host.querySelector<HTMLElement>("[role=math]")!;
  expect(display.getAttribute("aria-label")).toBe(TAI_P95_FORMULA);
  expect(display.querySelector("math")?.getAttribute("display")).toBe("block");
  expect(display.querySelector("mtext")?.textContent).toBe("sorted");
  expect(display.querySelectorAll("mo").length).toBeGreaterThan(4);
  expect(getComputedStyle(display).fontSize).toBe(
    getComputedStyle(host.querySelector("p")!).fontSize,
  );
  expect(getComputedStyle(display).color).toBe(getComputedStyle(host.querySelector("p")!).color);
  expect(document.querySelector('script[src*="katex"],link[href*="cdn"]')).toBeNull();
  host.style.width = "330px";
  expect(display.clientWidth).toBeLessThanOrEqual(330);
  expect(getComputedStyle(display).overflowX).toBe("auto");
  await renderMath(`$$${TAI_P95_FORMULA}+${TAI_P95_FORMULA}$$`);
  await expect.poll(() => host.querySelectorAll("math").length).toBe(1);
  const longFormula = host.querySelector<HTMLElement>("[role=math]")!;
  expect(longFormula.clientWidth).toBeLessThanOrEqual(330);
  expect(longFormula.scrollWidth).toBeGreaterThan(longFormula.clientWidth);
});

it("typesets TeX delimiters as streaming text completes, including next to Chinese text", async () => {
  const text = String.raw`变量\(w_i\)和\(n_i\)。

\[
n_i = \min(w_i, \lambda)`;
  const host = await renderMath(text, true);
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(2);
  await renderMath(text + "\n\\]", true);
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(3);
  expect(host.querySelector('math[display="block"]')?.textContent).toContain("λ");
  expect(host.querySelectorAll("msub").length).toBeGreaterThanOrEqual(4);
});

it("keeps code and incomplete streaming formulas intact, then typesets the completed expression", async () => {
  const literal = "`$n=20$`\n\n```tex\n$$x^2$$\n```\n\nCost: \\$5 and \\$10.";
  const host = await renderMath(`${literal}\n\n$$\\frac{1}{`, true);
  await expect.poll(() => host.querySelectorAll("code").length).toBeGreaterThan(0);
  expect(host.querySelectorAll("math").length).toBe(0);
  expect(host.textContent).toContain("$n=20$");
  expect(host.textContent).toContain("$$x^2$$");
  expect(host.textContent).toContain("$5 and $10");
  await renderMath(`${literal}\n\n$$\\frac{1}{2}$$`, true);
  await expect.poll(() => host.querySelectorAll("math mfrac").length).toBe(1);
});

it("renders invalid or untrusted TeX without injecting HTML, scripts or remote images", async () => {
  const source = String.raw`$\htmlClass{pwned}{x}+\href{javascript:alert(1)}{bad}+\includegraphics{https://invalid.example/pixel}$

$$\definitelyInvalidCommand{x}$$`;
  const host = await renderMath(source);
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(2);
  expect(host.querySelector(".pwned,script,img,a[href^='javascript:']")).toBeNull();
  expect(host.querySelectorAll("math mtext").length).toBeGreaterThan(0);
});

it("recovers math loading after a parser failure when a valid source arrives", async () => {
  const host = await renderMath("MATH_PARSE_FAILURE_FIXTURE", true);
  await expect
    .poll(() => host.querySelector("pre")?.textContent)
    .toBe("MATH_PARSE_FAILURE_FIXTURE");
  await renderMath(TAI_MATH_ANSWER, true);
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(2);
});

it("renders real Markdown paragraphs, code and tables with selectable copy markup", async () => {
  expect(isWeb).toBe(true);
  expect(WEB_RENDERERS).toBeDefined();
  const host = document.createElement("div");
  host.dataset.testid = "assistant-message";
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <MarkdownRenderer
          text={
            "# Title\n\nFirst **bold** paragraph.\n\nSecond paragraph.\n\n```ts\nconst answer = 42;\n```\n\n| Name | Value |\n| --- | --- |\n| Answer | 42 |"
          }
        />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("const answer = 42;");
  await expect.poll(() => host.querySelectorAll("table").length).toBe(1);
  expect(host.querySelector("strong")?.textContent).toBe("bold");
  expect(host.innerHTML).toContain('data-paseo-markdown-language="ts"');
  const range = document.createRange();
  range.selectNodeContents(host);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const content = createAssistantSelectionClipboardContent(selection);
  expect(content?.plainText).toContain("First **bold** paragraph.");
  expect(content?.plainText).toContain("const answer = 42;");
  expect(content?.html).toContain("<strong>bold</strong>");
});

it("preserves literal XML, shell variables and comparisons in prompts and replies", async () => {
  const text = String.raw`**配置** <config>ok</config>，读取 $PATH，再计算 \(0<x>1\)`;
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <div>
          <UserMessageBody message={text} textStyle={{}} />
        </div>
        <div>
          <MarkdownRenderer text={text} />
        </div>
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => host.querySelectorAll("[role=math] math").length).toBe(2);
  for (const message of host.children) {
    expect(message.querySelector("strong")?.textContent).toBe("配置");
    expect(message.textContent).toContain("<config>ok</config>，读取 $PATH");
    expect(message.querySelector("config")).toBeNull();
    expect(message.querySelector("[role=math]")?.getAttribute("aria-label")).toBe("0<x>1");
  }
});

it("keeps a dashboard URL clickable alongside math in a sent prompt", async () => {
  const url = "https://example.com/d/view?var-aid=$__all&var-emi=$__all&refresh=10s";
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <UserMessageBody message={`- 看板： ${url}，计算 $x^2$。`} textStyle={{}} />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => host.querySelector("math")).not.toBeNull();
  const link = host.querySelector("li a");
  expect(link?.getAttribute("href")).toBe(url);
  expect(link?.textContent).toBe(url);
  expect(host.querySelectorAll("[role=math]")).toHaveLength(1);
  expect(host.querySelector(".katex-error")).toBeNull();
});

it("renders sent Markdown and keeps XML examples inside code blocks", async () => {
  const text =
    "# 标题\n\n**重点**\n\n- item\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```xml\n<system-reminder>example</system-reminder>\n```";
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <UserMessageBody message={text} textStyle={{}} />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => host.querySelector("h1")?.textContent).toBe("标题");
  expect(host.querySelector("strong")?.textContent).toBe("重点");
  expect(host.querySelector("li")?.textContent).toContain("item");
  expect(host.querySelector("table")?.textContent).toContain("2");
  await expect
    .poll(() => host.querySelector('[data-paseo-markdown-language="xml"]')?.textContent)
    .toContain("<system-reminder>example</system-reminder>");
});

// Only a real browser shows this: the break after closing CJK punctuation is the browser's own,
// and it disappears when the code that follows carries a bidi embedding.
it.each([
  ["an ideographic comma", "、"],
  ["a full-width comma", "，"],
  ["a full stop", "。"],
  ["a full-width colon", "："],
  ["a closing bracket", "）"],
])("wraps inline code separated by %s inside the pane", async (_name, separator) => {
  const names = ["alpha_beta", "gamma_delta", "epsilon_zeta", "eta_theta", "iota_kappa", "nu_xi"];
  const host = document.body.appendChild(document.createElement("div"));
  host.style.width = "320px";
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}>
        <MarkdownRenderer text={names.map((name) => `\`${name}\``).join(separator)} />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => host.querySelectorAll("code").length).toBe(names.length);

  const boxes = [...host.querySelectorAll("code")].map((code) => code.getBoundingClientRect());
  const paneRight = host.getBoundingClientRect().right;
  expect(Math.max(...boxes.map((box) => box.right))).toBeLessThanOrEqual(paneRight);
  expect(new Set(boxes.map((box) => box.top)).size).toBeGreaterThan(1);
  expect(host.scrollWidth).toBe(host.clientWidth);
});
