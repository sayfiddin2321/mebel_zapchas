import { Capacitor, registerPlugin } from "@capacitor/core";
import { toAscii } from "./receipt";

export type PrinterMode = "BLUETOOTH" | "NETWORK" | "SYSTEM" | "RAWBT";

export interface PrinterConfig {
  mode: PrinterMode;
  paperWidth: 58 | 80;
  btAddress: string;
  btName: string;
  netHost: string;
  netPort: number;
  autoPrint: boolean;
  copies: 1 | 2;
}

export interface BluetoothPrinterDevice {
  name: string;
  address: string;
}

interface PosPrinterNativePlugin {
  listBluetoothPrinters(): Promise<{ devices: BluetoothPrinterDevice[] }>;
  printBluetooth(opts: { address: string; text: string; paperWidthMm: number; copies: number }): Promise<{ ok: boolean }>;
  printNetwork(opts: { host: string; port: number; text: string; paperWidthMm: number; copies: number }): Promise<{ ok: boolean }>;
  printSystem(opts: { html: string; jobName: string }): Promise<{ ok: boolean }>;
}

const PosPrinterNative = registerPlugin<PosPrinterNativePlugin>("PosPrinter");

const PRINTER_KEY = "mebelpos_printer_config_v1";

export const isNativeAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

export function getPrinterConfig(): PrinterConfig {
  const defaults: PrinterConfig = {
    mode: isNativeAndroid() ? "BLUETOOTH" : "SYSTEM",
    paperWidth: 58,
    btAddress: "",
    btName: "",
    netHost: "",
    netPort: 9100,
    autoPrint: false,
    copies: 1,
  };
  try {
    const raw = JSON.parse(localStorage.getItem(PRINTER_KEY) || "null");
    if (!raw || typeof raw !== "object") return defaults;
    return {
      mode: ["BLUETOOTH", "NETWORK", "SYSTEM", "RAWBT"].includes(raw.mode) ? raw.mode : defaults.mode,
      paperWidth: raw.paperWidth === 80 ? 80 : 58,
      btAddress: typeof raw.btAddress === "string" ? raw.btAddress : "",
      btName: typeof raw.btName === "string" ? raw.btName : "",
      netHost: typeof raw.netHost === "string" ? raw.netHost : "",
      netPort: Number(raw.netPort) > 0 ? Number(raw.netPort) : 9100,
      autoPrint: Boolean(raw.autoPrint),
      copies: raw.copies === 2 ? 2 : 1,
    };
  } catch {
    return defaults;
  }
}

export function savePrinterConfig(patch: Partial<PrinterConfig>): PrinterConfig {
  const next = { ...getPrinterConfig(), ...patch };
  localStorage.setItem(PRINTER_KEY, JSON.stringify(next));
  return next;
}

export function printerSummary(cfg = getPrinterConfig()): string {
  if (cfg.mode === "BLUETOOTH") {
    return cfg.btName ? `${cfg.btName} · ${cfg.paperWidth}mm` : `Bluetooth (${cfg.paperWidth}mm)`;
  }
  if (cfg.mode === "NETWORK") {
    return cfg.netHost ? `Wi-Fi ${cfg.netHost} · ${cfg.paperWidth}mm` : `Wi-Fi printer (${cfg.paperWidth}mm)`;
  }
  if (cfg.mode === "RAWBT") return `RawBT · ${cfg.paperWidth}mm`;
  return `Tizim printeri · ${cfg.paperWidth}mm`;
}

