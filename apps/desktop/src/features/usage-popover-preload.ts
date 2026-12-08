import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("aitQuota", {
  snapshot: () => ipcRenderer.invoke("ait:quota:snapshot"),
  resize: (height: number) => ipcRenderer.invoke("ait:quota:resize", height),
  action: (action: string, value?: string) => ipcRenderer.invoke("ait:quota:action", action, value),
  onChange: (listener: () => void) => {
    ipcRenderer.on("ait:quota:changed", listener);
    return () => ipcRenderer.removeListener("ait:quota:changed", listener);
  },
});
