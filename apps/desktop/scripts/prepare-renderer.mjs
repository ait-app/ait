import { cpSync, existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const exported = fileURLToPath(new URL("../../mobile/dist", import.meta.url));

export function stageRenderer({ source, directory }) {
  if (!existsSync(path.join(source, "index.html"))) {
    throw new Error(`No exported desktop UI in ${source}`);
  }
  rmSync(directory, { recursive: true, force: true });
  cpSync(source, directory, { recursive: true });
}

// The export does not depend on the target platform, so the release workflow builds it once and
// passes it here. The Electron main process still needs the SDK compiled; the release workflow
// installs only what that needs (`npm run ci:desktop-packaging`).
export function prepareRenderer(runRootScript) {
  const prebuilt = process.env.AIT_DESKTOP_UI_DIST;
  if (!prebuilt) {
    runRootScript("build:desktop-assets");
    return;
  }
  runRootScript("build:sdk");
  stageRenderer({ source: path.resolve(prebuilt), directory: exported });
  console.log(`Staged desktop UI: ${prebuilt}`);
}