export async function listPairedBluetoothPrinters(): Promise<BluetoothPrinterDevice[]> {
  if (!isNativeAndroid()) {
    throw new Error("Bluetooth printer ro'yxati faqat Android ilovada (APK) ishlaydi");
  }
  const res = await PosPrinterNative.listBluetoothPrinters();
  return res.devices || [];
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildPrintableHtml(text: string, paperWidth: 58 | 80, copies: 1 | 2): string {
  const widthCss = paperWidth === 80 ? "76mm" : "54mm";
  const fontSize = paperWidth === 80 ? "11.5px" : "10.5px";
  const block = `<pre class="receipt">${escapeHtml(text)}</pre>`;
  const body = copies === 2 ? `${block}<div class="cut"></div>${block}` : block;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${paperWidth}mm auto; margin: 2mm; }
body { margin: 0; padding: 2mm; background: #fff; color: #000; }
.receipt { width: ${widthCss}; margin: 0 auto; font: ${fontSize}/1.35 'Courier New', Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
.cut { border-top: 1px dashed #666; margin: 8mm 0; page-break-before: always; }
</style></head><body>${body}</body></html>`;
}

function printHtmlInBrowser(html: string) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } finally {
      setTimeout(() => frame.remove(), 60_000);
    }
  }, 120);
}

/**
 * Tanlangan sozlama bo'yicha chekni chop etadi:
 * - Android APK: Bluetooth (ESC/POS rasm), Wi-Fi IP:9100, Tizim printeri yoki RawBT
 * - Windows Desktop / Web: tizim printeri (58mm/80mm formatda)
 */
export async function printReceiptText(text: string, jobName = "SavdoPOS Chek", override?: Partial<PrinterConfig>): Promise<void> {
  const cfg = { ...getPrinterConfig(), ...override };
  const native = isNativeAndroid();

  if (cfg.mode === "RAWBT") {
    const INIT = "\x1b@";
    const FEED_AND_CUT = "\n\n\n\x1dV\x42\x00";
    const chunk = INIT + toAscii(text) + FEED_AND_CUT;
    const repeated = cfg.copies === 2 ? chunk + chunk : chunk;
    window.location.href = `rawbt:base64,${btoa(repeated)}`;
    return;
  }

  if (cfg.mode === "BLUETOOTH") {
    if (!native) {
      // Brauzer / Desktopda Bluetooth tanlangan bo'lsa tizim printeriga yo'naltiramiz
      printHtmlInBrowser(buildPrintableHtml(text, cfg.paperWidth, cfg.copies));
      return;
    }
    if (!cfg.btAddress) {
      throw new Error("Bluetooth printer tanlanmagan. Avval Sozlamalar → Chek printeri bo'limidan printerni tanlang.");
    }
    await PosPrinterNative.printBluetooth({
      address: cfg.btAddress,
      text,
      paperWidthMm: cfg.paperWidth,
      copies: cfg.copies,
    });
    return;
  }

  if (cfg.mode === "NETWORK") {
    if (!native) {
      printHtmlInBrowser(buildPrintableHtml(text, cfg.paperWidth, cfg.copies));
      return;
    }
    if (!cfg.netHost.trim()) {
      throw new Error("Wi-Fi printer IP manzili kiritilmagan");
    }
    await PosPrinterNative.printNetwork({
      host: cfg.netHost.trim(),
      port: cfg.netPort || 9100,
      text,
      paperWidthMm: cfg.paperWidth,
      copies: cfg.copies,
    });
    return;
  }

  // SYSTEM mode (USB / Wi-Fi / PDF)
  const html = buildPrintableHtml(text, cfg.paperWidth, cfg.copies);
  if (native) {
    await PosPrinterNative.printSystem({ html, jobName });
  } else {
    printHtmlInBrowser(html);
  }
}

export function buildTestReceiptText(shopName: string, paperWidth: 58 | 80): string {
  const cols = paperWidth === 80 ? 44 : 32;
  const line = "-".repeat(cols);
  const center = (s: string) => " ".repeat(Math.max(0, Math.floor((cols - s.length) / 2))) + s;
  const now = new Date();
  const dt = `${String(now.getDate()).padStart(2, "0")}.${String(now.getMonth() + 1).padStart(2, "0")}.${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return [
    center(shopName || "SavdoPOS"),
    center("SINOV CHEKI / TEST"),
    line,
    `Sana: ${dt}`,
    `Qog'oz eni: ${paperWidth} mm`,
    line,
    "Mahsulot #1 (o'zbek/ўзбек)",
    " 2 dona x 15 000        30 000",
    "Mahsulot #2 (1 dona)",
    " 1 dona x 21 000        21 000",
    line,
    "JAMI:              51 000 so'm",
    line,
    center("Printer muvaffaqiyatli ulandi!"),
  ].join("\n");
}
