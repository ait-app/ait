// Launch only on a disposable Xvfb display with a locally owned Xauthority cookie.
// Ait tests its actual consent window, desktop capture, peer connection and native keyboard and pointer input.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { DaemonClient } from "@ait/client/internal/daemon-client";
import { HubLink } from "@ait/client/internal/hub";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { WebSocket } from "ws";
import { AccountSessionManager } from "../dist/daemon/account-session.js";
import { RustDaemonManager } from "../dist/daemon/rust-daemon.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, screen } from "electron";
import { startDesktopHost } from "../dist/features/remote-desktop/host.js";

if (
  !process.env.AIT_TEST_XVFB_DISPLAY ||
  process.env.DISPLAY !== process.env.AIT_TEST_XVFB_DISPLAY ||
  process.platform !== "linux" ||
  process.env.WAYLAND_DISPLAY
) {
  throw new Error("Run this fixture in a dedicated Xvfb session");
}
const testBus = process.env.AIT_TEST_DESKTOP_BUS;
if (
  !testBus ||
  process.env.DBUS_SYSTEM_BUS_ADDRESS !== testBus ||
  process.env.DBUS_SESSION_BUS_ADDRESS !== testBus
) {
  throw new Error("Launch through remote-desktop-logind.py to use its private test bus");
}
function testSession(method, ...args) {
  execFileSync(
    "gdbus",
    [
      "call",
      "--address",
      testBus,
      "--dest",
      "org.freedesktop.login1",
      "--object-path",
      "/org/freedesktop/login1/session/ait",
      "--method",
      `org.ait.TestSession.${method}`,
      ...args,
    ],
    { timeout: 5_000 },
  );
}
const temp = mkdtempSync(path.join(tmpdir(), "ait-remote-e2e-"));
const tlsOnly = process.env.AIT_TEST_DESKTOP_TURN === "tls";
const requireTurn = tlsOnly || process.env.AIT_TEST_DESKTOP_TURN === "1";
app.setPath("userData", temp);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function poll(f) {
  for (let i = 0; i < 120; i++) {
    const result = await f();
    if (result) return result;
    await wait(100);
  }
  throw new Error("Timed out waiting for desktop");
}
const socketName = path.join(temp, "host.sock");
const binary =
  process.env.AITD_BIN ??
  process.env.AIT_SERVER_BIN ??
  fileURLToPath(new URL("../../../target/debug/daemon", import.meta.url));
const timeout = setTimeout(() => {
  console.error("Remote desktop fixture timed out");
  app.exit(1);
}, 180_000);
let host, account, hub, client, revokedClient, hostId, cleanupHost;
const daemon = new RustDaemonManager({
  binary,
  home: path.join(temp, "daemon"),
  desktopHostSocket: socketName,
});
const webSocketFactory = (url, options) =>
  new WebSocket(url, options?.protocols, { headers: options?.headers, perMessageDeflate: false });

async function enrollTestHost(center) {
  const origin = new URL(center);
  assert.ok(
    ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname),
    "Use a disposable loopback account center",
  );
  for (const key of ["AIT_DESKTOP_STUN_URL", "AIT_DESKTOP_TURN_URLS", "AIT_DESKTOP_TURN_SECRET"]) {
    assert.equal(
      process.env[key],
      undefined,
      "Account discovery must run without local ICE overrides",
    );
  }
  const token = readFileSync(0, "utf8").trim();
  assert.ok(token, "Supply a disposable account access token on stdin");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  async function post(route, body) {
    const response = await fetch(center + route, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, `Test account request ${route} failed (${response.status})`);
    return response.json();
  }
  ({ id: hostId } = await post("/v1/hosts", { name: "Ait desktop E2E " + randomUUID() }));
  cleanupHost = () =>
    fetch(center + "/v1/hosts/" + hostId, { method: "DELETE", headers, redirect: "error" });
  const enrollment = await post(`/v1/hosts/${hostId}/enrollment`, {});
  process.env.AIT_CENTER_URL = center;
  const login = spawnSync(
    binary,
    ["--data-dir", path.join(temp, "daemon"), "login", "--token-stdin", "--name", "Desktop test"],
    { input: enrollment.token, timeout: 15000 },
  );
  assert.equal(login.status, 0, "Test daemon could not enroll the machine");
  account = new AccountSessionManager({
    installationId: randomUUID(),
    appVersion: app.getVersion(),
    save: async () => {},
    notify: () => {},
    closeTransports: () => {},
  });
  hub = new HubLink({
    ticket: () => account.openHubTicket(),
    webSocketFactory,
    authentication: "bearer",
    randomUUID,
  });
  account.attachHub(hub);
  await account.restore({ center, token, name: "Test viewer", expiresAt: Date.now() + 300000 });
  hub.start();
}

