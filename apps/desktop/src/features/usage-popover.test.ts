import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usagePopoverHtml } from "./usage-popover.js";
import { quotaCopy, QuotaLocaleSchema } from "./usage-tray-i18n.js";
import { quotaSnapshot } from "./usage-tray-model.js";

const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

async function preview(locale = "zh-CN", selectedHostId: string | null = null) {
  const snapshot = quotaSnapshot(
    {
      locale,
      hosts: [
        {
          serverId: "mac",
          label: "Mac",
          status: "ready",
          providers: [
            {
              providerId: "codex",
              displayName: "<img src=x onerror=alert(1)>",
              status: "available",
              planLabel: "Pro",
              windows: [
                { id: "primary", label: "5h", remainingPct: 74, resetsAt: "2099-01-01T00:00:00Z" },
              ],
            },
          ],
        },
      ],
    },
    null,
    Date.now(),
  );
  let update: () => Promise<void> = async () => {};
  const action = vi.fn(async (name: string, value?: string) => {
    if (name === "select-host") selectedHostId = value || null;
  });
  const resize = vi.fn().mockResolvedValue(undefined);
  let resized = () => {};
  const bridge = {
    snapshot: async () => ({ ...snapshot, copy: quotaCopy(snapshot.locale), selectedHostId }),
    action,
    resize,
    onChange: (listener: () => Promise<void>) => {
      update = listener;
    },
  };
  const dom = new JSDOM(usagePopoverHtml(locale), {
    runScripts: "dangerously",
    beforeParse(window) {
      Object.assign(window, {
        aitQuota: bridge,
        ResizeObserver: class {
          constructor(callback: () => void) {
            resized = callback;
          }
          observe() {}
        },
      });
    },
  });
  windows.push(dom);
  await update();
  return { document: dom.window.document, snapshot, update, action, resize, resized };
}

