import { describe, expect, it, vi } from "vitest";
import {
  configureLinuxKeyring,
  hasKnownNativeDesktop,
  type LinuxKeyringApp,
  type LinuxKeyringCommand,
  type LinuxKeyringEnvironment,
} from "./linux-keyring";

const DBUS_ENV = {
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  XDG_CURRENT_DESKTOP: "Hyprland",
};

function setup(
  input: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    switches?: string[];
    execFileSync?: LinuxKeyringCommand;
  } = {},
) {
  const switches = new Set(input.switches ?? []);
  const hasSwitch = vi.fn((name: string) => switches.has(name));
  const appendSwitch = vi.fn((name: string, value?: string) => {
    switches.add(name);
    if (value !== undefined) switches.add(`${name}=${value}`);
  });
  const app: LinuxKeyringApp = { commandLine: { hasSwitch, appendSwitch } };
  const log = { info: vi.fn() };
  const execFileSync = input.execFileSync ?? vi.fn<LinuxKeyringCommand>(() => "b true\n");
  const environment: LinuxKeyringEnvironment = {
    platform: input.platform ?? "linux",
    env: input.env ?? DBUS_ENV,
    execFileSync,
  };
  const configure = () => configureLinuxKeyring(app, log, environment);
  return { configure, hasSwitch, appendSwitch, log, execFileSync };
}

function missingCommand(): never {
  throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
}

describe("hasKnownNativeDesktop", () => {
  it.each([
    "GNOME",
    "KDE",
    "ubuntu:GNOME",
    "xfce",
    "X-Cinnamon",
    "MATE",
    "Unity",
    "Pantheon",
    "LXQt",
  ])("recognizes native desktop %s", (desktop) => {
    expect(hasKnownNativeDesktop(desktop)).toBe(true);
  });

  it.each(["Hyprland", "Sway", "i3", "", undefined])("does not treat %j as native", (desktop) => {
    expect(hasKnownNativeDesktop(desktop)).toBe(false);
  });
});