app.whenReady().then(async () => {
  try {
    console.log("Starting host on disposable screen", process.env.DISPLAY);
    const center = process.env.AIT_TEST_DESKTOP_ACCOUNT_CENTER;
    if (center) await enrollTestHost(center);
    host = await startDesktopHost(socketName);
    const { connectAddress, status, error } = await daemon.start();
    assert.equal(status, "running", error);
    const url = `ws://${connectAddress}/v1/ws`;
    const node = hub ? await poll(() => hub.serveFor(hostId)) : null;
    if (node) console.log("Discovered test desktop on the account Hub");
    const viewer = new BrowserWindow({
      width: 370,
      height: 250,
      x: 0,
      y: 0,
      webPreferences: { backgroundThrottling: false },
    });
    await viewer.loadURL(
      "data:text/html,<video autoplay muted style='width:200px;height:120px'></video><input id='typing'/>",
    );
    const run = (code) => viewer.webContents.executeJavaScript(code);
    for (const mode of [
      "decline",
      "pending-lock",
      "view",
      "display-change",
      "view-input",
      "unattended-view",
      "unattended-control",
      "control-lock",
      "control",
    ]) {
      console.log("Negotiating", mode);
      if (mode === "unattended-view") host.setUnattendedAccess(true);
      const unattended = mode === "unattended-view" || mode === "unattended-control";
      client = new DaemonClient({
        clientId: `remote-desktop-e2e-${mode}`,
        reconnect: { enabled: false },
        ...(node
          ? {
              url: "ait+desktop://account-relay",
              transportFactory: () => hub.openSession(node.node_id),
            }
          : { url, authHeader: `Bearer ${daemon.authorization(url)}`, webSocketFactory }),
      });
      await client.connect();
      const config = await client.getDesktopConfig();
      assert.equal(config.available, true);
      const iceServers = tlsOnly
        ? config.iceServers
            .map((server) => ({
              ...server,
              urls: [server.urls].flat().filter((url) => url.startsWith("turns:")),
            }))
            .filter((server) => server.urls.length > 0)
        : config.iceServers;
      if (requireTurn) {
        assert.ok(
          iceServers.some(
            ({ urls, username, credential }) =>
              urls.some((url) => url.startsWith("turn:") || url.startsWith("turns:")) &&
              username &&
              credential,
          ),
          "Host must supply temporary TURN credentials",
        );
      }
      const sessionId = randomUUID();
      const control = ["control", "control-lock", "pending-lock", "unattended-control"].includes(
        mode,
      );
      const offer = await run(`(async () => {
      window.pc = new RTCPeerConnection(${JSON.stringify({
        iceServers,
        iceTransportPolicy: requireTurn ? "relay" : "all",
      })});
      pc.addTransceiver("video",{direction:"recvonly"});
      window.ch=pc.createDataChannel("input");
      document.querySelector("video").srcObject=null;
      if (!window.revokedPeer) {
        document.querySelector("#typing").value="";
        document.querySelector("#typing").blur();
      }
      pc.ontrack=({track})=>document.querySelector("video").srcObject=new MediaStream([track]);
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise(resolve=>{if(pc.iceGatheringState==="complete") resolve();
        else pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==="complete")resolve()};});
      return pc.localDescription.sdp;
    })()`);
      if (requireTurn)
        assert.ok(
          /^a=candidate:.* typ relay(?: |$)/m.test(offer),
          "TURN allocation returned no relay candidates",
        );
      const reply = client.requestDesktopSession(offer, control, sessionId).then(
        (result) => ({ result }),
        (error) => ({ code: error.code }),
      );
      const win = await poll(() => BrowserWindow.getAllWindows().find((w) => w.id !== viewer.id));
      win.webContents.on("console-message", (event) => console.log("Host renderer", event.message));
      if (mode === "display-change") {
        const display = screen.getPrimaryDisplay();
        for (const metrics of [[], ["workArea"]]) {
          screen.emit("display-metrics-changed", {}, display, metrics);
          assert.ok(!win.isDestroyed(), "A panel notification must leave the pending offer open");
        }
      }
      if (!unattended) {
        const button = mode === "decline" ? "stop" : "allow";
        const point = await poll(() =>
          win.webContents
            .executeJavaScript(`(() => {
      const b=document.querySelector("#${button}");
      if(!b || document.querySelector("#allow").hidden) return null;
      const r=b.getBoundingClientRect();return {x: Math.round(r.x+r.width/2),y: Math.round(r.y+r.height/2)};
    })()`)
            .catch(() => null),
        );
        assert.equal(await run('ch.readyState === "open"'), false);
        if (mode === "control") {
          assert.equal(await run('document.querySelector("#typing").value'), "a");
        }
        if (mode === "pending-lock") {
          testSession("SetLocked", "true");
        } else {
          for (const type of ["mouseDown", "mouseUp"])
            win.webContents.sendInputEvent({ type, button: "left", clickCount: 1, ...point });
        }
      }
      const answer = await reply;
      if (mode === "decline") {
        assert.equal(answer.code, "desktop_denied");
      } else if (mode === "pending-lock") {
        assert.equal(answer.code, "desktop_unavailable");
        await poll(() => win.isDestroyed());
        await assert.rejects(client.requestDesktopSession(offer, control, randomUUID()), {
          code: "desktop_unavailable",
        });
        testSession("SetLocked", "false");
      } else {
        assert.equal(answer.result?.sessionId, sessionId, answer.code);
        await run(
          `pc.setRemoteDescription({type:"answer",sdp:${JSON.stringify(answer.result.answer)}})`,
        );
        await poll(() => run('document.querySelector("video").videoWidth > 0'));
        if (mode === "display-change") {
          screen.emit("display-metrics-changed", {}, screen.getPrimaryDisplay(), [
            "workArea",
            "scaleFactor",
          ]);
          assert.ok(win.isDestroyed(), "A scale change must stop capture immediately");
        }
        if (unattended) {
          assert.ok(host.isSharing());
          assert.ok(win.isVisible());
          assert.ok(
            await win.webContents.executeJavaScript(`document.querySelector("#allow").hidden
            && !document.querySelector("#stop").hidden && !document.querySelector("#disable-unattended").hidden`),
          );
        }
        if (requireTurn) {
          const pair = await poll(() =>
            run(`(async () => {
            const stats = await pc.getStats();
            const transport = [...stats.values()].find(s => s.type === "transport" && s.selectedCandidatePairId);
            const pair = transport && stats.get(transport.selectedCandidatePairId);
            return pair && {
              viewer: stats.get(pair.localCandidateId)?.candidateType,
              relayProtocol: stats.get(pair.localCandidateId)?.relayProtocol,
              host: stats.get(pair.remoteCandidateId)?.candidateType,
            };
          })()`),
          );
          assert.equal(pair.viewer, "relay", "Viewer media must traverse the TURN server");
          if (tlsOnly) assert.equal(pair.relayProtocol, "tls");
          console.log("Selected ICE candidates", pair);
        }
        if (mode === "view-input") {
          viewer.setAlwaysOnTop(true);
          viewer.focus();
          await run('document.querySelector("#typing").focus()');
          assert.equal(
            await run('document.hasFocus() && document.activeElement.id === "typing"'),
            true,
          );
          let forwarded = 0;
          win.webContents.ipc.on("desktop-share:input", () => forwarded++);
          const stopped = once(win.webContents.ipc, "desktop-share:stop");
          await run(`(async () => {
            if (ch.readyState !== "open")
              await new Promise(resolve => ch.addEventListener("open", resolve, {once:true}));
            for (const down of [true, false]) ch.send(JSON.stringify({type:"key",code:"KeyV",down}));
            ch.close();
          })()`);
          // The host handles the ordered channel's queued messages before its close event.
          await stopped;
          assert.equal(forwarded, 0, "View-only input reached the host's native input handler");
          assert.equal(await run('document.querySelector("#typing").value'), "");
        }
        if (mode === "unattended-view") {
          testSession("SetLocked", "true");
          await poll(() => win.isDestroyed());
          await assert.rejects(client.requestDesktopSession(offer, false, randomUUID()), {
            code: "desktop_unavailable",
          });
          testSession("SetLocked", "false");
        }
        if (control) {
          await poll(() => run('ch.readyState === "open"'));
          // Send a click and a physical key through WebRTC into a real textbox.
          viewer.setAlwaysOnTop(true);
          viewer.focus();
          const offset = await run(
            '(() => {const r=document.querySelector("#typing").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()',
          );
          const windowBounds = viewer.getContentBounds();
          const display = screen.getPrimaryDisplay().bounds;
          const pointer = {
            type: "pointer",
            x: (windowBounds.x + offset.x - display.x) / (display.width - 1),
            y: (windowBounds.y + offset.y - display.y) / (display.height - 1),
          };
          for (const value of [
            pointer,
            { type: "button", button: 0, down: true },
            { type: "button", button: 0, down: false },
          ]) {
            await run(`ch.send(${JSON.stringify(JSON.stringify(value))})`);
          }
          await poll(() => run('document.activeElement?.id === "typing"'));
          const key = mode === "control" ? "KeyC" : "KeyA";
          await run(
            `for (const down of [true, false]) ch.send(JSON.stringify({type:"key",code:"${key}",down}));`,
          );
          const expected = mode === "control" ? "ac" : "a";
          await poll(() => run(`document.querySelector("#typing").value === "${expected}"`));
          if (mode === "unattended-control") {
            host.setUnattendedAccess(false);
            assert.ok(win.isDestroyed(), "Turning the setting off must end capture immediately");
            // The native input backend releases held keys before the next offer may start.
            await poll(() => !host.isSharing());
          }
          if (mode === "control-lock") {
            testSession("SetLocked", "true");
            await poll(() => win.isDestroyed());
            testSession("SetLocked", "false");
            // Retain the old peer and authenticated transport through the next approval.
            // Chromium may still accept sends while its remote ICE transport times out.
            await run(`window.revokedPeer=pc;
              if (ch.readyState === "open") for (const down of [true,false])
                ch.send(JSON.stringify({type:"key",code:"KeyZ",down}));`);
            revokedClient = client;
            client = undefined;
            console.log("PASS", mode);
            continue;
          }
        }
      }
      if (mode === "view")
        assert.equal((await client.closeDesktopSession(sessionId)).sessionId, sessionId);
      await client.close();
      await poll(() => win.isDestroyed());
      await run("pc.close()");
      console.log("PASS", mode);
      if (mode === "control") {
        host.setUnattendedAccess(true);
        testSession("RemoveLogind");
        await assert.rejects(revokedClient.requestDesktopSession(offer, true, randomUUID()), {
          code: "desktop_unavailable",
        });
        console.log("PASS missing lock monitor");
      }
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    host?.close();
    await client?.close();
    await revokedClient?.close();
    hub?.stop();
    await account?.shutdown();
    await cleanupHost?.();
    await daemon.stop();
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    rmSync(temp, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
});
