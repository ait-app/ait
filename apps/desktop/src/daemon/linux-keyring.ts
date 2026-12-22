import { execFileSync as nodeExecFileSync } from "node:child_process";

const SECRET_SERVICE_NAME = "org.freedesktop.secrets";
const PROBE_TIMEOUT_MS = 500;
const PASSWORD_STORE_SWITCH = "password-store";
const GNOME_LIB_SECRET_STORE = "gnome-libsecret";

const KNOWN_NATIVE_DESKTOPS = new Set([
  "gnome",
  "kde",
  "xfce",
  "x-cinnamon",
  "mate",
  "unity",
  "pantheon",
  "lxqt",
]);

export interface LinuxKeyringApp {
  commandLine: {
    hasSwitch(name: string): boolean;
    appendSwitch(name: string, value?: string): void;
  };
}

export interface LinuxKeyringLog {
  info(message: string, ...args: unknown[]): void;
}

export type LinuxKeyringCommand = (
  command: string,
  args: readonly string[],
  options: {
    encoding: "utf-8";
    timeout: number;
    stdio: ["ignore", "pipe", "ignore"];
  },
) => string;

export interface LinuxKeyringEnvironment {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFileSync?: LinuxKeyringCommand;
}

const defaultExecFileSync: LinuxKeyringCommand = (command, args, options) =>
  nodeExecFileSync(command, [...args], options) as string;

/** Whether `XDG_CURRENT_DESKTOP` names a desktop Chromium already recognizes natively. */
export function hasKnownNativeDesktop(desktop: string | undefined): boolean {
  if (!desktop) return false;
  return desktop.split(":").some((part) => KNOWN_NATIVE_DESKTOPS.has(part.trim().toLowerCase()));
}

type ProbeResult = { kind: "ok"; output: string } | { kind: "missing" } | { kind: "failed" };

function runProbe(
  execFile: LinuxKeyringCommand,
  command: string,
  args: readonly string[],
): ProbeResult {
  try {
    const output = execFile(command, args, {
      encoding: "utf-8",
      timeout: PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { kind: "ok", output: String(output) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "failed" };
  }
}

/** Probes the session bus for an existing `org.freedesktop.secrets` owner. */
export function probeSecretService(env: NodeJS.ProcessEnv, execFile: LinuxKeyringCommand): boolean {
  if (!env.DBUS_SESSION_BUS_ADDRESS?.trim()) return false;

  const busctl = runProbe(execFile, "busctl", [
    "--user",
    "--timeout=1",
    "call",
    "org.freedesktop.DBus",
    "/org/freedesktop/DBus",
    "org.freedesktop.DBus",
    "NameHasOwner",
    "s",
    SECRET_SERVICE_NAME,
  ]);
  if (busctl.kind === "ok") return busctl.output.includes("true");
  if (busctl.kind !== "missing") return false;

  const dbusSend = runProbe(execFile, "dbus-send", [
    "--session",
    "--print-reply",
    "--dest=org.freedesktop.DBus",
    "/org/freedesktop/DBus",
    "org.freedesktop.DBus.NameHasOwner",
    `string:${SECRET_SERVICE_NAME}`,
  ]);
  return dbusSend.kind === "ok" && dbusSend.output.includes("boolean true");
}

/**
 * On Linux WMs that Chromium does not recognize (Hyprland, Sway, i3, ...),
 * `safeStorage` silently falls back to `basic_text` even when a Secret Service
 * is running. Select `gnome-libsecret` before Electron starts when the session
 * bus reports an owner. Returns whether the switch was applied.
 */
export function configureLinuxKeyring(
  app: LinuxKeyringApp,
  log: LinuxKeyringLog,
  environment: LinuxKeyringEnvironment = {},
): boolean {
  const platform = environment.platform ?? process.platform;
  if (platform !== "linux") return false;
  if (app.commandLine.hasSwitch(PASSWORD_STORE_SWITCH)) return false;

  const env = environment.env ?? process.env;
  const desktop = env.XDG_CURRENT_DESKTOP ?? "";
  if (hasKnownNativeDesktop(desktop)) return false;

  const execFile = environment.execFileSync ?? defaultExecFileSync;
  if (!probeSecretService(env, execFile)) return false;

  app.commandLine.appendSwitch(PASSWORD_STORE_SWITCH, GNOME_LIB_SECRET_STORE);
  log.info("[linux-keyring] detected org.freedesktop.secrets; using gnome-libsecret", {
    desktop: desktop.trim() || "(unset)",
  });
  return true;
}
