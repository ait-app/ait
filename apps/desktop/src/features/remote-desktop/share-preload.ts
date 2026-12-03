// This sandboxed preload runs only in the bundled, script-free consent window.
// Never expose Electron IPC to the page or to a browser guest.
import { ipcRenderer } from "electron";
import type { CaptureFrame } from "./monitor.js";

interface Details {
  sessionId: string;
  control: boolean;
  iceServers: RTCIceServer[];
  captureSourceId?: string;
  unattended?: boolean;
}

async function captureConfiguredDisplay(sourceId: string) {
  // Chromium appends ":s" to a source selected by a delegated picker such as KDE's portal.
  if (!/^screen:\d+:0(?::s)?$/.test(sourceId)) throw new Error("Invalid screen source");
  // Electron's DesktopCapturerSource.id can be used as a chromeMediaSourceId.
  // Only the host main process resolves the configured display to a current source.
  const video: MediaTrackConstraints & { mandatory: Record<string, string> } = {
    mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId },
  };
  const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  const [track] = stream.getVideoTracks();
  if (track?.readyState === "live" && track.getSettings().deviceId === sourceId) return stream;
  for (const item of stream.getTracks()) item.stop();
  throw new Error("Could not confirm the approved display");
}

async function captureFrame(stream: MediaStream, track: MediaStreamTrack): Promise<CaptureFrame> {
  const constraints = { frameRate: { max: 30 }, resizeMode: { exact: "none" } };
  await track.applyConstraints(constraints);
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  try {
    const frame = new Promise<VideoFrameCallbackMetadata>((resolve) => {
      video.requestVideoFrameCallback((_time, metadata) => resolve(metadata));
    });
    await video.play();
    const { width: frameWidth, height: frameHeight } = await frame;
    const { displaySurface, resizeMode, width, height, screenPixelRatio } =
      track.getSettings() as MediaTrackSettings & {
        resizeMode?: string;
        screenPixelRatio?: number;
      };
    // Chromium exposes the capture device's physical frame size as the maximum
    // capability on platforms implementing captured surface resolution.
    if (screenPixelRatio !== undefined) {
      const caps = track.getCapabilities();
      if (caps.width?.max !== width || caps.height?.max !== height)
        throw new Error("Scaled capture");
    }
    return { displaySurface, resizeMode, width, height, frameWidth, frameHeight };
  } finally {
    video.pause();
    video.srcObject = null;
  }
}

