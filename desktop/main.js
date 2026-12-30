const { app, BrowserWindow, ipcMain, session, shell, Menu } = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");

const PREFERRED_PORT = 47821;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

function getWebDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "webapp");
  }
  return path.join(__dirname, "..", "mobile-app", "dist");
}

function getIconPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "icon.png");
  }
  return path.join(__dirname, "..", "mobile-app", "public", "icons", "icon-512.png");
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      let rel = decodeURIComponent(cleanUrl).replace(/^\/+/, "");
      if (!rel) rel = "index.html";
      const filePath = path.resolve(rootDir, rel);
      const safePath = filePath.startsWith(path.resolve(rootDir)) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()
        ? filePath
        : path.join(rootDir, "index.html");
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(safePath).pipe(res);
    });

    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
      } else {
        reject(err);
      }
    });
    server.listen(PREFERRED_PORT, "127.0.0.1", () => resolve({ server, port: PREFERRED_PORT }));
  });
}

let mainWindow = null;
let staticServer = null;

// Bir vaqtda ikki nusxa ochilib IndexedDB/sinxronni buzmasligi uchun
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Kamera (shtrix-kod skaneri) ruxsatini avtomatik berish
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === "media" || permission === "clipboard-read" || permission === "clipboard-sanitized-write");
    });

    const webDir = getWebDir();
    const started = await startStaticServer(webDir);
    staticServer = started.server;

    // Windows'dagi barcha printerlar ro'yxatini olish
    ipcMain.handle("savdo:list-printers", async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return [];
      const list = await mainWindow.webContents.getPrintersAsync();
      return list.map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        isDefault: Boolean(p.isDefault),
      }));
    });

    // Savdo tugashi bilan tanlangan (yoki avtomatik Xprinter/POS) printerga so'ramasdan darhol chek chiqarish
    ipcMain.handle("savdo:print-silent", async (_event, payload) => {
      const { html, paperWidthMm = 80, deviceName = "" } = payload || {};
      if (!html) return { ok: false, error: "Chek matni bo'sh" };

      let targetDevice = String(deviceName || "").trim();
      if (!targetDevice && mainWindow && !mainWindow.isDestroyed()) {
        try {
          const printers = await mainWindow.webContents.getPrintersAsync();
          const thermal = printers.find((p) => /xprinter|xp-?58|xp-?80|pos-?58|pos-?80|rongta|zywell|thermal|receipt/i.test(p.name));
          if (thermal && paperWidthMm !== 210) {
            targetDevice = thermal.name;
          }
        } catch {}
      }

      return new Promise((resolve) => {
        const winWidth = paperWidthMm === 210 ? 794 : paperWidthMm === 80 ? 302 : 219;
        const printWin = new BrowserWindow({
          show: false,
          width: winWidth,
          height: 900,
          webPreferences: { contextIsolation: true, nodeIntegration: false },
        });
        const cleanup = () => {
          try {
            if (!printWin.isDestroyed()) printWin.close();
          } catch {}
        };
        printWin.webContents.once("did-finish-load", async () => {
          try {
            const opts = {
              silent: true,
              printBackground: true,
              copies: 1,
              margins: { marginType: "none" },
            };
            if (targetDevice) {
              opts.deviceName = targetDevice;
            }
            // 58mm / 80mm termoprinterlarda ortiqcha oq qog'oz chiqmasligi uchun aniq balandlikni o'lchaymiz
            if (paperWidthMm !== 210) {
              const heightPx = await printWin.webContents.executeJavaScript(
                "Math.ceil(Math.max(document.body.scrollHeight, document.documentElement.scrollHeight))"
              );
              // 1px (96dpi) ≈ 264.6 mikron + 12mm pastki qirqish zaxirasi
              const heightMicrons = Math.max(50000, Math.round(heightPx * 265) + 12000);
              opts.pageSize = {
                width: paperWidthMm * 1000,
                height: heightMicrons,
              };
            }
            printWin.webContents.print(opts, (success, failureReason) => {
              cleanup();
              resolve(
                success
                  ? { ok: true, printer: targetDevice || "default" }
                  : { ok: false, error: failureReason || "Printer javob bermadi" }
              );
            });
          } catch (err) {
            cleanup();
            resolve({ ok: false, error: err?.message || "Chop etishda xato" });
          }
        });
        printWin.webContents.once("did-fail-load", (_e, _c, desc) => {
          cleanup();
          resolve({ ok: false, error: desc || "Chek yuklanmadi" });
        });
        printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      });
    });

    Menu.setApplicationMenu(null);
    mainWindow = new BrowserWindow({
      title: "SavdoPOS — Savdo va Ombor",
      width: 1320,
      height: 860,
      minWidth: 960,
      minHeight: 640,
      backgroundColor: "#f3f6f6",
      icon: getIconPath(),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    mainWindow.maximize();

    // Telegram / WhatsApp / tashqi havolalarni tizim brauzerida ochish
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && !url.startsWith(`http://127.0.0.1:${started.port}`)) {
        shell.openExternal(url);
        return { action: "deny" };
      }
      return { action: "allow" };
    });

    await mainWindow.loadURL(`http://127.0.0.1:${started.port}/`);

    mainWindow.on("closed", () => {
      mainWindow = null;
    });
  });

  app.on("window-all-closed", () => {
    if (staticServer) staticServer.close();
    app.quit();
  });
}
