/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopAttachedBrowserRegistration } from "@/desktop/host";
import { createFixedBrowserViewport, RESPONSIVE_BROWSER_VIEWPORT } from "@/desktop/browser/store";
import {
  applyInactiveBrowserWebviewViewport,
  clearResidentBrowserWebviewsForTests,
  ensureResidentBrowserWebview,
  getResidentBrowserWebview,
  prepareBrowserWebview,
  presentBrowserWebview,
  releaseResidentBrowserWebview,
  rememberBrowserWebviewSize,
  removeResidentBrowserWebview,
  resizeResidentBrowserWebview,
  takeResidentBrowserWebview,
  type BrowserWebviewProfileHost,
} from "./resident-webviews";

const RESIDENT_HOST_ID = "paseo-browser-resident-webviews";

function profileHost(
  registerAttachedBrowser: BrowserWebviewProfileHost["registerAttachedBrowser"] = async () =>
    undefined,
): BrowserWebviewProfileHost {
  return { profilePartition: "persist:ait-browser", registerAttachedBrowser };
}

function ensure(browserId: string, url = "https://example.test/"): HTMLElement {
  const webview = ensureResidentBrowserWebview({
    browserId,
    workspaceId: "workspace-1",
    url,
    profileHost: profileHost(),
  });
  if (!webview) throw new Error(`Expected a resident webview for ${browserId}`);
  return webview;
}

function box(rect: { left: number; top: number; width: number; height: number }): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  element.getBoundingClientRect = () =>
    ({ ...rect, x: rect.left, y: rect.top, right: 0, bottom: 0, toJSON: () => rect }) as DOMRect;
  return element;
}

function surfaceOf(webview: HTMLElement): HTMLElement {
  const surface = webview.parentElement;
  if (!surface) throw new Error("Expected the webview to be attached to a surface");
  return surface;
}

