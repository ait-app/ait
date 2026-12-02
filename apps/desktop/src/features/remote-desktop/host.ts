import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  powerMonitor,
  screen,
  session,
} from "electron";
import path from "node:path";
import { type Socket } from "node:net";
import { desktopIceServers } from "./ice.js";
import { listenDesktopHost, type DesktopOffer } from "./host-socket.js";
import { screenArea, startInputWorker, type ScreenArea } from "./input-worker.js";
import {
  displayForCapture,
  displayForSource,
  sourceDisplayId,
  type CaptureFrame,
} from "./monitor.js";
import { watchLinuxSession } from "./session-lock.js";

function wayland(): boolean {
  return (
    process.platform === "linux" &&
    (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY)
  );
}

function presentOffer(request: DesktopOffer, socket: Socket, binary: string, finished: () => void) {
  const partition = session.fromPartition("ait-remote-desktop-host", { cache: false });
  const win = new BrowserWindow({
    title: "Ait · Remote desktop",
    show: false,
    width: 480,
    height: 265,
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
  let worker: ReturnType<typeof startInputWorker> | undefined;
  let stopWatching: (() => void) | undefined;
  let result: "reject" | "unavailable" = "unavailable";
  const deadline = setTimeout(stop, 70_000);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    stopWatching?.();
    worker?.stop();
    partition.setDisplayMediaRequestHandler(null);
    partition.setPermissionRequestHandler(null);
    partition.setPermissionCheckHandler(null);
    powerMonitor.off("lock-screen", stop);
    powerMonitor.off("suspend", stop);
    screen.off("display-added", stop);
    screen.off("display-removed", stop);
    screen.off("display-metrics-changed", stop);
    if (!socket.destroyed && !answered) socket.end(JSON.stringify({ type: result }) + "\n");
    else socket.destroy();
    if (!win.isDestroyed()) win.destroy();
    finished();
  }
  function permissionFailure() {
    if (stopped) return;
    stop();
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
  screen.once("display-added", stop);
  screen.once("display-removed", stop);
  screen.on("display-metrics-changed", stop);

  // This session is private to one bundled, script-free top-level approval window.
  // Chromium reports getDisplayMedia as "media" before selecting a display source.
  partition.setPermissionRequestHandler((sender, permission, cb, details) =>
    cb(
      !stopped &&
        sender === contents &&
        details.isMainFrame &&
        (permission === "display-capture" ||
          (permission === "media" &&
            !("mediaTypes" in details && details.mediaTypes?.includes("audio")))),
    ),
  );
  partition.setPermissionCheckHandler(
    (sender, permission, _origin, details) =>
      !stopped &&
      sender === contents &&
      (permission === "display-capture" ||
        (permission === "media" && details.mediaType !== "audio")),
  );
  partition.setDisplayMediaRequestHandler(async (media, callback) => {
    if (
      stopped ||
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
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 0, height: 0 },
      });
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
      if (!source || !source.id.startsWith("screen:")) {
        callback({});
        return;
      }
      const display = displayForSource(source, sources.length, displays, process.platform);
      if (request.control && !display) {
        callback({});
        return;
      }
      if (display && display !== "needs-frame") {
        bounds = screenArea(display, process.platform === "linux" && !wayland());
      }
      granted = true;
      callback({ video: source });
    } catch {
      callback({});
    }
  });
  contents.ipc.handle("desktop-share:details", () => ({
    control: request.control,
    sessionId: request.sessionId,
    iceServers: desktopIceServers(process.env, request.iceServers),
  }));
  contents.ipc.handleOnce(
    "desktop-share:needs-display-frame",
    () => granted && request.control && !bounds,
  );
  contents.ipc.handleOnce("desktop-share:captured", async (_event, frame?: CaptureFrame) => {
    if (!granted || stopped) throw new Error("Screen sharing has ended");
    if (request.control) {
      if (!bounds) {
        const display = displayForCapture(screen.getAllDisplays(), frame);
        if (display) bounds = screenArea(display, process.platform === "linux" && !wayland());
      }
      if (!bounds) throw new Error("Unknown display");
      worker = startInputWorker(binary, bounds, () => {
        if (answered) stop();
        else permissionFailure();
      });
      await worker.started;
    }
    if (stopped) throw new Error("Screen sharing has ended");
    return { offer: request.offer };
  });
  contents.ipc.handleOnce("desktop-share:answer", (_event, answer: unknown) => {
    if (
      !granted ||
      stopped ||
      typeof answer !== "string" ||
      !answer.length ||
      answer.length > 128 * 1024
    ) {
      stop();
      return;
    }
    answered = true;
    clearTimeout(deadline);
    socket.write(JSON.stringify({ type: "answer", answer }) + "\n");
  });
  contents.ipc.on("desktop-share:input", (_event, input: unknown) => {
    if (answered && !stopped && request.control) worker?.write(input);
  });
  contents.ipc.once("desktop-share:stop", () => {
    result = "reject";
    stop();
  });
  contents.ipc.once("desktop-share:failure", permissionFailure);
  function showApproval() {
    if (stopped) return;
    void win
      .loadFile(path.resolve(__dirname, "../../../assets/remote-desktop/share.html"))
      .then(() => {
        if (!stopped) win.show();
      })
      .catch(stop);
  }
  if (process.platform === "linux") stopWatching = watchLinuxSession(binary, showApproval, stop);
  else showApproval();
  return stop;
}

export async function startDesktopHost(endpoint: string, binary: string): Promise<() => void> {
  let stopSharing: (() => void) | undefined;
  const server = await listenDesktopHost(endpoint, {
    config: (published) => ({
      control: true,
      iceServers: desktopIceServers(process.env, published),
    }),
    offer: (offer, socket) => {
      if (stopSharing) {
        socket.end('{"type":"unavailable"}\n');
        return;
      }
      stopSharing = presentOffer(offer, socket, binary, () => {
        stopSharing = undefined;
      });
    },
  });
  return () => {
    server.close();
    stopSharing?.();
  };
}
