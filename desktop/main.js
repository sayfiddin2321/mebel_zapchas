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

    // Savdo tugashi bilan standart Windows printeriga so'ramasdan to'g'ridan-to'g'ri chek chiqarish
    ipcMain.handle("savdo:print-silent", async (_event, payload) => {
      const { html } = payload || {};
      if (!html) return { ok: false, error: "Chek matni bo'sh" };
      return new Promise((resolve) => {
        const printWin = new BrowserWindow({
          show: false,
          width: 800,
          height: 1000,
          webPreferences: { contextIsolation: true, nodeIntegration: false },
        });
        const cleanup = () => {
          try {
            if (!printWin.isDestroyed()) printWin.close();
          } catch {}
        };
        printWin.webContents.once("did-finish-load", () => {
          printWin.webContents.print(
            {
              silent: true,
              printBackground: true,
              copies: 1,
            },
            (success, failureReason) => {
              cleanup();
              resolve(success ? { ok: true } : { ok: false, error: failureReason || "Printer javob bermadi" });
            }
          );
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
