const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("savdoDesktop", {
  isDesktop: true,
  printSilent: (html, paperWidthMm, copies) =>
    ipcRenderer.invoke("savdo:print-silent", { html, paperWidthMm, copies }),
});
