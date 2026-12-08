import { type HubLink, HubCallError } from "@ait/client/internal/hub";
import { isRecord } from "../../is-record.js";
import {
  readIceGrant,
  validDescription,
  validUuid,
  type DesktopCloseCode,
  type DesktopHostReply,
  type DesktopOffer,
} from "./signaling.js";

export interface DesktopHost {
  offer(request: DesktopOffer, reply: DesktopHostReply): () => void;
}

type Hub = Pick<HubLink, "snapshot" | "call" | "subscribe" | "onDesktopSignal">;

interface HostSession {
  id: string;
  stop?: () => void;
}

interface ViewerSession {
  owner: Electron.WebContents;
  id: string;
  answer(value: string): void;
  end(code: string, notify: boolean): void;
}

function closeCode(value: unknown): DesktopCloseCode {
  return value === "desktop_denied" || value === "resource_exhausted" || value === "closed"
    ? value
    : "desktop_unavailable";
}

/** Routes signaling for the current account access link. Each role owns exactly one session. */
export class DesktopHubSessions {
  private registration?: { linkId: string; ready: Promise<unknown>; confirmed: boolean };
  private retry?: ReturnType<typeof setTimeout>;
  /** Link whose registration the center refused for good; not retried until the link changes. */
  private refusedLinkId?: string;
  private viewer?: ViewerSession;
  private incoming?: HostSession;

  constructor(
    private readonly hub: Hub,
    private readonly getHost: () => DesktopHost | undefined,
  ) {
    this.hub.subscribe(() => this.sync());
    this.hub.onDesktopSignal((signal) => this.receive(signal));
    this.sync();
  }

  private sync() {
    const { state, linkId, methods } = this.hub.snapshot();
    if (state === "online" && linkId && methods.includes("desktop.register")) {
      if (this.registration?.linkId !== linkId && this.refusedLinkId !== linkId) {
        this.disconnect();
        const ready = this.hub.call("desktop.register", {
          enabled: true,
          canHost: Boolean(this.getHost()),
        });
        const registration = { linkId, ready, confirmed: false };
        this.registration = registration;
        void ready.then(
          () => {
            registration.confirmed = true;
          },
          (error: unknown) => {
            if (this.registration !== registration) return;
            this.disconnect();
            if (
              error instanceof HubCallError &&
              ["timeout", "busy", "internal", "unavailable", "capacity", "limit_reached"].includes(
                error.code,
              )
            ) {
              this.retry = setTimeout(() => this.sync(), 30_000);
            } else this.refusedLinkId = linkId;
          },
        );
      }
    } else {
      if (linkId !== this.refusedLinkId) this.refusedLinkId = undefined;
      this.disconnect();
    }
  }

  private disconnect() {
    clearTimeout(this.retry);
    this.registration = undefined;
    this.viewer?.end("desktop_unavailable", true);
    const incoming = this.incoming;
    this.incoming = undefined;
    incoming?.stop?.();
  }

  private closeRemote(sessionId: string, code: DesktopCloseCode) {
    if (this.registration) void this.hub.call("desktop.close", { sessionId, code }).catch(() => {});
  }

  async invoke(owner: Electron.WebContents, command: string, args: Record<string, unknown>) {
    if (command === "account_desktop_close") {
      if (this.viewer?.owner === owner && this.viewer.id === args.sessionId) {
        this.viewer.end("closed", false);
        this.closeRemote(args.sessionId, "closed");
      }
      return;
    }
    // Capture the window's document before asynchronous registration: a reload cannot inherit an offer.
    const frame = owner.mainFrame;
    this.sync();
    const registration = this.registration;
    if (!registration) throw new Error("desktop_unavailable");
    try {
      if (command === "account_desktop_offer") {
        if (
          !validUuid(args.nodeId) ||
          !validUuid(args.sessionId) ||
          !validDescription(args.offer) ||
          typeof args.control !== "boolean"
        )
          throw new Error("desktop_unavailable");
        if (this.viewer || this.incoming?.id === args.sessionId)
          throw new Error("resource_exhausted");
        return await this.offer(
          owner,
          {
            nodeId: args.nodeId,
            sessionId: args.sessionId,
            offer: args.offer,
            control: args.control,
          },
          registration.ready,
        );
      }
      await registration.ready;
      if (this.registration !== registration || owner.isDestroyed() || owner.mainFrame !== frame)
        throw new Error("desktop_unavailable");
      if (command === "account_desktop_list") return await this.hub.call("desktop.list", {});
      if (command === "account_desktop_ice" && validUuid(args.nodeId))
        return readIceGrant(await this.hub.call("desktop.ice.request", { nodeId: args.nodeId }));
      throw new Error("desktop_unavailable");
    } catch (error) {
      if (error instanceof HubCallError) {
        if (["busy", "capacity", "limit_reached"].includes(error.code))
          throw new Error("resource_exhausted");
        throw new Error(closeCode(error.code));
      }
      throw error;
    }
  }

