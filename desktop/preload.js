const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("savdoDesktop", {
  isDesktop: true,
  listPrinters: () => ipcRenderer.invoke("savdo:list-printers"),
  printSilent: (html, paperWidthMm, deviceName) =>
    ipcRenderer.invoke("savdo:print-silent", { html, paperWidthMm, deviceName }),
});
