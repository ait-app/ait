import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  powerMonitor,
  screen,
  session,
  systemPreferences,
} from "electron";
import path from "node:path";
import { type Socket } from "node:net";
import { desktopIceServers } from "./ice.js";
import { listenDesktopHost, validDescription, type DesktopOffer } from "./host-socket.js";
import { isWayland, screenArea, startNativeInput } from "./input.js";
import type { ScreenArea } from "./native/types.js";
import {
  displayForCapture,
  displayForSource,
  sourceDisplayId,
  type CaptureFrame,
} from "./monitor.js";
import { watchLinuxSession } from "./native/linux-session.js";

function getScreenSources() {
  return desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
}

function presentOffer(
  request: DesktopOffer,
  socket: Socket,
  finished: () => void,
  automatic?: { disable: () => void; macUnlocked: () => boolean },
) {
  const partition = session.fromPartition("ait-remote-desktop-host", { cache: false });
  const win = new BrowserWindow({
    title: "Ait · Remote desktop",
    show: false,
    width: automatic ? 440 : 480,
    height: automatic ? 220 : 265,
    resizable: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "share-preload.js"),
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: false,
      backgroundThrottling: false,
    },
  });
  win.setMenu(null);
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  let stopped = false;
  let granted = false;
  let answered = false;
  let usedPicker = false;
  let bounds: ScreenArea | undefined;
  let input: ReturnType<typeof startNativeInput> | undefined;
  let stopWatching: (() => void) | undefined;
  let result: "reject" | "unavailable" = "unavailable";
  const deadline = setTimeout(stop, 70_000);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    stopWatching?.();
    const released = input?.stop();
    partition.setDisplayMediaRequestHandler(null);
    partition.setPermissionRequestHandler(null);
    partition.setPermissionCheckHandler(null);
    powerMonitor.off("lock-screen", stop);
    powerMonitor.off("suspend", stop);
    powerMonitor.off("user-did-resign-active", stop);
    screen.off("display-added", stop);
    screen.off("display-removed", stop);
    screen.off("display-metrics-changed", onDisplayMetricsChanged);
    if (!socket.destroyed && !answered) socket.end(JSON.stringify({ type: result }) + "\n");
    else socket.destroy();
    if (!win.isDestroyed()) win.destroy();
    if (released) void released.then(finished, finished);
    else finished();
  }
  function onDisplayMetricsChanged(
    _event: Electron.Event,
    _display: Electron.Display,
    changed: string[],
  ) {
    // Panels can change the work area without changing the captured screen's coordinate space.
    if (changed.some((metric) => metric !== "workArea")) stop();
  }
  function permissionFailure() {
    if (stopped) return;
    stop();
    if (automatic) return;
    const chinese = app.getLocale().startsWith("zh");
    const detail =
      process.platform === "darwin"
        ? chinese
          ? "在系统设置的隐私与安全性中检查屏幕录制和辅助功能权限，然后重试。"
          : "Check Screen Recording and Accessibility in System Settings, then try again."
        : chinese
          ? "请检查屏幕与输入授权；Wayland 下两次选择同一块显示器后重试。"
          : "Check screen and input permissions. On Wayland, select the same monitor in both system prompts.";
    void dialog.showMessageBox({
      type: "warning",
      title: "Ait",
      message: chinese ? "无法共享桌面" : "Unable to share this desktop",
      detail,
    });
  }
  socket.once("close", stop);
  socket.once("end", stop);
  win.once("closed", () => {
    result = "reject";
    stop();
  });
  contents.once("render-process-gone", stop);
  powerMonitor.once("lock-screen", stop);
  powerMonitor.once("suspend", stop);
  powerMonitor.once("user-did-resign-active", stop);
  screen.once("display-added", stop);
  screen.once("display-removed", stop);
  screen.on("display-metrics-changed", onDisplayMetricsChanged);

  // This session is private to one bundled, script-free top-level approval window.
  // Chromium reports getDisplayMedia as "media" before selecting a display source.
  partition.setPermissionRequestHandler((sender, permission, cb, details) =>
    cb(
      !stopped &&
        sender === contents &&
        details.isMainFrame &&
        (!automatic || granted) &&
        (permission === "display-capture" ||
          (permission === "media" &&
            !("mediaTypes" in details && details.mediaTypes?.includes("audio")))),
    ),
  );
  partition.setPermissionCheckHandler(
    (sender, permission, _origin, details) =>
      !stopped &&
      sender === contents &&
      (!automatic || granted) &&
      (permission === "display-capture" ||
        (permission === "media" && details.mediaType !== "audio")),
  );
  function grantSource(
    source: Electron.DesktopCapturerSource,
    sources: Electron.DesktopCapturerSource[],
    displays: Electron.Display[],
  ) {
    if (stopped || !source.id.startsWith("screen:")) return false;
    const display = displayForSource(source, sources.length, displays, process.platform);
    if ((request.control || automatic) && !display) return false;
    if (display && display !== "needs-frame") {
      bounds = screenArea(display, process.platform === "linux" && !isWayland());
    }
    granted = true;
    return true;
  }
  partition.setDisplayMediaRequestHandler(async (media, callback) => {
    if (
      stopped ||
      automatic ||
      usedPicker ||
      !media.userGesture ||
      media.frame !== contents.mainFrame ||
      media.audioRequested ||
      !media.videoRequested
    ) {
      callback({});
      return;
    }
    usedPicker = true;
    try {
      const sources = await getScreenSources();
      if (stopped) {
        callback({});
        return;
      }
      const displays = screen.getAllDisplays();
      const primary = screen.getPrimaryDisplay();
      let source =
        sources.find((item) => sourceDisplayId(item, process.platform) === String(primary.id)) ??
        (sources.length === 1 ? sources[0] : undefined);
      if (!source && sources.length > 1 && sources.every((item) => item.id.startsWith("screen:"))) {
        const zh = app.getLocale().startsWith("zh");
        const cancel = sources.length;
        const choice = await dialog.showMessageBox(win, {
          message: zh ? "选择要共享的屏幕" : "Choose the screen to share",
          buttons: [...sources.map((item) => item.name), zh ? "取消" : "Cancel"],
          defaultId: cancel,
          cancelId: cancel,
          noLink: true,
        });
        if (!stopped) source = sources[choice.response];
      }
      callback(source && grantSource(source, sources, displays) ? { video: source } : {});
    } catch {
      callback({});
    }
  });
  contents.ipc.handleOnce("desktop-share:details", async () => {
    const details = {
      control: request.control,
      sessionId: request.sessionId,
      iceServers: desktopIceServers(process.env, request.iceServers),
    };
    if (!automatic) return details;
    let captureSourceId: string | undefined;
    try {
      const macReady =
        process.platform !== "darwin" ||
        (automatic.macUnlocked() &&
          (await import("./native/mac-session.js")).isMacConsoleSession() &&
          ["active", "idle"].includes(powerMonitor.getSystemIdleState(1)) &&
          systemPreferences.getMediaAccessStatus("screen") === "granted" &&
          (!request.control || systemPreferences.isTrustedAccessibilityClient(false)));
      if (!stopped && macReady) {
        const sources = await getScreenSources();
        const displays = screen.getAllDisplays();
        const primary = screen.getPrimaryDisplay();
        const matching = sources.filter(
          (source) => sourceDisplayId(source, process.platform) === String(primary.id),
        );
        const source =
          matching.length === 1
            ? matching[0]
            : sources.length === 1 && (displays.length === 1 || isWayland())
              ? sources[0]
              : undefined;
        if (source && grantSource(source, sources, displays)) captureSourceId = source.id;
      }
    } catch {
      // A cancelled system picker or unavailable recording permission ends this request.
    }
    return { ...details, unattended: true, captureSourceId };
  });
  contents.ipc.handleOnce(
    "desktop-share:needs-display-frame",
    () => granted && request.control && !bounds,
  );
  contents.ipc.handleOnce("desktop-share:captured", async (_event, frame?: CaptureFrame) => {
    if (!granted || stopped) throw new Error("Screen sharing has ended");
    if (automatic) {
      if (isWayland()) {
        // The compositor chooses placement and does not support showInactive.
        win.show();
      } else {
        const work = screen.getPrimaryDisplay().workArea;
        const [width, height] = win.getSize();
        win.setPosition(
          Math.max(work.x, work.x + work.width - width - 12),
          Math.max(work.y, work.y + work.height - height - 12),
        );
        win.showInactive();
      }
    }
    if (request.control) {
      if (!bounds) {
        const display = displayForCapture(screen.getAllDisplays(), frame);
        if (display) bounds = screenArea(display, process.platform === "linux" && !isWayland());
      }
      if (!bounds) throw new Error("Unknown display");
      input = startNativeInput(bounds, () => {
        if (answered) stop();
        else permissionFailure();
      });
      await input.started;
    }
    if (stopped) throw new Error("Screen sharing has ended");
    return { offer: request.offer };
  });
  contents.ipc.handleOnce("desktop-share:answer", (_event, answer: unknown) => {
    if (!granted || stopped || !validDescription(answer)) {
      stop();
      return;
    }
    answered = true;
    clearTimeout(deadline);
    socket.write(JSON.stringify({ type: "answer", answer }) + "\n");
  });
  contents.ipc.on("desktop-share:input", (_event, message: unknown) => {
    if (answered && !stopped && request.control) input?.write(message);
  });
  contents.ipc.once("desktop-share:stop", () => {
    result = "reject";
    stop();
  });
  contents.ipc.once("desktop-share:disable-unattended", () => {
    if (!stopped) automatic?.disable();
  });
  contents.ipc.once("desktop-share:failure", permissionFailure);
  function showApproval() {
    if (stopped) return;
    void win
      .loadFile(path.resolve(__dirname, "../../../assets/remote-desktop/share.html"))
      .then(() => {
        if (!stopped && !automatic) win.show();
      })
      .catch(stop);
  }
  if (process.platform === "linux") stopWatching = watchLinuxSession(showApproval, stop);
  else showApproval();
  return stop;
}

