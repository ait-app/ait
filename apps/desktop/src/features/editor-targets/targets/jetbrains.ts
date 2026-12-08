import type { EditorTarget, EditorTargetRuntime } from "../target.js";

function jetBrainsTarget(input: {
  id: string;
  label: string;
  command: string;
  /** macOS bundle names without `.app`; the label when the product ships under one name. */
  macApplications?: readonly string[];
  iconFileName?: string;
}): EditorTarget {
  // The launcher inside the bundle takes the same arguments as the one on PATH.
  function commands(runtime: EditorTargetRuntime): string[] {
    const candidates = [input.command, `${input.command}64`];
    if (runtime.platform !== "darwin") return candidates;
    for (const application of input.macApplications ?? [input.label]) {
      const launcher = `Applications/${application}.app/Contents/MacOS/${input.command}`;
      candidates.push(`/${launcher}`);
      if (runtime.env.HOME) candidates.push(`${runtime.env.HOME}/${launcher}`);
    }
    return candidates;
  }

  return {
    id: input.id,
    async describe(runtime) {
      return {
        id: input.id,
        label: input.label,
        kind: "editor",
        icon: input.iconFileName
          ? await runtime.loadIcon(input.iconFileName)
          : { kind: "symbol", name: "terminal" },
      };
    },
    async isInstalled(runtime) {
      return runtime.resolveCommand(commands(runtime)) !== null;
    },
    async launch(launchInput, runtime) {
      const command = runtime.resolveCommand(commands(runtime));
      if (!command) throw new Error(`${input.label} is not installed`);
      if (!launchInput.filePath) {
        await runtime.spawnDetached({ command, args: [launchInput.workspacePath] });
        return;
      }
      const args: string[] = [];
      if (launchInput.line) args.push("--line", String(launchInput.line));
      if (launchInput.column) args.push("--column", String(launchInput.column));
      args.push(launchInput.workspacePath, launchInput.filePath);
      await runtime.spawnDetached({ command, args });
    },
  };
}

export const intellijIdeaTarget = jetBrainsTarget({
  id: "intellij-idea",
  label: "IntelliJ IDEA",
  command: "idea",
  macApplications: [
    "IntelliJ IDEA",
    "IntelliJ IDEA Ultimate",
    "IntelliJ IDEA CE",
    "IntelliJ IDEA Community Edition",
  ],
});
export const aquaTarget = jetBrainsTarget({ id: "aqua", label: "Aqua", command: "aqua" });
export const clionTarget = jetBrainsTarget({ id: "clion", label: "CLion", command: "clion" });
export const datagripTarget = jetBrainsTarget({
  id: "datagrip",
  label: "DataGrip",
  command: "datagrip",
});
export const dataspellTarget = jetBrainsTarget({
  id: "dataspell",
  label: "DataSpell",
  command: "dataspell",
});
export const golandTarget = jetBrainsTarget({ id: "goland", label: "GoLand", command: "goland" });
export const phpstormTarget = jetBrainsTarget({
  id: "phpstorm",
  label: "PhpStorm",
  command: "phpstorm",
});
export const pycharmTarget = jetBrainsTarget({
  id: "pycharm",
  label: "PyCharm",
  command: "pycharm",
  macApplications: [
    "PyCharm",
    "PyCharm Professional Edition",
    "PyCharm CE",
    "PyCharm Community Edition",
  ],
});
export const riderTarget = jetBrainsTarget({ id: "rider", label: "Rider", command: "rider" });
export const rubymineTarget = jetBrainsTarget({
  id: "rubymine",
  label: "RubyMine",
  command: "rubymine",
});
export const rustroverTarget = jetBrainsTarget({
  id: "rustrover",
  label: "RustRover",
  command: "rustrover",
});
export const webstormTarget = jetBrainsTarget({
  id: "webstorm",
  label: "WebStorm",
  command: "webstorm",
  iconFileName: "webstorm.png",
});
