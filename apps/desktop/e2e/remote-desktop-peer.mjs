// One independent Electron main process and account access connection per test computer.
import { randomUUID } from "node:crypto";
import { app, BrowserWindow } from "electron";
import { WebSocket } from "ws";
import { HubLink } from "@ait/client/internal/hub";
import { AccountSessionManager } from "../dist/daemon/account-session.js";
import { DesktopHubSessions } from "../dist/features/remote-desktop/hub.js";
import { startDesktopHost } from "../dist/features/remote-desktop/host.js";

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      title: "Desktop test target",
      width: 420,
      height: 300,
      x: 0,
      y: 0,
      webPreferences: { backgroundThrottling: false, sandbox: true },
    });
    const label = process.env.AIT_TEST_DESKTOP_LABEL === "B" ? "B" : "A";
    await window.loadURL(
      "data:text/html," +
        encodeURIComponent(`
      <title>Desktop ${label}</title>
      <style>body{background:${label === "A" ? "#dce9fa" : "#daf0e4"};font:16px sans-serif}
      label,video{display:block;margin:8px 0}input{width:220px}</style>
      <h2>Test computer ${label}</h2><label>Remote keyboard input <input id="typing"></label>
      <video autoplay muted width="220"></video>`),
    );
    const host = await startDesktopHost({
      unattendedAccess: false,
      disableUnattendedAccess: () => {},
    });
    const manager = new AccountSessionManager({
      installationId: randomUUID(),
      appVersion: app.getVersion(),
      save: async () => {},
      notify: () => {},
      closeTransports: () => {},
    });
    const hub = new HubLink({
      ticket: () => manager.openHubTicket(),
      webSocketFactory: (url, options) =>
        new WebSocket(url, options?.protocols, {
          headers: options?.headers,
          perMessageDeflate: false,
        }),
      authentication: "bearer",
      randomUUID,
    });
    manager.attachHub(hub);
    const desktop = new DesktopHubSessions(hub, () => host);

    // Playwright can access this object from this fixture's main process only.
    globalThis.testDesktop = {
      async signIn(center, token) {
        await manager.restore({
          center,
          token,
          name: "Desktop test",
          expiresAt: Date.now() + 600_000,
        });
        hub.start();
        if (!(await hub.whenReady(20_000))) throw new Error("Account Hub did not come online");
      },
      invoke(command, args) {
        return desktop.invoke(window.webContents, command, args);
      },
      host,
      window,
      async stop() {
        hub.stop();
        await manager.shutdown();
        host.close();
      },
    };
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
