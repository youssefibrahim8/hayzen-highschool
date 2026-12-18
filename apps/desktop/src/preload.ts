import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { DesktopUpdateState, HayzenDesktopBridge } from "@hayzen/contracts";

/** Same as NOTIFICATION_ROUTE_PATTERN in @hayzen/contracts, inlined to keep zod out of the preload. */
const NOTIFICATION_ROUTE =
  /^\/(?:today|calendar|inbox|settings|courses(?:\/[A-Za-z0-9_.:%-]{1,200})?)$/;

const bridge: HayzenDesktopBridge = {
  browser: (command) => ipcRenderer.invoke("hayzen:browser", command),
  onBrowser: (listener) => {
    const handler = (_evt: IpcRendererEvent, state: Parameters<typeof listener>[0]) =>
      listener(state);
    ipcRenderer.on("hayzen:browserState", handler);
    return () => {
      ipcRenderer.removeListener("hayzen:browserState", handler);
    };
  },
  bootstrap: () => ipcRenderer.invoke("hayzen:bootstrap"),
  openBrightspace: (universityId) => ipcRenderer.invoke("hayzen:openBrightspace", universityId),
  openExternal: (url) => ipcRenderer.invoke("hayzen:openExternal", url),
  showDataFolder: () => ipcRenderer.invoke("hayzen:showDataFolder"),
  getMemoryUsage: () => ipcRenderer.invoke("hayzen:getMemoryUsage"),
  setTitleBarTheme: (dark) => ipcRenderer.invoke("hayzen:setTitleBarTheme", dark),
  getUpdateState: () => ipcRenderer.invoke("hayzen:getUpdateState"),
  checkForUpdate: () => ipcRenderer.invoke("hayzen:checkForUpdate"),
  downloadUpdate: () => ipcRenderer.invoke("hayzen:downloadUpdate"),
  installUpdate: () => ipcRenderer.invoke("hayzen:installUpdate"),
  setUpdateChannel: (channel) => ipcRenderer.invoke("hayzen:setUpdateChannel", channel),
  onUpdateState: (listener) => {
    // Wrap so the renderer never receives the IpcRendererEvent (and its sender handle).
    const handler = (_evt: IpcRendererEvent, state: DesktopUpdateState) => listener(state);
    ipcRenderer.on("hayzen:updateState", handler);
    return () => {
      ipcRenderer.removeListener("hayzen:updateState", handler);
    };
  },
  onNavigate: (listener) => {
    const handler = (_evt: IpcRendererEvent, route: unknown) => {
      if (typeof route === "string" && NOTIFICATION_ROUTE.test(route)) listener(route);
    };
    ipcRenderer.on("hayzen:navigate", handler);
    return () => {
      ipcRenderer.removeListener("hayzen:navigate", handler);
    };
  },
};

contextBridge.exposeInMainWorld("hayzen", bridge);
