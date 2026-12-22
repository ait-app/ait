import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountDependencies, AccountSnapshot, SavedAccount } from "./account-session";
import type { RustDaemonManager } from "./rust-daemon";
import { WebSocketServer, type WebSocket } from "ws";
import { REGISTRATION_HUB } from "../../../../packages/client/test/hub";
import { createAccountIpc, createHubWebSocket } from "./account-ipc";

const mocks = vi.hoisted(() => ({
  userDataPath: "",
  send: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  info: vi.fn(),
  invite: vi.fn(),
  soleRecipient: vi.fn(),
  deleteAccount: vi.fn(),
  encryptionAvailable: true,
  storageBackend: "keychain",
  logWarn: vi.fn(),
  deps: null as AccountDependencies | null,
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: vi.fn(),
    warn: (...args: unknown[]) => mocks.logWarn(...args),
    error: vi.fn(),
  },
}));

vi.mock("electron", () => ({
  app: { getPath: () => mocks.userDataPath, getVersion: () => "test" },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: mocks.send } }],
    fromWebContents: () => null,
  },
  safeStorage: {
    isEncryptionAvailable: () => mocks.encryptionAvailable,
    getSelectedStorageBackend: () => mocks.storageBackend,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
  shell: { openExternal: vi.fn() },
}));
vi.mock("./account-session.js", () => ({
  AccountSessionManager: class {
    private status = "logged_out";
    constructor(private readonly deps: AccountDependencies) {
      mocks.deps = deps;
    }
    snapshot() {
      return { status: this.status, synchronizedHosts: [] };
    }
    attachHub() {}
    async restore() {
      this.status = "online";
    }
    async loginWithBrowser() {
      await this.deps.save({
        center: "https://example.test/api",
        token: "test-token",
        name: "Me",
        expiresAt: Date.now() + 3600000,
      });
      this.status = "online";
      this.deps.notify(this.snapshot() as AccountSnapshot);
    }
    async loginWithSelectedEntry() {
      await this.loginWithBrowser();
    }
    async changeEntry(entry: { mode: "cn" | "global" }) {
      await this.deps.saveEntry?.({ choice: entry });
    }
    async logout() {
      await this.deps.save(null);
      this.status = "logged_out";
    }
    async deleteAccount() {
      if ((await mocks.deleteAccount()) === false) return false;
      await this.logout();
      return true;
    }
    authorizeHost = mocks.publish;
    getAccountInfo = mocks.info;
    createShareInvitation = mocks.invite;
    soleShareRecipient = mocks.soleRecipient;
  },
}));
vi.mock("./account-transport.js", () => ({ AccountTransportManager: class {} }));
vi.mock("./account-download.js", () => ({ AccountDownloadManager: class {} }));
vi.mock("./account-browser-login.js", () => ({ desktopBrowserLogin: vi.fn() }));

const runtime = { status: () => ({ serverId: "built-in" }) } as unknown as RustDaemonManager;
const frame = {};
const event = { senderFrame: frame, sender: { mainFrame: frame } } as Electron.IpcMainInvokeEvent;
const host = { serverId: "built-in", instanceId: "instance", name: "Desktop", platform: "darwin" };
const invoke = () =>
  createAccountIpc(
    () => runtime,
    () => true,
  );
const stored = () =>
  JSON.parse(readFileSync(path.join(mocks.userDataPath, "account-node.json"), "utf8"));
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const setPlatform = (platform: NodeJS.Platform) => {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userDataPath = mkdtempSync(path.join(tmpdir(), "ait-account-sync-"));
  mocks.encryptionAvailable = true;
  mocks.storageBackend = "keychain";
  mocks.publish.mockResolvedValue({ control_ticket: "one-use" });
  mocks.unpublish.mockResolvedValue(undefined);
});
afterEach(() => {
  if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
  rmSync(mocks.userDataPath, { recursive: true, force: true });
});