afterEach(() => {
  clearResidentBrowserWebviewsForTests();
  document.body.replaceChildren();
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("preparing a browser webview", () => {
  it("configures the guest for the workspace profile and initial URL", () => {
    const webview = document.createElement("webview") as HTMLElement & { src?: string };

    prepareBrowserWebview(webview, {
      browserId: "browser-1",
      workspaceId: "workspace-1",
      initialUrl: "https://example.test/start",
      profileHost: profileHost(),
    });

    expect(webview.getAttribute("data-paseo-browser-id")).toBe("browser-1");
    expect(webview.getAttribute("partition")).toBe("persist:ait-browser");
    expect(webview.getAttribute("allowpopups")).toBe("true");
    expect(webview.getAttribute("spellcheck")).toBe("false");
    expect(webview.src).toBe("https://example.test/start");
  });

  it("registers the guest with the main process every time it attaches", async () => {
    const registrations: DesktopAttachedBrowserRegistration[] = [];
    const webview = Object.assign(document.createElement("webview"), {
      getWebContentsId: vi.fn().mockReturnValueOnce(7).mockReturnValueOnce(8),
    });
    prepareBrowserWebview(webview, {
      browserId: "browser-1",
      workspaceId: "workspace-1",
      profileHost: profileHost(async (input) => {
        registrations.push(input);
      }),
    });
    expect((webview as HTMLElement & { src?: string }).src).toBeUndefined();

    webview.dispatchEvent(new Event("did-attach"));
    webview.dispatchEvent(new Event("did-attach"));

    expect(registrations).toEqual([
      { browserId: "browser-1", workspaceId: "workspace-1", webContentsId: 7 },
      { browserId: "browser-1", workspaceId: "workspace-1", webContentsId: 8 },
    ]);
  });

  it("logs a registration the main process rejected", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("unknown workspace");
    const webview = Object.assign(document.createElement("webview"), {
      getWebContentsId: () => 7,
    });
    prepareBrowserWebview(webview, {
      browserId: "browser-1",
      workspaceId: "workspace-1",
      profileHost: profileHost(async () => {
        throw failure;
      }),
    });

    webview.dispatchEvent(new Event("did-attach"));
    await Promise.resolve();
    await Promise.resolve();

    expect(logged).toHaveBeenCalledWith("[browser-webview] attached registration failed", failure);
  });

  it("uses the desktop host's browser bridge when no profile host is given", () => {
    window.paseoDesktop = {
      browser: { profilePartition: "persist:host-profile", registerAttachedBrowser: vi.fn() },
    };
    const webview = document.createElement("webview");

    prepareBrowserWebview(webview, { browserId: "browser-1", workspaceId: "workspace-1" });

    expect(webview.getAttribute("partition")).toBe("persist:host-profile");
  });

  it.each([
    ["no desktop host", undefined],
    ["an in-memory partition", { profilePartition: "ait", registerAttachedBrowser: vi.fn() }],
    ["no registration API", { profilePartition: "persist:ait" }],
  ])("refuses to create a guest with %s", (_label, browser) => {
    if (browser) window.paseoDesktop = { browser };

    expect(() =>
      prepareBrowserWebview(document.createElement("webview"), {
        browserId: "browser-1",
        workspaceId: "workspace-1",
      }),
    ).toThrow("Electron browser profile bridge is unavailable");
  });
});

describe("resident browser webviews", () => {
  it("parks a new webview in a 1x1 surface inside the permanent host", () => {
    const webview = ensure("browser-1");

    const surface = surfaceOf(webview);
    const host = document.getElementById(RESIDENT_HOST_ID);
    expect(surface.parentElement).toBe(host);
    expect(surface.getAttribute("data-paseo-browser-surface")).toBe("browser-1");
    expect(surface.getAttribute("aria-hidden")).toBe("true");
    expect(surface.style.width).toBe("1px");
    expect(surface.style.height).toBe("1px");
    expect(surface.style.pointerEvents).toBe("none");
    expect(host?.style.position).toBe("fixed");
    expect(host?.style.width).toBe("100vw");
    expect(webview.style.width).toBe("1280px");
    expect(webview.style.height).toBe("800px");
    expect(webview.style.position).toBe("absolute");
  });

  it("reuses the resident webview instead of creating another guest", () => {
    const first = ensure("browser-1");
    const second = ensure(" browser-1 ", "https://example.test/other");
    const other = ensure("browser-2");

    expect(second).toBe(first);
    expect(other).not.toBe(first);
    expect(document.querySelectorAll("webview")).toHaveLength(2);
    expect(document.querySelectorAll(`#${RESIDENT_HOST_ID}`)).toHaveLength(1);
    expect(getResidentBrowserWebview("browser-1")).toBe(first);
    expect(takeResidentBrowserWebview("browser-2")).toBe(other);
  });

  it("adopts a webview already in the document that it lost track of", () => {
    const stray = document.createElement("webview");
    stray.setAttribute("data-paseo-browser-id", "browser-9");
    const pane = document.createElement("div");
    pane.appendChild(stray);
    document.body.appendChild(pane);

    expect(getResidentBrowserWebview("browser-9")).toBe(stray);
    expect(ensure("browser-9")).toBe(stray);
    expect(stray.parentElement).toBe(pane);
    expect(takeResidentBrowserWebview("browser-9")).toBeNull();
  });

  it("re-parks an untracked webview left directly inside the resident host", () => {
    ensure("browser-1");
    const host = document.getElementById(RESIDENT_HOST_ID) as HTMLElement;
    const stray = document.createElement("webview");
    stray.setAttribute("data-paseo-browser-id", "browser-9");
    host.appendChild(stray);

    expect(ensure("browser-9")).toBe(stray);

    expect(surfaceOf(stray).getAttribute("data-paseo-browser-surface")).toBe("browser-9");
    expect(takeResidentBrowserWebview("browser-9")).toBe(stray);
  });

  it("ignores blank browser ids", () => {
    const orphan = document.createElement("webview");
    document.body.appendChild(orphan);

    expect(
      ensureResidentBrowserWebview({ browserId: "  ", workspaceId: "w", url: "https://a.test" }),
    ).toBeNull();
    expect(getResidentBrowserWebview("")).toBeNull();
    expect(takeResidentBrowserWebview(" ")).toBeNull();
    expect(resizeResidentBrowserWebview({ browserId: "", width: 10, height: 10 })).toBeNull();
    removeResidentBrowserWebview(" ");
    presentBrowserWebview(" ", orphan, box({ left: 0, top: 0, width: 1, height: 1 }), orphan, {
      mode: "responsive",
    });
    expect(orphan.parentElement).toBe(document.body);

    releaseResidentBrowserWebview(" ", orphan);
    expect(orphan.isConnected).toBe(false);
  });

  it("removes a closed browser's webview, surface and remembered size", () => {
    const webview = ensure("browser-1");
    const surface = surfaceOf(webview);
    rememberBrowserWebviewSize({ browserId: "browser-1", width: 640, height: 480 });

    removeResidentBrowserWebview("browser-1");

    expect(webview.isConnected).toBe(false);
    expect(surface.isConnected).toBe(false);
    expect(getResidentBrowserWebview("browser-1")).toBeNull();
    expect(ensure("browser-1").style.width).toBe("1280px");
  });
});

describe("browser webview sizing", () => {
  it("remembers rounded pane sizes and rejects empty ones", () => {
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 640.4, height: 0.2 }),
    ).toEqual({ width: 640, height: 1 });
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 0, height: 480 }),
    ).toBeNull();
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 10, height: -1 }),
    ).toBeNull();
    expect(rememberBrowserWebviewSize({ browserId: " ", width: 10, height: 10 })).toBeNull();

    expect(ensure("browser-1").style.width).toBe("640px");
  });

  it("resizes a parked webview for automation", () => {
    const webview = ensure("browser-1");

    expect(
      resizeResidentBrowserWebview({ browserId: "browser-1", width: 390, height: 844 }),
    ).toEqual({ width: 390, height: 844 });
    expect(webview.style.width).toBe("390px");
    expect(webview.style.height).toBe("844px");
    expect(webview.style.display).toBe("flex");

    expect(
      resizeResidentBrowserWebview({ browserId: "browser-1", width: 0, height: 844 }),
    ).toBeNull();
    expect(resizeResidentBrowserWebview({ browserId: "unseen", width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600,
    });
  });

  it("keeps a background webview at its fixed device size", () => {
    const webview = ensure("browser-1");

    applyInactiveBrowserWebviewViewport("browser-1", webview, createFixedBrowserViewport(412, 915));
    expect(webview.style.width).toBe("412px");
    expect(webview.style.height).toBe("915px");

    applyInactiveBrowserWebviewViewport("browser-1", webview, RESPONSIVE_BROWSER_VIEWPORT);
    expect(webview.style.width).toBe("412px");
    expect(webview.style.display).toBe("inline-flex");
  });
});

