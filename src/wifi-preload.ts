import { contextBridge, ipcRenderer } from "electron";

/** Cau noi cua cua so Cong cu > Lay ma Wi-Fi cham cong (ui/wifi.html). Khong gan vao trang erpgence. */
contextBridge.exposeInMainWorld("genceWifi", {
  quet: () => ipcRenderer.invoke("wifi:quet"),
  danhMuc: () => ipcRenderer.invoke("wifi:danh-muc"),
  them: (ds: { bssid: string; ten?: string }[]) => ipcRenderer.invoke("wifi:them", ds),
  chep: (chu: string) => ipcRenderer.send("wifi:chep", chu),
  moViTri: () => ipcRenderer.send("wifi:mo-vi-tri"),
});