it("keeps the replacement installation and its new signing key across restarts", async () => {
  invoke();
  const id = "11111111-1111-4111-8111-111111111111";
  const challenge = new Uint8Array([1, 2, 3]);
  const original = await mocks.deps!.deviceSigner!.sign(challenge);
  const rotated = await mocks.deps!.replaceDevice!(id);
  const fresh = await rotated.sign(challenge);
  expect(fresh.publicKey).not.toEqual(original.publicKey);
  expect(stored().installationId).toBe(id);
  invoke();
  expect(mocks.deps!.installationId).toBe(id);
  const restored = await mocks.deps!.deviceSigner!.sign(challenge);
  expect(restored.publicKey).toEqual(fresh.publicKey);
});

it("persists the entry preference separately and restores it after restart", async () => {
  const command = invoke();
  await command(event, "account_change_entry", { entry: { mode: "global" } });
  await command(event, "account_logout");
  expect(stored().entry).toEqual({ choice: { mode: "global" } });

  const restarted = invoke();
  await restarted(event, "account_status");
  expect(mocks.deps?.savedEntry).toEqual({ choice: { mode: "global" } });
});

describe("credential persistence availability", () => {
  const credentialWarnings = () =>
    mocks.logWarn.mock.calls.filter(([message]) =>
      String(message).includes("credential persistence"),
    );

  it("reports available persistence and emits no warning when secrets can be saved", async () => {
    setPlatform("linux");
    mocks.storageBackend = "gnome_libsecret";
    const command = invoke();
    await expect(command(event, "account_status")).resolves.toMatchObject({
      credentialPersistenceUnavailable: false,
    });
    expect(credentialWarnings()).toHaveLength(0);
    await command(event, "account_login_hosted");
    expect(credentialWarnings()).toHaveLength(0);
    expect(mocks.send).toHaveBeenLastCalledWith(
      "paseo:event:account-state",
      expect.objectContaining({ credentialPersistenceUnavailable: false }),
    );
  });

  it("warns once per stage on Linux basic_text and reports unavailable persistence", async () => {
    setPlatform("linux");
    mocks.storageBackend = "basic_text";
    const command = invoke();
    expect(credentialWarnings()).toHaveLength(1);
    expect(credentialWarnings()[0]).toEqual([
      expect.stringContaining("credential persistence"),
      expect.objectContaining({
        platform: "linux",
        storageBackend: "basic_text",
        context: "startup",
      }),
    ]);

    await expect(command(event, "account_status")).resolves.toMatchObject({
      credentialPersistenceUnavailable: true,
    });
    await expect(command(event, "account_status")).resolves.toMatchObject({
      credentialPersistenceUnavailable: true,
    });
    expect(credentialWarnings()).toHaveLength(1);

    await command(event, "account_login_hosted");
    expect(credentialWarnings()).toHaveLength(2);
    expect(credentialWarnings()[1]).toEqual([
      expect.stringContaining("credential persistence"),
      expect.objectContaining({
        platform: "linux",
        storageBackend: "basic_text",
        context: "memory-only-save",
      }),
    ]);
    expect(mocks.send).toHaveBeenLastCalledWith(
      "paseo:event:account-state",
      expect.objectContaining({ credentialPersistenceUnavailable: true }),
    );
    expect(JSON.stringify(credentialWarnings())).not.toMatch(/test-token|other-token/);

    await mocks.deps!.save({
      center: "https://example.test/api",
      token: "other-token",
      name: "Me",
      expiresAt: Date.now() + 3600000,
    } satisfies SavedAccount);
    expect(credentialWarnings()).toHaveLength(2);
    expect(JSON.stringify(credentialWarnings())).not.toMatch(/test-token|other-token/);
  });

  it("warns and reports unavailable persistence when encryption is unavailable", async () => {
    setPlatform("darwin");
    mocks.encryptionAvailable = false;
    const command = invoke();
    expect(credentialWarnings()).toHaveLength(1);
    const [message, details] = credentialWarnings()[0]!;
    expect(message).toContain("credential persistence");
    expect(details).toMatchObject({ platform: "darwin", context: "startup" });
    expect(details).not.toHaveProperty("storageBackend");

    await expect(command(event, "account_status")).resolves.toMatchObject({
      credentialPersistenceUnavailable: true,
    });
    await command(event, "account_login_hosted");
    expect(credentialWarnings()).toHaveLength(2);
    expect(mocks.send).toHaveBeenLastCalledWith(
      "paseo:event:account-state",
      expect.objectContaining({ credentialPersistenceUnavailable: true }),
    );
    expect(JSON.stringify(credentialWarnings())).not.toContain("test-token");
  });
});