describe("configureLinuxKeyring", () => {
  it("skips non-Linux platforms without touching command line or probing", () => {
    const ctx = setup({ platform: "darwin" });
    expect(ctx.configure()).toBe(false);
    expect(ctx.hasSwitch).not.toHaveBeenCalled();
    expect(ctx.execFileSync).not.toHaveBeenCalled();
    expect(ctx.appendSwitch).not.toHaveBeenCalled();
    expect(ctx.log.info).not.toHaveBeenCalled();
  });

  it("keeps an explicit --password-store switch", () => {
    const ctx = setup({ switches: ["password-store"] });
    expect(ctx.configure()).toBe(false);
    expect(ctx.hasSwitch).toHaveBeenCalledWith("password-store");
    expect(ctx.execFileSync).not.toHaveBeenCalled();
    expect(ctx.appendSwitch).not.toHaveBeenCalled();
  });

  it.each([
    "GNOME",
    "KDE",
    "ubuntu:GNOME",
    "XFCE",
    "X-Cinnamon",
    "MATE",
    "Unity",
    "Pantheon",
    "LXQt",
  ])("skips known desktop %s to preserve Chromium's native backend", (desktop) => {
    const ctx = setup({ env: { ...DBUS_ENV, XDG_CURRENT_DESKTOP: desktop } });
    expect(ctx.configure()).toBe(false);
    expect(ctx.execFileSync).not.toHaveBeenCalled();
    expect(ctx.appendSwitch).not.toHaveBeenCalled();
  });

  it.each(["Hyprland", "Sway", "", undefined])(
    "enables gnome-libsecret for %j when busctl reports the Secret Service owner",
    (desktop) => {
      const env: NodeJS.ProcessEnv = { ...DBUS_ENV };
      if (desktop === undefined) delete env.XDG_CURRENT_DESKTOP;
      else env.XDG_CURRENT_DESKTOP = desktop;
      const ctx = setup({ env });
      expect(ctx.configure()).toBe(true);
      expect(ctx.execFileSync).toHaveBeenCalledOnce();
      expect(ctx.execFileSync).toHaveBeenCalledWith(
        "busctl",
        [
          "--user",
          "--timeout=1",
          "call",
          "org.freedesktop.DBus",
          "/org/freedesktop/DBus",
          "org.freedesktop.DBus",
          "NameHasOwner",
          "s",
          "org.freedesktop.secrets",
        ],
        { encoding: "utf-8", timeout: 500, stdio: ["ignore", "pipe", "ignore"] },
      );
      expect(ctx.appendSwitch).toHaveBeenCalledExactlyOnceWith("password-store", "gnome-libsecret");
      expect(ctx.log.info).toHaveBeenCalledOnce();
      expect(ctx.log.info.mock.calls[0]?.[0]).toContain("[linux-keyring]");
      expect(ctx.log.info.mock.calls[0]?.[1]).toMatchObject({
        desktop: desktop?.trim() ? desktop : "(unset)",
      });
    },
  );

  it("does not apply a switch when the Secret Service has no owner", () => {
    const ctx = setup({ execFileSync: vi.fn<LinuxKeyringCommand>(() => "b false\n") });
    expect(ctx.configure()).toBe(false);
    expect(ctx.execFileSync).toHaveBeenCalledOnce();
    expect(ctx.appendSwitch).not.toHaveBeenCalled();
    expect(ctx.log.info).not.toHaveBeenCalled();
  });

  it("falls back to dbus-send when busctl is missing", () => {
    const execFileSync = vi.fn<LinuxKeyringCommand>((command) => {
      if (command === "busctl") missingCommand();
      return "method return time=1 sender=:1.0 -> destination=:1.2 reply_serial=2\n   boolean true\n";
    });
    const ctx = setup({ execFileSync });
    expect(ctx.configure()).toBe(true);
    expect(execFileSync).toHaveBeenCalledTimes(2);
    expect(execFileSync).toHaveBeenNthCalledWith(
      2,
      "dbus-send",
      [
        "--session",
        "--print-reply",
        "--dest=org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus.NameHasOwner",
        "string:org.freedesktop.secrets",
      ],
      { encoding: "utf-8", timeout: 500, stdio: ["ignore", "pipe", "ignore"] },
    );
    expect(ctx.appendSwitch).toHaveBeenCalledWith("password-store", "gnome-libsecret");
  });

  it("returns false when dbus-send also reports no owner or is unavailable", () => {
    const noOwner = setup({
      execFileSync: vi.fn<LinuxKeyringCommand>((command) => {
        if (command === "busctl") missingCommand();
        return "boolean false";
      }),
    });
    expect(noOwner.configure()).toBe(false);
    expect(noOwner.appendSwitch).not.toHaveBeenCalled();

    const bothMissing = setup({
      execFileSync: vi.fn<LinuxKeyringCommand>(() => missingCommand()),
    });
    expect(bothMissing.configure()).toBe(false);
    expect(bothMissing.appendSwitch).not.toHaveBeenCalled();
  });

  it("silently returns false on timeout or unexpected probe errors", () => {
    const timedOut = setup({
      execFileSync: vi.fn<LinuxKeyringCommand>(() => {
        throw Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" });
      }),
    });
    expect(timedOut.configure()).toBe(false);
    expect(timedOut.execFileSync).toHaveBeenCalledOnce();
    expect(timedOut.appendSwitch).not.toHaveBeenCalled();

    const throwingDbus = setup({
      execFileSync: vi.fn<LinuxKeyringCommand>((command) => {
        if (command === "busctl") missingCommand();
        throw new Error("dbus failure");
      }),
    });
    expect(() => throwingDbus.configure()).not.toThrow();
    expect(throwingDbus.configure()).toBe(false);
  });

  it("skips probing when no session bus address is present", () => {
    const ctx = setup({ env: { XDG_CURRENT_DESKTOP: "Hyprland" } });
    expect(ctx.configure()).toBe(false);
    expect(ctx.execFileSync).not.toHaveBeenCalled();
    expect(ctx.appendSwitch).not.toHaveBeenCalled();
  });
});