interface DesktopHostOptions {
  unattendedAccess?: boolean;
  disableUnattendedAccess?: () => Promise<void>;
}

export async function startDesktopHost(endpoint: string, options: DesktopHostOptions = {}) {
  let unattended = options.unattendedAccess === true;
  let automaticSession = false;
  // On macOS an app launched behind an existing lock has missed the lock notification.
  // Only an observed unlock or an explicit local opt-in establishes readiness for this process.
  let macUnlocked = false;
  const unlocked = () => {
    macUnlocked = true;
  };
  const locked = () => {
    macUnlocked = false;
  };
  let stopSharing: (() => void) | undefined;
  function setUnattendedAccess(enabled: boolean) {
    if (enabled && !unattended) unlocked();
    unattended = enabled;
    if (!enabled && automaticSession) stopSharing?.();
  }
  function disableUnattended() {
    setUnattendedAccess(false);
    void options.disableUnattendedAccess?.().catch(() => {
      void dialog.showErrorBox(
        "Ait",
        app.getLocale().startsWith("zh")
          ? "共享已停止。请在本机设置中重试保存无人值守访问选项。"
          : "Sharing stopped. Open local settings to retry saving the unattended access setting.",
      );
    });
  }
  const server = await listenDesktopHost(endpoint, {
    config: (published) => ({
      control: true,
      iceServers: desktopIceServers(process.env, published),
    }),
    offer: (offer, socket) => {
      if (stopSharing) {
        socket.end('{"type":"busy"}\n');
        return;
      }
      automaticSession = unattended;
      stopSharing = presentOffer(
        offer,
        socket,
        () => {
          stopSharing = undefined;
          automaticSession = false;
        },
        unattended ? { disable: disableUnattended, macUnlocked: () => macUnlocked } : undefined,
      );
    },
  });
  if (process.platform === "darwin") {
    powerMonitor.on("unlock-screen", unlocked);
    powerMonitor.on("lock-screen", locked);
    powerMonitor.on("suspend", locked);
    powerMonitor.on("user-did-resign-active", locked);
  }
  return {
    close() {
      if (process.platform === "darwin") {
        powerMonitor.off("unlock-screen", unlocked);
        powerMonitor.off("lock-screen", locked);
        powerMonitor.off("suspend", locked);
        powerMonitor.off("user-did-resign-active", locked);
      }
      server.close();
      stopSharing?.();
    },
    setUnattendedAccess,
    isSharing: () => stopSharing !== undefined,
  };
}