describe("desktop built-in daemon synchronization preference", () => {
  it("reads account information through the credential-owning manager", async () => {
    const info = {
      loginName: "me@example.test",
      expiresAt: null,
    };
    mocks.info.mockResolvedValue(info);
    await expect(invoke()(event, "account_info")).resolves.toEqual(info);
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith();
  });
  it("looks up the sole recipient through the signed-in account", async () => {
    const center = "https://example.test/api";
    const shareId = "55555555-5555-4555-8555-555555555555";
    mocks.soleRecipient.mockResolvedValue("sam");
    const command = invoke();
    await expect(command(event, "account_share_recipient", { center, shareId })).resolves.toBe(
      "sam",
    );
    await expect(command(event, "account_share_recipient", { center })).rejects.toThrow(
      "Invalid share recipient",
    );
    expect(mocks.soleRecipient).toHaveBeenCalledExactlyOnceWith(center, shareId);
  });
  it("issues an invitation through the credential-owning manager", async () => {
    const center = "https://example.test/api";
    const shareId = "55555555-5555-4555-8555-555555555555";
    const recipient = "@alice";
    const link = "https://example.test/dash/share-invite#issued";
    mocks.invite.mockResolvedValue(link);
    const command = invoke();
    await expect(
      command(event, "account_share_invite", { center, shareId, recipient }),
    ).resolves.toBe(link);
    await expect(command(event, "account_share_invite", { center, shareId })).rejects.toThrow(
      "Invalid share invitation request",
    );
    expect(mocks.invite).toHaveBeenCalledExactlyOnceWith(center, shareId, recipient);
  });

  it("defaults to automatic synchronization for new and existing desktop profiles", async () => {
    writeFileSync(
      path.join(mocks.userDataPath, "account-node.json"),
      JSON.stringify({ installationId: "00000000-0000-4000-8000-000000000001" }),
    );
    const command = invoke();
    await expect(command(event, "account_status")).resolves.toMatchObject({
      syncBuiltInDaemon: true,
    });
    expect(stored()).toMatchObject({ syncBuiltInDaemon: true });
  });

  it("retains a manual stop across logout, browser login and desktop restart", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    expect(mocks.unpublish).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ syncBuiltInDaemon: false });
    expect(mocks.send).toHaveBeenLastCalledWith(
      "paseo:event:account-state",
      expect.objectContaining({ syncBuiltInDaemon: false }),
    );
    await command(event, "account_logout");
    await expect(command(event, "account_login_hosted")).resolves.toMatchObject({
      syncBuiltInDaemon: false,
    });
    const restarted = invoke();
    await expect(restarted(event, "account_status")).resolves.toMatchObject({
      status: "online",
      syncBuiltInDaemon: false,
    });
  });

  it("restores the default when the built-in host is explicitly synchronized again", async () => {
    const command = invoke();
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    await expect(
      command(event, "account_host_sync", {
        ...host,
        needsAuthorization: true,
        enableBuiltInDaemon: true,
      }),
    ).resolves.toEqual({
      control_ticket: "one-use",
    });
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(host);
    expect(stored()).toMatchObject({ syncBuiltInDaemon: true });
    expect(mocks.send).toHaveBeenLastCalledWith(
      "paseo:event:account-state",
      expect.objectContaining({ syncBuiltInDaemon: true }),
    );
  });

  it("does not change the built-in preference when other hosts are synchronized or stopped", async () => {
    const command = invoke();
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    await command(event, "account_host_sync", { ...host, serverId: "remote" });
    await expect(command(event, "account_status")).resolves.toMatchObject({
      syncBuiltInDaemon: false,
    });
    await command(event, "account_host_sync", { ...host, enableBuiltInDaemon: true });
    await command(event, "account_host_disconnect", { serverId: "remote" });
    await expect(command(event, "account_status")).resolves.toMatchObject({
      syncBuiltInDaemon: true,
    });
  });

  it("keeps the preference when account credentials are cleared", async () => {
    const command = invoke();
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    await mocks.deps!.save(null);
    expect(stored()).toMatchObject({ account: null, syncBuiltInDaemon: false });
    await mocks.deps!.save({
      center: "https://example.test/api",
      token: "saved-token",
      name: "Me",
      expiresAt: Date.now() + 3600000,
    } satisfies SavedAccount);
    expect(stored().syncBuiltInDaemon).toBe(false);
    await expect(invoke()(event, "account_status")).resolves.toMatchObject({
      syncBuiltInDaemon: false,
    });
  });

  it("rejects delayed automatic authorization after a manual stop without revoking the daemon lease", async () => {
    const command = invoke();
    await expect(
      command(event, "account_host_disconnect", { serverId: "built-in" }),
    ).resolves.toBeUndefined();
    await expect(command(event, "account_host_sync", host)).resolves.toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(stored().syncBuiltInDaemon).toBe(false);
  });
});

