// Two desktop processes each have a private Xvfb screen; a test logind bus controls locking.
// The account Hub carries every discovery, offer, answer and stop in both directions.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { _electron as electron } from "playwright";

const center = process.env.AIT_TEST_DESKTOP_ACCOUNT_CENTER;
assert.ok(
  center && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(center).hostname),
  "Set AIT_TEST_DESKTOP_ACCOUNT_CENTER to a disposable loopback account center",
);
const bus = process.env.AIT_TEST_DESKTOP_BUS;
assert.ok(
  bus &&
    process.env.DBUS_SYSTEM_BUS_ADDRESS === bus &&
    process.env.DBUS_SESSION_BUS_ADDRESS === bus,
  "Use remote-desktop-logind.py to supply a private test session",
);
assert.ok(
  process.platform === "linux" &&
    !process.env.WAYLAND_DISPLAY &&
    process.env.DISPLAY &&
    process.env.AIT_TEST_XVFB_DISPLAY === process.env.DISPLAY,
  "Use a disposable Xvfb session",
);
const token = readFileSync(0, "utf8").trim();
assert.ok(token, "Supply a disposable account access token on stdin");
const temp = mkdtempSync(path.join(os.tmpdir(), "ait-desktop-e2e-"));
const tlsOnly = process.env.AIT_TEST_DESKTOP_TURN === "tls";
const relay = tlsOnly || process.env.AIT_TEST_DESKTOP_TURN === "1";
const peers = [];
const evidence = process.env.AIT_TEST_DESKTOP_SCREENSHOTS;
async function screenshot(page, name) {
  if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") });
}

function session(method, ...args) {
  execFileSync(
    "gdbus",
    [
      "call",
      "--address",
      bus,
      "--dest",
      "org.freedesktop.login1",
      "--object-path",
      "/org/freedesktop/login1/session/ait",
      "--method",
      `org.ait.TestSession.${method}`,
      ...args,
    ],
    { timeout: 5000 },
  );
}
// xvfb-run owns the second X server and its private cookie for the lifetime of this child.
async function secondDisplay() {
  const child = spawn(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-screen 0 1280x720x24 -nolisten tcp",
      process.execPath,
      "-e",
      "console.log(JSON.stringify([process.env.DISPLAY, process.env.XAUTHORITY])); process.stdin.resume()",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const exited = once(child, "exit");
  const reader = createInterface({ input: child.stdout });
  try {
    const line = await Promise.race([
      once(reader, "line").then(([line]) => line),
      exited.then(() => {
        throw new Error("Second Xvfb exited before it was ready");
      }),
    ]);
    const [DISPLAY, XAUTHORITY] = JSON.parse(line);
    assert.notEqual(DISPLAY, process.env.DISPLAY);
    assert.ok(XAUTHORITY);
    return {
      env: { DISPLAY, XAUTHORITY },
      close: async () => {
        child.stdin.end();
        await exited;
      },
    };
  } catch (error) {
    child.stdin.end();
    throw error;
  } finally {
    reader.close();
  }
}
async function launch(label, display = {}) {
  const env = { ...process.env, ...display, AIT_TEST_DESKTOP_LABEL: label };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [
      "--ozone-platform=x11",
      "--disable-gpu",
      `--user-data-dir=${path.join(temp, label)}`,
      fileURLToPath(new URL("./remote-desktop-peer.mjs", import.meta.url)),
    ],
    env,
    chromiumSandbox: false,
    timeout: 20000,
  });
  peers.push(app);
  const page = await app.firstWindow();
  await page.waitForSelector("#typing");
  await expect.poll(() => app.evaluate(() => Boolean(globalThis.testDesktop))).toBe(true);
  await app.evaluate((_, auth) => globalThis.testDesktop.signIn(auth.center, auth.token), {
    center,
    token,
  });
  return { app, page, label };
}
const invoke = ({ app }, command, args = {}) =>
  app.evaluate((_, call) => globalThis.testDesktop.invoke(call.command, call.args), {
    command,
    args,
  });
