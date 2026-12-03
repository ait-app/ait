import type { AccountDesktopClient } from "./account";

export type DesktopInput =
  | { type: "pointer"; x: number; y: number }
  | { type: "button"; button: number; down: boolean }
  | { type: "key"; code: string; down: boolean }
  | { type: "wheel"; dx: number; dy: number }
  | { type: "reset" };

export type DesktopStage = "gathering" | "approval" | "connecting" | "connected";

type DesktopClient = Omit<AccountDesktopClient, "getDesktopConfig">;

export interface DesktopViewerProps {
  nodeId: string;
  client: AccountDesktopClient;
}

// The account Hub exchanges complete SDP. Finish with the available
// candidates after the deadline if an ICE server is slow to respond.
function gatherIce(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (signal.aborted || peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", changed);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const changed = () => {
      if (peer.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, 8_000);
    peer.addEventListener("icegatheringstatechange", changed);
    signal.addEventListener("abort", done, { once: true });
  });
}

export function openDesktopSession(options: {
  client: DesktopClient;
  control: boolean;
  iceServers: RTCIceServer[];
  onStage: (stage: DesktopStage, requestCode?: string) => void;
  onVideo: (stream: MediaStream) => void;
  onEnd: (reason?: Error) => void;
}) {
  const { client, control, iceServers, onStage, onVideo, onEnd } = options;
  const peer = new RTCPeerConnection({ iceServers });
  const abort = new AbortController();
  let sessionId: string | undefined;
  let connectionTimer: ReturnType<typeof setTimeout> | undefined;
  let channel: RTCDataChannel | undefined;
  let unsubscribe: (() => void) | undefined;
  function end(reason?: Error, notifyHost = true) {
    if (abort.signal.aborted) return;
    abort.abort();
    unsubscribe?.();
    clearTimeout(connectionTimer);
    if (channel?.readyState === "open" && control) {
      try {
        channel.send(JSON.stringify({ type: "reset" }));
      } catch {
        // Transport loss also releases held buttons and keys on the host.
      }
    }
    peer.close();
    if (sessionId && notifyHost) void client.closeDesktopSession(sessionId).catch(() => {});
    onEnd(reason);
  }
  // "disconnected" can recover after a network change; ICE reports "failed" when it cannot.
  peer.onconnectionstatechange = () => {
    if (abort.signal.aborted) return;
    if (peer.connectionState === "connected") {
      clearTimeout(connectionTimer);
      onStage("connected");
    } else if (peer.connectionState === "failed" || peer.connectionState === "closed") {
      end(new Error("desktopConnectionLost"));
    }
  };
  peer.ontrack = ({ track }) => {
    if (abort.signal.aborted || track.kind !== "video") return;
    onVideo(new MediaStream([track]));
    track.onended = () => end();
  };
  async function negotiate() {
    peer.addTransceiver("video", { direction: "recvonly" });
    // A data channel also signals when the host ends a view-only session.
    channel = peer.createDataChannel("input", { ordered: true });
    channel.onclose = () => end();
    channel.onerror = () => end(new Error("desktopConnectionLost"));
    onStage("gathering");
    const offer = await peer.createOffer();
    if (abort.signal.aborted) return;
    await peer.setLocalDescription(offer);
    await gatherIce(peer, abort.signal);
    if (abort.signal.aborted) return;
    const sdp = peer.localDescription?.sdp;
    if (!sdp || !/^a=candidate:/m.test(sdp)) throw new Error("desktopNoNetwork");
    const remove = await client.onSessionEnded((event) => {
      if (sessionId && event.sessionId === sessionId)
        end(event.code ? new Error(event.code) : undefined, false);
    });
    if (abort.signal.aborted) {
      remove();
      return;
    }
    unsubscribe = remove;
    sessionId = crypto.randomUUID();
    onStage("approval", sessionId.slice(0, 8));
    const result = await client.requestDesktopSession(sdp, control, sessionId);
    if (abort.signal.aborted) {
      return;
    }
    if (result.sessionId !== sessionId) throw new Error("Unexpected desktop session ID.");
    onStage("connecting");
    connectionTimer = setTimeout(() => end(new Error("desktopNoNetwork")), 25_000);
    await peer.setRemoteDescription({ type: "answer", sdp: result.answer });
  }
  void negotiate().catch((error: unknown) =>
    end(error instanceof Error ? error : new Error(String(error))),
  );
  return {
    close: () => end(),
    send: (input: DesktopInput) => {
      if (!control || abort.signal.aborted || channel?.readyState !== "open") return;
      // Terminate a stalled channel before delayed clicks or releases reach the host.
      if (channel.bufferedAmount > 128 * 1024) {
        end(new Error("desktopConnectionLost"));
        return;
      }
      try {
        channel.send(JSON.stringify(input));
      } catch {
        end(new Error("desktopConnectionLost"));
      }
    },
  };
}