describe("desktop account login commands", () => {
  it("deletes through the credential owner and returns the signed-out state", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    await expect(command(event, "account_delete")).resolves.toMatchObject({ status: "logged_out" });
    expect(mocks.deleteAccount).toHaveBeenCalledExactlyOnceWith();
    expect(stored().account).toBeNull();
  });

  it("opens browser confirmation in the system browser and keeps the session", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    const saved = stored();
    mocks.deleteAccount.mockResolvedValueOnce(false);
    await expect(command(event, "account_delete")).resolves.toMatchObject({ status: "online" });
    expect(stored()).toEqual(saved);
    const { shell } = await import("electron");
    await mocks.deps?.openUrl?.("https://example.test/api/v1/auth/delete/authorize");
    expect(shell.openExternal).toHaveBeenCalledWith(
      "https://example.test/api/v1/auth/delete/authorize",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    " FILE:///etc/passwd",
    "java%73cript:alert(1)",
  ])("refuses to hand %j to the system browser", async (url) => {
    invoke();
    const { shell } = await import("electron");
    vi.mocked(shell.openExternal).mockClear();

    const { desktopBrowserLogin } = await import("./account-browser-login.js");
    const openForLogin = vi.mocked(desktopBrowserLogin).mock.lastCall?.[0];

    for (const open of [mocks.deps?.openUrl, openForLogin]) {
      await expect(open?.(url)).rejects.toThrow(
        "Only HTTP(S) and mailto URLs can open externally.",
      );
    }

    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("retains credentials when deletion is rejected", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    const saved = stored();
    mocks.deleteAccount.mockRejectedValueOnce(new Error("Service unavailable"));
    await expect(command(event, "account_delete")).rejects.toThrow("Service unavailable");
    expect(stored()).toEqual(saved);
    await expect(command(event, "account_status")).resolves.toMatchObject({ status: "online" });
  });

  it("serializes other account changes behind deletion", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    let finish!: () => void;
    mocks.deleteAccount.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const deletion = command(event, "account_delete");
    await vi.waitFor(() => expect(mocks.deleteAccount).toHaveBeenCalledOnce());
    const publication = command(event, "account_host_sync", { ...host, needsAuthorization: true });
    await command(event, "account_status");
    expect(mocks.publish).not.toHaveBeenCalled();
    finish();
    await deletion;
    await publication;
    expect(mocks.publish).toHaveBeenCalledOnce();
  });

  it("rejects the removed password command without replacing the current account", async () => {
    const command = invoke();
    await command(event, "account_login_hosted");
    const saved = stored();
    mocks.send.mockClear();
    await expect(
      command(event, "account_login", {
        center: "https://other.test/api",
        email: "me@example.test",
        password: "test-password",
      }),
    ).rejects.toThrow("Unknown account command");
    expect(stored()).toEqual(saved);
    expect(mocks.send).not.toHaveBeenCalled();
    await expect(command(event, "account_status")).resolves.toMatchObject({ status: "online" });
  });
});