describe("presenting a browser webview", () => {
  it("moves the surface over the pane and fills a responsive viewport", () => {
    const webview = ensure("browser-1");
    const anchor = box({ left: 100.4, top: 50.6, width: 800, height: 600 });
    const clip = box({ left: 100.4, top: 50.6, width: 800, height: 600 });

    presentBrowserWebview("browser-1", webview, anchor, clip, RESPONSIVE_BROWSER_VIEWPORT);

    const surface = surfaceOf(webview);
    expect(surface.getAttribute("aria-hidden")).toBe("false");
    expect(surface.style.left).toBe("101px");
    expect(surface.style.top).toBe("51px");
    expect(surface.style.width).toBe("799px");
    expect(surface.style.height).toBe("599px");
    expect(surface.style.pointerEvents).toBe("auto");
    expect(surface.style.display).toBe("flex");
    expect(webview.style.width).toBe("800px");
    expect(webview.style.height).toBe("600px");
    expect(webview.style.left).toBe("-1px");
    expect(webview.style.top).toBe("0px");
    expect(webview.style.zIndex).toBe("");
  });

  it("clips a fixed device frame to the visible part of the pane", () => {
    const webview = ensure("browser-1");
    const anchor = box({ left: 300, top: 40, width: 390, height: 844 });
    const clip = box({ left: 200, top: 100, width: 600, height: 500 });

    presentBrowserWebview("browser-1", webview, anchor, clip, createFixedBrowserViewport(390, 844));

    const surface = surfaceOf(webview);
    expect(surface.style.left).toBe("300px");
    expect(surface.style.top).toBe("100px");
    expect(surface.style.width).toBe("390px");
    expect(surface.style.height).toBe("500px");
    expect(webview.style.width).toBe("390px");
    expect(webview.style.height).toBe("844px");
    expect(webview.style.top).toBe("-60px");
  });

  it("makes a surface with no visible area inert, then parks it again on release", () => {
    const webview = document.createElement("webview");
    const anchor = box({ left: 0, top: 0, width: 300, height: 200 });
    const clip = box({ left: 500, top: 0, width: 100, height: 200 });

    presentBrowserWebview("browser-1", webview, anchor, clip, RESPONSIVE_BROWSER_VIEWPORT);

    const surface = surfaceOf(webview);
    expect(surface.style.width).toBe("0px");
    expect(surface.style.pointerEvents).toBe("none");

    releaseResidentBrowserWebview("browser-1", webview);
    expect(surfaceOf(webview)).toBe(surface);
    expect(surface.getAttribute("aria-hidden")).toBe("true");
    expect(surface.style.width).toBe("1px");
    expect(takeResidentBrowserWebview("browser-1")).toBe(webview);
  });
});