async function target(peer) {
  const list = () => invoke(peer, "account_desktop_list");
  await expect.poll(async () => (await list()).devices.length, { timeout: 15000 }).toBe(1);
  const [device] = (await list()).devices;
  assert.ok(device.nodeId && device.displayName);
  const { iceServers } = await invoke(peer, "account_desktop_ice", { nodeId: device.nodeId });
  return { nodeId: device.nodeId, iceServers };
}
async function createOffer({ page }, iceServers) {
  return page.evaluate(
    async ({ iceServers, relay }) => {
      const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: relay ? "relay" : "all" });
      globalThis.peer = pc;
      globalThis.channel = pc.createDataChannel("input");
      pc.addTransceiver("video", { direction: "recvonly" });
      const video = document.querySelector("video");
      video.srcObject = null;
      pc.ontrack = ({ track }) => {
        video.srcObject = new MediaStream([track]);
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete")
        await new Promise((resolve) => {
          pc.addEventListener("icegatheringstatechange", () => {
            if (pc.iceGatheringState === "complete") resolve();
          });
        });
      return pc.localDescription.sdp;
    },
    { iceServers, relay },
  );
}
async function sendKeys(viewer, code) {
  await viewer.page.evaluate((code) => {
    for (const down of [true, false])
      globalThis.channel.send(JSON.stringify({ type: "key", code, down }));
  }, code);
}
async function inputTarget(host) {
  const origin = await host.app.evaluate(({ screen }) => {
    const { window } = globalThis.testDesktop;
    window.setAlwaysOnTop(true, "screen-saver");
    window.focus();
    const bounds = window.getContentBounds();
    return { x: bounds.x, y: bounds.y, display: screen.getPrimaryDisplay().bounds };
  });
  const point = await host.page.locator("#typing").boundingBox();
  return {
    type: "pointer",
    x: (origin.x + point.x + point.width / 2 - origin.display.x) / (origin.display.width - 1),
    y: (origin.y + point.y + point.height / 2 - origin.display.y) / (origin.display.height - 1),
  };
}
async function typeOnHost(viewer, host) {
  const pointer = await inputTarget(host);
  await host.page.locator("#typing").evaluate((field) => {
    field.value = "";
    field.blur();
  });
  await viewer.page.evaluate((pointer) => {
    for (const item of [
      pointer,
      { type: "button", button: 0, down: true },
      { type: "button", button: 0, down: false },
    ])
      globalThis.channel.send(JSON.stringify(item));
  }, pointer);
  await expect(host.page.locator("#typing")).toBeFocused();
  await sendKeys(viewer, "KeyA");
  await expect(host.page.locator("#typing")).toHaveValue("a");
}
async function metrics(host, changed) {
  return host.app.evaluate(({ screen }, changed) => {
    screen.emit("display-metrics-changed", {}, screen.getPrimaryDisplay(), changed);
  }, changed);
}
async function unattended(host, enabled) {
  return host.app.evaluate(
    (_, enabled) => globalThis.testDesktop.host.setUnattendedAccess(enabled),
    enabled,
  );
}
async function run(viewer, host, target, mode) {
  const control = [
    "control",
    "control-lock",
    "unattended-control",
    "pending-lock",
    "locked",
  ].includes(mode);
  const automatic = mode.startsWith("unattended");
  if (automatic) await unattended(host, true);
  const { nodeId } = target;
  const iceServers = tlsOnly
    ? target.iceServers
        .map((server) => ({
          ...server,
          urls: [server.urls].flat().filter((url) => url.startsWith("turns:")),
        }))
        .filter((server) => server.urls.length)
    : target.iceServers;
  if (relay)
    assert.ok(
      iceServers.some(
        (server) =>
          server.username &&
          server.credential &&
          [server.urls].flat().some((url) => /^turns?:/.test(url)),
      ),
      "Account center did not issue TURN credentials",
    );
  const offer = await createOffer(viewer, iceServers);
  if (relay)
    assert.ok(
      /^a=candidate:.* typ relay(?: |$)/m.test(offer),
      "Viewer ICE gathering returned no relay candidates",
    );
  const sessionId = randomUUID();
  const request = (id) =>
    invoke(viewer, "account_desktop_offer", { nodeId, sessionId: id, offer, control });
  const incoming = mode === "locked" ? null : host.app.waitForEvent("window", { timeout: 20000 });
  const response = request(sessionId).then(
    (result) => ({ result }),
    (error) => ({ error: error.message }),
  );
  if (mode === "locked") {
    assert.match((await response).error ?? "", /desktop_unavailable/);
    await viewer.page.evaluate(() => globalThis.peer.close());
    return;
  }
  const consent = await Promise.race([
    incoming,
    response.then(async (result) => {
      if (result.error)
        throw new Error("Host could not receive " + mode + " request: " + result.error);
      return incoming;
    }),
  ]);
  const closed = consent.waitForEvent("close", { timeout: 30000 });
  if (!automatic) {
    await expect(consent.locator("#allow")).toBeVisible();
    await expect(consent.locator("#code")).toContainText(sessionId.slice(0, 8));
    assert.notEqual(await viewer.page.evaluate(() => globalThis.channel.readyState), "open");
    if (mode === "display-change") {
      await metrics(host, []);
      await metrics(host, ["workArea"]);
      await expect(consent.locator("#allow")).toBeVisible();
    }
    if (mode === "control")
      await screenshot(consent, viewer.label + "-to-" + host.label + "-approval");
    if (mode === "pending-lock") session("SetLocked", "true");
    else await consent.locator(mode === "decline" ? "#stop" : "#allow").click();
  }
  const answer = await response;
  if (mode === "decline" || mode === "pending-lock") {
    assert.match(answer.error ?? "", mode === "decline" ? /desktop_denied/ : /desktop_unavailable/);
  } else {
    assert.ok(answer.result, answer.error);
    assert.equal(answer.result.sessionId, sessionId);
    await viewer.page.evaluate(
      (sdp) => globalThis.peer.setRemoteDescription({ type: "answer", sdp }),
      answer.result.answer,
    );
    await viewer.page.waitForFunction(
      () =>
        document.querySelector("video").videoWidth > 0 && globalThis.channel.readyState === "open",
    );
    const pair = await viewer.page.evaluate(async () => {
      const stats = await globalThis.peer.getStats();
      const transport = [...stats.values()].find(
        (s) => s.type === "transport" && s.selectedCandidatePairId,
      );
      const selected = stats.get(transport.selectedCandidatePairId);
      const local = stats.get(selected.localCandidateId);
      const remote = stats.get(selected.remoteCandidateId);
      const video = document.querySelector("video");
      return {
        local: local.candidateType,
        remote: remote.candidateType,
        protocol: local.relayProtocol,
        width: video.videoWidth,
        height: video.videoHeight,
      };
    });
    if (relay) assert.equal(pair.local, "relay");
    if (tlsOnly) assert.equal(pair.protocol, "tls");
    if (mode === "control") console.log(viewer.label, "→", host.label, pair);
    if (automatic) {
      await expect(consent.locator("#allow")).toBeHidden();
      await expect(consent.locator("#stop")).toBeVisible();
      await expect(consent.locator("#disable-unattended")).toBeVisible();
    }
    if (control) {
      await typeOnHost(viewer, host);
      if (mode === "control")
        await screenshot(viewer.page, viewer.label + "-to-" + host.label + "-video");
    }
    if (mode === "display-change") await metrics(host, ["scaleFactor"]);
    else if (mode === "view-input") {
      await inputTarget(host);
      await host.page.locator("#typing").fill("");
      await sendKeys(viewer, "KeyV");
      // An ordered channel delivers queued inputs before it closes.
      await viewer.page.evaluate(() => globalThis.channel.close());
      await closed;
      await expect(host.page.locator("#typing")).toHaveValue("");
    } else if (mode === "control-lock" || mode === "unattended-view") session("SetLocked", "true");
    else if (mode === "unattended-control") await unattended(host, false);
    else await invoke(viewer, "account_desktop_close", { sessionId });
  }
  await closed;
  if (["pending-lock", "control-lock", "unattended-view"].includes(mode)) {
    await assert.rejects(request(randomUUID()), /desktop_unavailable/);
    if (mode === "control-lock") {
      await viewer.page.evaluate(() => {
        if (globalThis.channel.readyState === "open") {
          for (const down of [true, false])
            globalThis.channel.send(JSON.stringify({ type: "key", code: "KeyZ", down }));
        }
      });
      await expect(host.page.locator("#typing")).toHaveValue("a");
    }
    session("SetLocked", "false");
  }
  if (automatic) await unattended(host, false);
  await viewer.page.evaluate(() => globalThis.peer.close());
  console.log("PASS", viewer.label, "→", host.label, mode);
}
const extraDisplay = await secondDisplay();
try {
  const first = await launch("A");
  const second = await launch("B", extraDisplay.env);
  const targetB = await target(first),
    targetA = await target(second);
  assert.notEqual(targetA.nodeId, targetB.nodeId);
  console.log("PASS both account Desktops discovered each other");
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
  ])
    await run(first, second, targetB, mode);
  await run(second, first, targetA, "control");
  await unattended(second, true);
  session("RemoveLogind");
  await run(first, second, targetB, "locked");
  console.log("PASS missing lock monitor");
} finally {
  for (const peer of peers.reverse()) {
    await peer.evaluate(() => globalThis.testDesktop?.stop()).catch(() => undefined);
    await peer.close();
  }
  await extraDisplay.close();
  rmSync(temp, { recursive: true, force: true });
}