describe("desktop account credential persistence", () => {
  const accountFile = () => path.join(mocks.userDataPath, "account-node.json");
  const seedCredential = (ciphertext = "stored-ciphertext") =>
    writeFileSync(
      accountFile(),
      JSON.stringify({
        installationId: "00000000-0000-4000-8000-000000000001",
        account: ciphertext,
        syncBuiltInDaemon: true,
      }),
    );
  const failDecryption = async () => {
    const { safeStorage } = await import("electron");
    vi.spyOn(safeStorage, "decryptString").mockImplementationOnce(() => {
      throw new Error("Keychain locked");
    });
  };

  it("persists the renewed AIT login and registration together using desktop safe storage", async () => {
    const { AccountSessionManager } =
      await vi.importActual<typeof import("./account-session")>("./account-session.js");
    const center = "https://center.test/api";
    const now = Math.floor(Date.now() / 1000);
    const token = (exp: number) => {
      const claims = { sub: "subject", oidc_session: "session", exp };
      return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
    };
    const initial = { center, name: "Me", token: token(now + 300), expiresAt: (now + 300) * 1000 };
    const renewed = token(now + 864_000);
    seedCredential(Buffer.from(JSON.stringify(initial)).toString("base64"));
    await invoke()(event, "account_status");
    const { safeStorage } = await import("electron");
    const encrypt = vi.spyOn(safeStorage, "encryptString");
    const http = vi.fn(async (url: string | URL | Request, _options?: RequestInit) => {
      if (url === `${center}/v1/auth/providers`)
        return Response.json({
          authing_enabled: true,
          native_login_enabled: true,
          session_refresh_enabled: true,
        });
      if (url === `${center}/v1/auth/refresh`)
        return Response.json({
          access_token: renewed,
          expires_in: 864_000,
          user: { id: "user", display_name: "Me", email: "me@example.test" },
        });
      if (url === `${center}/v1/nodes/register`)
        return Response.json({
          node_id: "node",
          node_session_id: "registered",
          ...REGISTRATION_HUB,
        });
      return new Response(null, { status: 204 });
    });
    // Use the real lifecycle with the IPC owner's credential store and device key.
    const manager = new AccountSessionManager({
      ...mocks.deps!,
      fetch: http as typeof fetch,
      notify: vi.fn(),
      closeTransports: vi.fn(),
    });
    try {
      await manager.restore(initial);
      await manager.openHubTicket();
      expect(http).toHaveBeenCalledWith(
        `${center}/v1/auth/refresh`,
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ Authorization: `Bearer ${initial.token}` }),
        }),
      );
      expect(encrypt).toHaveBeenCalledWith(expect.stringContaining(renewed));
      const saved = JSON.parse(safeStorage.decryptString(Buffer.from(stored().account, "base64")));
      expect(saved).toMatchObject({ center, token: renewed, nodeSessionId: "registered" });
      expect(saved.expiresAt).toBeGreaterThan(initial.expiresAt);
      expect(JSON.stringify(manager.snapshot())).not.toContain(renewed);
    } finally {
      encrypt.mockRestore();
      await manager.shutdown();
    }
  });

  it("retains the last ciphertext if the keychain locks before a renewal", async () => {
    const saved = {
      center: "https://center.test/api",
      name: "Me",
      token: "old-token",
      expiresAt: Date.now() + 300_000,
    };
    const ciphertext = Buffer.from(JSON.stringify(saved)).toString("base64");
    seedCredential(ciphertext);
    const command = invoke();
    await command(event, "account_status");
    mocks.encryptionAvailable = false;
    await expect(mocks.deps!.save({ ...saved, token: "new-token" })).rejects.toThrow(
      "Account credential storage is unavailable",
    );
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    expect(stored()).toMatchObject({ account: ciphertext, syncBuiltInDaemon: false });
    await command(event, "account_logout");
    expect(stored().account).toBeNull();
  });

  it("keeps stored credentials when decryption fails at launch", async () => {
    seedCredential();
    await failDecryption();
    await invoke()(event, "account_status");
    expect(stored().account).toBe("stored-ciphertext");
  });

  it("keeps stored credentials when the keychain is unavailable at launch", async () => {
    seedCredential();
    mocks.encryptionAvailable = false;
    await invoke()(event, "account_status");
    expect(stored().account).toBe("stored-ciphertext");
  });

  it("keeps stored credentials through a preference change while they cannot be decrypted", async () => {
    seedCredential();
    await failDecryption();
    const command = invoke();
    await command(event, "account_host_disconnect", { serverId: "built-in" });
    expect(stored()).toMatchObject({ account: "stored-ciphertext", syncBuiltInDaemon: false });
  });

  it("discards undecrypted credentials on an explicit sign-out", async () => {
    seedCredential();
    await failDecryption();
    const command = invoke();
    await command(event, "account_logout");
    expect(stored().account).toBeNull();
  });

  it("keeps answering account commands after a startup persistence failure", async () => {
    mkdirSync(`${accountFile()}.tmp`);
    const command = invoke();
    await expect(command(event, "account_status")).resolves.toMatchObject({
      status: "logged_out",
    });
  });
});