window.addEventListener("DOMContentLoaded", async () => {
  const stop = document.querySelector<HTMLButtonElement>("#stop")!;
  const allow = document.querySelector<HTMLButtonElement>("#allow")!;
  const disableUnattended = document.querySelector<HTMLButtonElement>("#disable-unattended")!;
  const title = document.querySelector<HTMLElement>("#title")!;
  const status = document.querySelector<HTMLElement>("#status")!;
  const zh = navigator.language.toLowerCase().startsWith("zh");
  const label = (english: string, chinese: string) => (zh ? chinese : english);
  // Only the local Stop or Decline button declines; a capture or connection that ends is not a refusal.
  stop.onclick = () => ipcRenderer.send("desktop-share:stop");
  const end = () => ipcRenderer.send("desktop-share:ended");
  const details: Details = await ipcRenderer.invoke("desktop-share:details");
  document.documentElement.lang = zh ? "zh-CN" : "en";
  document.title = label("Ait · Remote desktop", "Ait · 远程桌面");
  document.querySelector("#code")!.textContent =
    label("Request code ", "请求码 ") + details.sessionId.slice(0, 8);
  disableUnattended.textContent = label(
    "Turn off unattended access and stop",
    "关闭无人值守访问并停止共享",
  );
  disableUnattended.hidden = details.unattended !== true;
  disableUnattended.onclick = (event) => {
    if (event.isTrusted && !disableUnattended.hidden)
      ipcRenderer.send("desktop-share:disable-unattended");
  };

  function connecting() {
    allow.hidden = true;
    title.textContent = label("Starting screen sharing", "正在启动屏幕共享");
    stop.textContent = label("Stop sharing", "停止共享");
    status.textContent = label("Connecting…", "正在连接…");
  }
  function failed(error: unknown) {
    console.warn("Desktop sharing failed", error instanceof Error ? error.name : "Error");
    ipcRenderer.send("desktop-share:failure");
  }
  async function connect(stream: MediaStream) {
    try {
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState !== "live") throw new Error("No active display");
      track.contentHint = "detail";
      track.onended = end;
      const pc = new RTCPeerConnection({ iceServers: details.iceServers });
      let input: RTCDataChannel | undefined;
      let connected = false;
      // "disconnected" can recover after a network change; ICE reports "failed" when it cannot.
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          connected = true;
          title.textContent = label("Screen sharing is active", "正在共享屏幕");
          status.textContent = details.control
            ? label("The client can control this screen.", "对方可以操作此屏幕。")
            : label("The client can view this screen.", "对方可以查看此屏幕。");
        } else if (pc.connectionState === "failed" || pc.connectionState === "closed") end();
      };
      pc.ondatachannel = ({ channel }) => {
        if (input || channel.label !== "input") {
          channel.close();
          return;
        }
        input = channel;
        channel.onclose = end;
        channel.onerror = end;
        channel.onmessage = ({ data }) => {
          if (!details.control) return;
          if (typeof data !== "string" || data.length > 256) {
            end();
            return;
          }
          ipcRenderer.send("desktop-share:input", data);
        };
      };
      const frame =
        details.control && (await ipcRenderer.invoke("desktop-share:needs-display-frame"))
          ? await captureFrame(stream, track)
          : undefined;
      const { offer } = await ipcRenderer.invoke("desktop-share:captured", frame);
      await pc.setRemoteDescription({ type: "offer", sdp: offer });
      pc.addTrack(track, stream);
      // Gather candidates before sending the single SDP answer over Ait's authenticated connection.
      const gathering = new Promise<void>((resolve) => {
        const timer = setTimeout(done, 8_000);
        function done() {
          clearTimeout(timer);
          pc.removeEventListener("icegatheringstatechange", check);
          resolve();
        }
        function check() {
          if (pc.iceGatheringState === "complete") done();
        }
        pc.addEventListener("icegatheringstatechange", check);
      });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathering;
      await ipcRenderer.invoke("desktop-share:answer", pc.localDescription?.sdp);
      setTimeout(() => {
        if (!connected) end();
      }, 30_000);
    } catch (error) {
      for (const item of stream.getTracks()) item.stop();
      failed(error);
    }
  }
  if (details.unattended === true) {
    connecting();
    try {
      if (!details.captureSourceId) throw new Error("No configured display");
      const stream = await captureConfiguredDisplay(details.captureSourceId);
      await connect(stream);
    } catch (error) {
      failed(error);
    }
    return;
  }
  title.textContent = label("Remote desktop request", "远程桌面请求");
  status.textContent = details.control
    ? label(
        "An Ait client wants to see your screen and use your keyboard and mouse.",
        "一个 Ait 客户端请求查看屏幕并操作你的键盘和鼠标。",
      )
    : label("An Ait client wants to view your screen.", "一个 Ait 客户端请求查看你的屏幕。");
  allow.textContent = details.control
    ? label("Allow control", "允许控制")
    : label("Share screen", "共享屏幕");
  stop.textContent = label("Decline", "拒绝");
  allow.hidden = false;
  allow.onclick = async (event) => {
    if (!event.isTrusted || allow.hidden) return;
    connecting();
    let stream: MediaStream;
    try {
      // Request from the local click, while Chromium's user activation is valid.
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { max: 30 } },
        audio: false,
      });
    } catch (error) {
      // The main process decides whether the picker was cancelled or capture was refused.
      if (error instanceof DOMException && ["NotAllowedError", "AbortError"].includes(error.name))
        ipcRenderer.send("desktop-share:cancelled");
      else failed(error);
      return;
    }
    await connect(stream);
  };
});
