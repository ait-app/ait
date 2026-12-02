import type { DaemonClient } from "@ait/client/internal/daemon-client";

export type DesktopInput =
  | { type: "pointer"; x: number; y: number }
  | { type: "button"; button: number; down: boolean }
  | { type: "key"; code: string; down: boolean }
  | { type: "wheel"; dx: number; dy: number }
  | { type: "reset" };

export type DesktopStage = "gathering" | "approval" | "connecting" | "connected";

type DesktopClient = Pick<DaemonClient, "requestDesktopSession" | "closeDesktopSession">;

export interface DesktopViewerProps {
  serverId: string;
  client: DesktopClient & Pick<DaemonClient, "getDesktopConfig">;
}

// The daemon exchanges complete SDP over a correlated RPC. Finish with the available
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
  function releaseSession(id: string) {
    // The daemon also releases the session on loss of its owning RPC connection.
    void client.closeDesktopSession(id).catch(() => {});
  }
  function end(reason?: Error) {
    if (abort.signal.aborted) return;
    abort.abort();
    clearTimeout(connectionTimer);
    if (channel?.readyState === "open" && control) {
      try {
        channel.send(JSON.stringify({ type: "reset" }));
      } catch {
        // Transport loss also releases held buttons and keys on the host.
      }
    }
    peer.close();
    if (sessionId) releaseSession(sessionId);
    onEnd(reason);
  }
  peer.onconnectionstatechange = () => {
    if (abort.signal.aborted) return;
    if (peer.connectionState === "connected") {
      clearTimeout(connectionTimer);
      onStage("connected");
    } else if (["failed", "closed", "disconnected"].includes(peer.connectionState)) {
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