describe("createHubWebSocket", () => {
  const servers: WebSocketServer[] = [];
  const serve = async (perMessageDeflate: boolean, frame: Buffer) => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate });
    servers.push(server);
    server.on("connection", (socket) => socket.send(frame));
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as { port: number };
    return createHubWebSocket(`ws://127.0.0.1:${port}`) as unknown as WebSocket;
  };
  const settled = (socket: WebSocket) =>
    new Promise<{ extensions: string; frame?: Buffer; error?: string }>((resolve) => {
      socket.once("message", (frame) => {
        resolve({ extensions: socket.extensions, frame: frame as Buffer });
      });
      socket.once("error", (error: Error & { code?: string }) => {
        resolve({ extensions: socket.extensions, error: error.code });
      });
    });

  afterEach(() => {
    for (const server of servers.splice(0)) {
      for (const client of server.clients) client.terminate();
      server.close();
    }
  });

  it("exchanges compressed frames with a center that negotiates permessage-deflate", async () => {
    const frame = Buffer.from(JSON.stringify({ t: "data", payload: "hub ".repeat(64 * 1024) }));
    const received = await settled(await serve(true, frame));
    expect(received.extensions).toContain("permessage-deflate");
    expect(received.frame?.equals(frame)).toBe(true);
  });

  it("stays uncompressed with a center that does not", async () => {
    const frame = Buffer.from("hub ".repeat(1024));
    const received = await settled(await serve(false, frame));
    expect(received.extensions).toBe("");
    expect(received.frame?.equals(frame)).toBe(true);
  });

  it("refuses a compressed frame that inflates past the Hub frame budget", async () => {
    // About 1 KiB on the wire, one byte over the budget once inflated.
    const received = await settled(await serve(true, Buffer.alloc(1024 * 1024 + 4099)));
    expect(received).toEqual({
      extensions: "permessage-deflate",
      error: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
    });
  });
});