  private async offer(
    owner: Electron.WebContents,
    request: Omit<DesktopOffer, "iceServers">,
    ready: Promise<unknown>,
  ) {
    const { sessionId } = request;
    const answer = new Promise<string>((resolve, reject) => {
      const abandon = () => {
        session.end("closed", false);
        this.closeRemote(sessionId, "closed");
      };
      const navigate = (
        _event: unknown,
        _url: string,
        sameDocument: boolean,
        mainFrame: boolean,
      ) => {
        if (mainFrame && !sameDocument) abandon();
      };
      const timer = setTimeout(() => {
        session.end("desktop_unavailable", true);
        this.closeRemote(sessionId, "closed");
      }, 75_000);
      const session: ViewerSession = {
        owner,
        id: sessionId,
        answer(value) {
          clearTimeout(timer);
          resolve(value);
        },
        end: (code, notify) => {
          if (this.viewer !== session) return;
          this.viewer = undefined;
          clearTimeout(timer);
          owner.off("destroyed", abandon);
          owner.off("render-process-gone", abandon);
          owner.off("did-start-navigation", navigate);
          reject(new Error(code));
          if (notify && !owner.isDestroyed())
            owner.send("paseo:event:desktop-session-ended", { sessionId, code });
        },
      };
      this.viewer = session;
      owner.once("destroyed", abandon);
      owner.once("render-process-gone", abandon);
      owner.on("did-start-navigation", navigate);
    });
    const session = this.viewer!;
    try {
      const delivered = ready.then(() => {
        if (this.viewer !== session) throw new Error("desktop_unavailable");
        return this.hub.call("desktop.offer", request);
      });
      const [, sdp] = await Promise.all([delivered, answer]);
      if (this.viewer !== session) throw new Error("desktop_unavailable");
      return { sessionId, answer: sdp };
    } catch (error) {
      if (this.viewer === session) {
        session.end("desktop_unavailable", false);
        this.closeRemote(sessionId, "closed");
      }
      throw error;
    }
  }

  private receive(value: unknown) {
    if (!this.registration || !isRecord(value) || !validUuid(value.sessionId)) return;
    const id = value.sessionId;
    if (value.type === "close") {
      if (this.viewer?.id === id) this.viewer.end(closeCode(value.code ?? "closed"), true);
      if (this.incoming?.id === id) {
        const session = this.incoming;
        this.incoming = undefined;
        session.stop?.();
      }
      return;
    }
    if (value.type === "answer") {
      if (this.viewer?.id === id && validDescription(value.answer))
        this.viewer.answer(value.answer);
      return;
    }
    if (value.type !== "offer") return;
    // A resumed transport may replay a previous registration's unacknowledged offer.
    if (!this.registration.confirmed) {
      this.closeRemote(id, "desktop_unavailable");
      return;
    }
    if (this.incoming?.id === id || this.viewer?.id === id) return;
    const host = this.getHost();
    if (
      !host ||
      this.incoming ||
      !validUuid(value.nodeId) ||
      !validDescription(value.offer) ||
      typeof value.control !== "boolean"
    ) {
      this.closeRemote(id, this.incoming ? "resource_exhausted" : "desktop_unavailable");
      return;
    }
    const session: HostSession = { id };
    this.incoming = session;
    const close = (code: DesktopCloseCode) => {
      if (this.incoming !== session) return;
      this.incoming = undefined;
      this.closeRemote(id, code);
    };
    try {
      const { iceServers } = readIceGrant(value);
      session.stop = host.offer(
        {
          nodeId: value.nodeId,
          sessionId: id,
          offer: value.offer,
          control: value.control,
          iceServers,
        },
        {
          answer: async (answer) => {
            if (this.incoming !== session || !validDescription(answer))
              throw new Error("desktop_unavailable");
            await this.hub.call("desktop.answer", { sessionId: id, answer });
          },
          close,
        },
      );
    } catch {
      close("desktop_unavailable");
    }
  }
}
