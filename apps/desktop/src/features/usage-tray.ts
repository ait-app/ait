import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from "electron";
import path from "node:path";
import { usagePopoverHtml } from "./usage-popover.js";
import { usagePopoverBounds } from "./usage-popover-layout.js";
import { createUsageWidgetWriter } from "./usage-widget.js";
import {
  UsageTrayUpdateSchema,
  quotaSnapshot,
  type UsageTraySnapshot,
} from "./usage-tray-model.js";
import { quotaCopy, quotaSystemLocale } from "./usage-tray-i18n.js";
import { createQuotaPreferences } from "./usage-tray-preferences.js";
import { debuglog } from "node:util";

const debugQuota = debuglog("ait-quota");
let openQuotaPanel: (() => void) | null = null;

export function openUsageTray(): void {
  openQuotaPanel?.();
}

export function registerUsageTray(options: {
  isAppWindow: (contents: Electron.WebContents) => boolean;
  open: () => Promise<unknown>;
  onError: (error: unknown) => void;
}): void {
  if (process.platform !== "darwin") return;
  const icon = nativeImage.createFromPath(
    app.isPackaged
      ? path.join(process.resourcesPath, "trayTemplate.png")
      : path.resolve(__dirname, "../../assets/trayTemplate.png"),
  );
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setTitle("");
  const preferences = createQuotaPreferences(app.getPath("userData"));
  let pinnedId = preferences.read("pin");
  let selectedHostId = preferences.read("device");
  let source: UsageTraySnapshot = {
    locale: quotaSystemLocale(app.getPreferredSystemLanguages()),
    hosts: [],
  };
  let snapshot = quotaSnapshot(source, pinnedId, 0);
  let copy = quotaCopy(snapshot.locale);
  tray.setToolTip(copy.trayTooltip);
  let quitting = false;
  let popover: BrowserWindow | null = null;
  let contentHeight = 180;
  const widget = createUsageWidgetWriter(process.resourcesPath, options.onError);
  const publisher = () =>
    BrowserWindow.getAllWindows()
      .filter((window) => options.isAppWindow(window.webContents))
      .sort((left, right) => left.webContents.id - right.webContents.id)[0];
  const refresh = (force: boolean) =>
    publisher()?.webContents.send("paseo:event:usage-tray-refresh", force);
  const render = () => {
    popover?.webContents.send("ait:quota:changed");
  };
  const layoutPopover = () => {
    if (!popover || popover.isDestroyed()) return;
    const anchor = tray.getBounds();
    popover.setBounds(
      usagePopoverBounds(anchor, screen.getDisplayMatching(anchor).workArea, contentHeight),
    );
  };
  const showWidgetInstructions = () =>
    dialog.showMessageBox({
      type: "info",
      title: copy.addWidget,
      message: widget.available ? copy.widgetInstructions : copy.widgetUnavailable,
      detail: copy.widgetDetail,
      buttons: [copy.understood],
    });
  const show = () => {
    if (!popover || popover.isDestroyed()) {
      const anchor = tray.getBounds();
      popover = new BrowserWindow({
        ...usagePopoverBounds(anchor, screen.getDisplayMatching(anchor).workArea, contentHeight),
        show: false,
        frame: false,
        resizable: false,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: {
          preload: path.join(__dirname, "usage-popover-preload.js"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      popover.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      popover.webContents.on("will-navigate", (event) => event.preventDefault());
      popover.on("blur", () => popover?.hide());
      popover.on("closed", () => {
        popover = null;
      });
      popover.once("ready-to-show", show);
      void popover
        .loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(usagePopoverHtml(snapshot.locale))}`,
        )
        .catch(options.onError);
      return;
    }
    layoutPopover();
    popover.show();
    popover.focus();
    render();
  };
  openQuotaPanel = show;
  tray.on("click", () => {
    if (popover?.isVisible()) popover.hide();
    else show();
  });
  tray.on("right-click", () =>
    tray.popUpContextMenu(
      Menu.buildFromTemplate([
        { label: copy.title, click: show },
        {
          label: copy.addWidget,
          click: () => {
            void showWidgetInstructions().catch(options.onError);
          },
        },
        {
          label: copy.openApp,
          click: () => {
            void options.open().catch(options.onError);
          },
        },
        { label: copy.quitApp, click: () => app.quit() },
      ]),
    ),
  );
  const admitted = (event: Electron.IpcMainInvokeEvent) =>
    event.senderFrame === event.sender.mainFrame && options.isAppWindow(event.sender);
  const isPopover = (event: Electron.IpcMainInvokeEvent) =>
    event.senderFrame === event.sender.mainFrame && event.sender === popover?.webContents;
  ipcMain.handle("ait:quota:snapshot", (event) => {
    if (!isPopover(event)) throw new Error("Quota panel required");
    return { ...snapshot, copy, selectedHostId };
  });
  ipcMain.handle("ait:quota:resize", (event, height: unknown) => {
    if (!isPopover(event)) throw new Error("Quota panel required");
    if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return;
    contentHeight = height;
    layoutPopover();
  });
  ipcMain.handle("ait:quota:action", async (event, action: unknown, value: unknown) => {
    if (!isPopover(event)) throw new Error("Quota panel required");
    switch (action) {
      case "select-host": {
        if (
          typeof value !== "string" ||
          (value && !source.hosts.some((host) => host.serverId === value))
        ) {
          throw new Error("Invalid quota device");
        }
        selectedHostId = value || null;
        await preferences.write("device", selectedHostId);
        return;
      }
      case "pin": {
        if (
          typeof value !== "string" ||
          (value && !snapshot.reports.some((report) => report.id === value))
        )
          throw new Error("Invalid quota selection");
        pinnedId = value || null;
        snapshot = { ...snapshot, pinnedId, pinNotice: null };
        render();
        widget.publish(snapshot);
        await preferences.write("pin", pinnedId);
        return;
      }
      case "refresh":
        refresh(true);
        return;
      default:
        throw new Error("Unknown quota action");
    }
  });
  ipcMain.handle(
    "ait:usage-tray:publisher",
    (event) => admitted(event) && publisher()?.webContents.id === event.sender.id,
  );
  ipcMain.handle("ait:usage-tray:publish", (event, value: unknown) => {
    if (!admitted(event) || publisher()?.webContents.id !== event.sender.id) return;
    const update = UsageTrayUpdateSchema.parse(value);
    const locale = update.locale ?? snapshot.locale;
    if (!("hosts" in update) && locale === snapshot.locale) return;
    if (locale !== snapshot.locale) {
      copy = quotaCopy(locale);
      tray.setToolTip(copy.trayTooltip);
    }
    source = { hosts: "hosts" in update ? update.hosts : source.hosts, locale };
    snapshot = quotaSnapshot(source, pinnedId, "hosts" in update ? Date.now() : snapshot.updatedAt);
    if (debugQuota.enabled) {
      const hostStates = source.hosts.reduce<Record<string, number>>((counts, host) => {
        counts[host.status] = (counts[host.status] ?? 0) + 1;
        return counts;
      }, {});
      const withQuota = new Set(
        snapshot.reports
          .filter((report) => report.windows.length || report.balances.length)
          .map((report) => report.hostId),
      ).size;
      const failures = source.hosts
        .filter((host) => host.status === "error")
        .map((host) => ({ device: host.label, reason: host.failure }));
      debugQuota("devices=%j devicesWithQuota=%d failures=%j", hostStates, withQuota, failures);
    }
    render();
    if (snapshot.updatedAt) widget.publish(snapshot);
  });
  app.on("browser-window-created", (_event, window) => {
    window.on("close", (event) => {
      if (quitting || !options.isAppWindow(window.webContents)) return;
      if (
        BrowserWindow.getAllWindows().filter((candidate) =>
          options.isAppWindow(candidate.webContents),
        ).length === 1
      ) {
        event.preventDefault();
        window.hide();
      }
    });
  });
  const allowQuit = () => {
    quitting = true;
  };
  app.on("before-quit", allowQuit);
  // quitAndInstall closes windows before before-quit; electron-updater forwards this event first.
  autoUpdater.on("before-quit-for-update", allowQuit);
  // Keep polling when the publisher is hidden without changing its page visibility.
  const timer = setInterval(() => refresh(false), 60_000);
  timer.unref();
  app.once("will-quit", () => {
    clearInterval(timer);
    openQuotaPanel = null;
    tray.destroy();
  });
  render();
}