describe("quota panel", () => {
  it("renders provider labels as text and sends pin actions through the narrow bridge", async () => {
    const { document, action, snapshot } = await preview();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector(".remaining")?.textContent).toBe("剩余 74%");
    (document.querySelector(".pin") as HTMLButtonElement).click();
    expect(action).toHaveBeenCalledWith("pin", snapshot.reports[0]?.id);
  });
  it("hides expired data instead of presenting cached percentages as current", async () => {
    const { document, snapshot, update } = await preview();
    snapshot.updatedAt = 0;
    await update();
    expect(document.querySelector('[role="meter"]')).toBeNull();
    expect(document.querySelector("#reports")?.textContent).toContain("数据已过期");
  });
  it("keeps a missing pin and distinguishes an offline host from an online host awaiting quota", async () => {
    const { document, action, snapshot, update } = await preview("en");
    const pinnedId = snapshot.reports[0]!.id;
    const host = { serverId: "mac", label: "Mac", providers: [] };
    const now = Date.now();
    const copy = quotaCopy("en");
    for (const [hosts, updatedAt, message] of [
      [[], 0, copy.connecting],
      [[{ ...host, status: "loading" }], now, copy.loading],
      [[{ ...host, status: "error", failure: "timeout" }], now, copy.timeout],
      [[{ ...host, status: "ready" }], now, copy.unavailable],
      [[], now, copy.pinnedOffline],
    ] as const) {
      Object.assign(snapshot, quotaSnapshot({ hosts: [...hosts] }, pinnedId, updatedAt));
      await update();
      const unpin = document.querySelector<HTMLButtonElement>("#reports .empty button")!;
      expect(unpin.parentElement?.textContent).toBe(message + copy.unpin);
    }
    document.querySelector<HTMLButtonElement>("#reports .empty button")!.click();
    expect(action).toHaveBeenCalledWith("pin", "");
  });
  it("does not treat unknown or reset quota windows as a current percentage", async () => {
    const { document, snapshot, update } = await preview();
    const window = snapshot.reports[0]!.windows[0]!;
    window.remainingPct = null;
    await update();
    expect(document.querySelector(".remaining")?.textContent).toBe("剩余额度未知");
    expect(document.querySelector('[role="meter"]')).toBeNull();
    window.remainingPct = 74;
    window.resetsAt = "2020-01-01T00:00:00Z";
    await update();
    expect(document.querySelector(".remaining")?.textContent).toBe("剩余额度未知");
    expect(document.querySelector('[role="meter"]')).toBeNull();
  });
  it("switches all panel copy, direction, reset durations, dates and numbers without losing the selected device", async () => {
    const { document, snapshot, update } = await preview("en");
    const devices = document.querySelector("select")!;
    const report = snapshot.reports[0]!;
    report.windows[0]!.resetsAt = new Date(Date.now() + 32 * 60_000).toISOString();
    report.fetchedAt = "2026-05-01T23:17:00Z";
    report.balances = [{ id: "usd", label: "Wallet", remaining: 1234.5, unit: "usd" }];
    for (const locale of QuotaLocaleSchema.options) {
      snapshot.locale = locale;
      await update();
      const copy = quotaCopy(locale);
      expect(document.documentElement.lang).toBe(locale);
      expect(document.documentElement.dir).toBe(locale === "ar" ? "rtl" : "ltr");
      expect(document.title).toBe(copy.widgetName);
      expect(devices.selectedOptions[0].text).toBe(copy.allDevices);
      expect(devices.getAttribute("aria-label")).toBe(copy.selectDevice);
      expect(document.querySelector("#title")?.textContent).toBe(copy.title);
      expect(document.querySelector("footer button")?.textContent).toBe(copy.refresh);
      const text = document.querySelector("#reports")!.textContent;
      expect(text).toContain(new Intl.NumberFormat(locale, { style: "percent" }).format(0.74));
      expect(text).toContain(
        new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          currencyDisplay: "code",
        }).format(1234.5),
      );
      expect(text).toContain(new Date(report.fetchedAt).toLocaleString(locale));
      expect(text).toContain(
        new Intl.DurationFormat(locale, { style: "short" }).format({ minutes: 32 }),
      );
      expect(text).not.toContain("{{");
    }
  });
  it("keeps application controls out of the display panel", async () => {
    const { document } = await preview();
    expect(document.querySelector('[data-action="open"]')).toBeNull();
    expect(document.querySelector('[data-action="quit"]')).toBeNull();
    expect(document.querySelector('[data-action="widget"]')).toBeNull();
  });
  it("defaults to all machines, groups every provider and keeps the device filter across refresh", async () => {
    const { document, snapshot, update, action } = await preview();
    const codex = snapshot.reports[0]!;
    codex.providerName = "Codex";
    const claude = { ...codex, id: "mac/claude", providerName: "Claude", plan: "Max" };
    const linux = { ...codex, id: "linux/codex", hostId: "linux", plan: "Plus" };
    snapshot.reports = [codex, linux, claude];
    await update();
    const select = document.querySelector("select")!;
    expect(select.value).toBe("");
    expect(Array.from(select.options, (option) => option.text)).toEqual([
      "所有在线设备",
      "Mac (1)",
      "Mac (2)",
    ]);
    const groups = () =>
      Array.from(document.querySelectorAll(".device-group"), (group) =>
        Array.from(group.querySelectorAll(".provider-name"), (name) => name.textContent),
      );
    expect(groups()).toEqual([["Codex", "Claude"], ["Codex"]]);
    expect(document.querySelectorAll("[role=tab]")).toHaveLength(0);
    select.value = "mac";
    select.dispatchEvent(new document.defaultView!.Event("change"));
    await update();
    expect(select.value).toBe("mac");
    expect(groups()).toEqual([["Codex", "Claude"]]);
    document.querySelectorAll<HTMLButtonElement>(".pin")[1].click();
    expect(action).toHaveBeenCalledWith("pin", claude.id);
    snapshot.reports = [linux];
    await update();
    expect(select.value).toBe("");
    expect(groups()).toEqual([["Codex"]]);
  });
  it("keeps the footer to a single update-and-refresh row", async () => {
    const { document, action } = await preview();
    const footer = document.querySelector("footer")!;
    expect(footer.children).toHaveLength(1);
    expect(footer.textContent).not.toContain("仅在线设备");
    expect(footer.querySelector("#updated")).not.toBeNull();
    (footer.querySelector('[data-action="refresh"]') as HTMLButtonElement).click();
    expect(action).toHaveBeenCalledWith("refresh");
  });
  it("restores a saved device after discovery and remembers an explicit switch back to all", async () => {
    const { document, snapshot, action, update } = await preview("en", "linux");
    const select = document.querySelector("select")!;
    const mac = snapshot.reports[0]!;
    const linux = { ...mac, hostId: "linux", hostName: "Linux", plan: "Plus" };
    expect(select.value).toBe("");
    expect(action).not.toHaveBeenCalled();
    snapshot.reports.push(linux);
    await update();
    expect(select.value).toBe("linux");
    expect(document.querySelector(".plan")?.textContent).toBe("Plus");
    snapshot.reports = [mac];
    await update();
    expect(select.value).toBe("");
    snapshot.reports = [{ ...linux, hostName: "Renamed" }, mac];
    await update();
    expect(select.selectedOptions[0].text).toBe("Renamed");
    select.value = "";
    select.dispatchEvent(new document.defaultView!.Event("change"));
    expect(action).toHaveBeenCalledWith("select-host", "");
    await update();
    expect(select.value).toBe("");
    expect(document.querySelectorAll(".device-group")).toHaveLength(2);
  });
  it("reports both growing and shrinking content without duplicate resize requests", async () => {
    const { document, resize, resized } = await preview();
    const content = document.getElementById("content")!;
    Object.defineProperty(content, "scrollHeight", { value: 600, configurable: true });
    resized();
    expect(resize).toHaveBeenLastCalledWith(600);
    resized();
    expect(resize).toHaveBeenCalledOnce();
    Object.defineProperty(content, "scrollHeight", { value: 300 });
    resized();
    expect(resize).toHaveBeenLastCalledWith(300);
  });
});
