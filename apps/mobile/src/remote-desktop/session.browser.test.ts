import { expect, it, vi } from "vitest";
import { bindDesktopInput, desktopPointer } from "./input";
import { openDesktopSession, type DesktopInput } from "./session";

it("maps the rendered desktop and ignores clicks in the surrounding bars", () => {
  const rect = { left: 10, top: 20, width: 400, height: 400 };
  expect(desktopPointer(rect, 400, 200, 10, 120, false)).toEqual({ x: 0, y: 0 });
  expect(desktopPointer(rect, 400, 200, 210, 220, false)).toEqual({ x: 0.5, y: 0.5 });
  expect(desktopPointer(rect, 400, 200, 210, 21, false)).toBeNull();
  expect(desktopPointer(rect, 400, 200, 500, 400, true)).toEqual({ x: 1, y: 1 });
});

it("delivers a physical key and releases held input when focus leaves the video", () => {
  const video = document.createElement("video");
  const input: DesktopInput[] = [];
  const unbind = bindDesktopInput(video, (message) => input.push(message));
  try {
    video.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    video.dispatchEvent(new FocusEvent("blur"));
    expect(input).toEqual([{ type: "key", code: "ShiftLeft", down: true }, { type: "reset" }]);
  } finally {
    unbind();
  }
});

it.each([false, true])(
  "negotiates actual video and enforces control=%s",
  async (control) => {
    const host = new RTCPeerConnection();
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 96;
    const capture = canvas.captureStream(10);
    const [track] = capture.getVideoTracks();
    host.addTrack(track, capture);
    const paint = setInterval(() => canvas.getContext("2d")!.fillRect(0, 0, 160, 96), 50);
    const received: DesktopInput[] = [];
    let input: RTCDataChannel | undefined;
    host.ondatachannel = (event) => {
      input = event.channel;
      input.onmessage = (event) => received.push(JSON.parse(event.data));
    };
    const video = document.createElement("video");
    video.autoplay = true;
    video.muted = true;
    const close = vi.fn(async (sessionId: string) => ({ requestId: "close", sessionId }));
    const viewer = openDesktopSession({
      control,
      iceServers: [],
      client: {
        async requestDesktopSession(offer, withControl, sessionId) {
          expect(withControl).toBe(control);
          expect(sessionId).toMatch(/^[a-f0-9-]{36}$/);
          await host.setRemoteDescription({ type: "offer", sdp: offer });
          await host.setLocalDescription(await host.createAnswer());
          await vi.waitFor(() => expect(host.iceGatheringState).toBe("complete"));
          return { requestId: "open", sessionId: sessionId!, answer: host.localDescription!.sdp };
        },
        closeDesktopSession: close,
        onSessionEnded: async () => () => {},
      },
      onStage: () => {},
      onVideo: (stream) => {
        video.srcObject = stream;
        void video.play();
      },
      onEnd: () => {},
    });
    try {
      await vi.waitFor(() => expect(video.videoWidth).toBe(160), { timeout: 8_000 });
      await vi.waitFor(() => expect(input?.readyState).toBe("open"));
      viewer.send({ type: "key", code: "KeyA", down: true });
      if (control) {
        await vi.waitFor(() =>
          expect(received).toContainEqual({ type: "key", code: "KeyA", down: true }),
        );
      }
      viewer.close();
      expect(close).toHaveBeenCalledOnce();
      expect(received.some((message) => message.type === "key")).toBe(control);
    } finally {
      viewer.close();
      clearInterval(paint);
      video.srcObject = null;
      host.close();
      track.stop();
    }
  },
  15_000,
);

it.each(["viewer", "host"])(
  "cancels a pending approval from the %s before an answer exists",
  async (closer) => {
    let resolveAnswer!: (answer: { requestId: string; sessionId: string; answer: string }) => void;
    let id = "";
    let notify!: (event: { sessionId: string; code?: string }) => void;
    const unsubscribe = vi.fn();
    const close = vi.fn(async (sessionId: string) => ({ requestId: "close", sessionId }));
    const end = vi.fn();
    const viewer = openDesktopSession({
      control: false,
      iceServers: [],
      onStage: () => {},
      onVideo: () => {},
      onEnd: end,
      client: {
        requestDesktopSession: async (_sdp, _control, sessionId) => {
          id = sessionId!;
          return new Promise((resolve) => {
            resolveAnswer = resolve;
          });
        },
        closeDesktopSession: close,
        onSessionEnded: async (handler) => {
          notify = handler;
          return unsubscribe;
        },
      },
    });
    try {
      await vi.waitFor(() => expect(id).toBeTruthy(), { timeout: 5_000 });
      notify({ sessionId: "unrelated", code: "closed" });
      expect(end).not.toHaveBeenCalled();
      if (closer === "viewer") {
        viewer.close();
        expect(close).toHaveBeenCalledWith(id);
      } else {
        notify({ sessionId: id, code: "desktop_denied" });
        expect(close).not.toHaveBeenCalled();
        expect(end).toHaveBeenCalledWith(new Error("desktop_denied"));
      }
      expect(unsubscribe).toHaveBeenCalledOnce();
      resolveAnswer({ requestId: "open", sessionId: id, answer: "late answer" });
      await Promise.resolve();
      expect(end).toHaveBeenCalledOnce();
    } finally {
      viewer.close();
    }
  },
);

it("keeps the session through a recoverable disconnect and ends when ICE fails", async () => {
  const peers: RTCPeerConnection[] = [];
  const Peer = RTCPeerConnection;
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends Peer {
      constructor(config?: RTCConfiguration) {
        super(config);
        peers.push(this);
      }
    },
  );
  const end = vi.fn();
  const viewer = openDesktopSession({
    control: false,
    iceServers: [],
    onStage: () => {},
    onVideo: () => {},
    onEnd: end,
    client: {
      requestDesktopSession: () => new Promise(() => {}),
      closeDesktopSession: async (sessionId) => ({ requestId: "close", sessionId }),
      onSessionEnded: async () => () => {},
    },
  });
  try {
    const [peer] = peers;
    const report = (state: RTCPeerConnectionState) => {
      Object.defineProperty(peer, "connectionState", { value: state, configurable: true });
      peer.dispatchEvent(new Event("connectionstatechange"));
    };
    report("disconnected");
    report("connected");
    expect(end).not.toHaveBeenCalled();
    report("failed");
    expect(end).toHaveBeenCalledExactlyOnceWith(new Error("desktopConnectionLost"));
  } finally {
    viewer.close();
    vi.unstubAllGlobals();
  }
});
