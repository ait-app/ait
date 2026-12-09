import { shell } from "electron";
import { createExternalUrlOpener } from "./opener.js";

/**
 * The only main-process path to the system URL handler. Every caller shares the
 * opener allowlist, so no entry point can widen which schemes leave the app.
 */
export const openExternalUrl = createExternalUrlOpener({
  open: (url) => shell.openExternal(url),
});
