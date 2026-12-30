import { Capacitor, registerPlugin } from "@capacitor/core";
import type { LocalDebt, LocalQuote, LocalSale } from "./db";
import {
  buildQuoteReceiptHtml,
  buildReceiptHtml,
  buildTestReceiptHtml,
  quoteReceiptText,
  receiptNumber,
  receiptText,
  toAscii,
  type PaperWidth,
} from "./receipt";

export type PrinterMode = "BLUETOOTH" | "NETWORK" | "SYSTEM" | "RAWBT";

export interface PrinterConfig {
  mode: PrinterMode;
  paperWidth: PaperWidth;
  btAddress: string;
  btName: string;
  desktopPrinter: string;
  netHost: string;
  netPort: number;
  autoPrint: boolean;
  copies: 1 | 2;
}

export interface DesktopPrinterDevice {
  name: string;
  displayName: string;
  isDefault: boolean;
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

interface SavdoDesktopBridge {
  isDesktop: boolean;
  listPrinters(): Promise<DesktopPrinterDevice[]>;
  printSilent(html: string, paperWidthMm: number, deviceName?: string): Promise<{ ok: boolean; printer?: string; error?: string }>;
}

declare global {
  interface Window {
    savdoDesktop?: SavdoDesktopBridge;
  }
}

const PosPrinterNative = registerPlugin<PosPrinterNativePlugin>("PosPrinter");

const PRINTER_KEY = "mebelpos_printer_config_v2";
const LEGACY_PRINTER_KEY = "mebelpos_printer_config_v1";

export const isNativeAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
export const isElectronDesktop = () => typeof window !== "undefined" && Boolean(window.savdoDesktop?.isDesktop);

export function getPrinterConfig(): PrinterConfig {
  const defaults: PrinterConfig = {
    mode: isNativeAndroid() ? "BLUETOOTH" : "SYSTEM",
    paperWidth: isNativeAndroid() ? 58 : 80,
    btAddress: "",
    btName: "",
    desktopPrinter: "",
    netHost: "",
    netPort: 9100,
    autoPrint: true, // Savdo tugashi bilan darhol chek chiqarish
    copies: 1,
  };
  try {
    const raw = JSON.parse(localStorage.getItem(PRINTER_KEY) || localStorage.getItem(LEGACY_PRINTER_KEY) || "null");
    if (!raw || typeof raw !== "object") return defaults;
    const isV2 = Boolean(localStorage.getItem(PRINTER_KEY));
    return {
      mode: ["BLUETOOTH", "NETWORK", "SYSTEM", "RAWBT"].includes(raw.mode) ? raw.mode : defaults.mode,
      paperWidth: raw.paperWidth === 210 ? 210 : raw.paperWidth === 80 ? 80 : 58,
      btAddress: typeof raw.btAddress === "string" ? raw.btAddress : "",
      btName: typeof raw.btName === "string" ? raw.btName : "",
      desktopPrinter: typeof raw.desktopPrinter === "string" ? raw.desktopPrinter : "",
      netHost: typeof raw.netHost === "string" ? raw.netHost : "",
      netPort: Number(raw.netPort) > 0 ? Number(raw.netPort) : 9100,
      autoPrint: isV2 ? Boolean(raw.autoPrint) : true,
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

export const paperLabel = (w: PaperWidth) => (w === 210 ? "A4" : `${w}mm`);

export function printerSummary(cfg = getPrinterConfig()): string {
  const w = paperLabel(cfg.paperWidth);
  if (cfg.mode === "BLUETOOTH") {
    return cfg.btName ? `${cfg.btName} · ${w}` : `Bluetooth (${w})`;
  }
  if (cfg.mode === "NETWORK") {
    return cfg.netHost ? `Wi-Fi ${cfg.netHost} · ${w}` : `Wi-Fi printer (${w})`;
  }
  if (cfg.mode === "RAWBT") return `RawBT · ${w}`;
  if (isElectronDesktop()) return `${cfg.desktopPrinter || "Avto-printer"} · ${w}`;
  return `Tizim printeri · ${w}`;
}

export async function listDesktopPrinters(): Promise<DesktopPrinterDevice[]> {
  if (!isElectronDesktop() || !window.savdoDesktop?.listPrinters) return [];
  return window.savdoDesktop.listPrinters();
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

function buildFallbackHtml(text: string, paperWidth: PaperWidth, copies: 1 | 2): string {
  const widthCss = paperWidth === 210 ? "180mm" : paperWidth === 80 ? "74mm" : "53mm";
  const fontSize = paperWidth === 210 ? "14px" : paperWidth === 80 ? "13.5px" : "12px";
  const block = `<pre class="receipt">${escapeHtml(text)}</pre>`;
  const body = copies === 2 ? `${block}<div class="cut"></div>${block}` : block;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${paperWidth === 210 ? "A4 portrait" : `${paperWidth}mm auto`}; margin: 2mm; }
body { margin: 0; padding: 2mm; background: #fff; color: #000; }
.receipt { width: ${widthCss}; margin: 0 auto; font: 700 ${fontSize}/1.35 'Courier New', Consolas, monospace; color: #000; white-space: pre-wrap; word-break: break-word; }
.cut { border-top: 2px dashed #000; margin: 8mm 0; page-break-before: always; }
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
  }, 140);
}

/**
 * Chekni tanlangan printerga yuboradi:
 * - Windows Desktop (.exe): so'ramasdan to'g'ridan-to'g'ri standart printerdan chiqaradi!
 * - Android APK: Bluetooth (ESC/POS to'q rasm), Wi-Fi IP:9100, Tizim printeri yoki RawBT.
 * - Brauzer (Web): to'q qora qalin shriftli HTML chekni chop etish oynasida ochadi.
 */
export async function printDocument(opts: {
  text: string;
  html?: string;
  jobName?: string;
  override?: Partial<PrinterConfig>;
}): Promise<"silent" | "dialog"> {
  const cfg = { ...getPrinterConfig(), ...opts.override };
  const native = isNativeAndroid();
  const html = opts.html || buildFallbackHtml(opts.text, cfg.paperWidth, cfg.copies);
  const thermalWidth = cfg.paperWidth === 210 ? 80 : cfg.paperWidth;

  if (cfg.mode === "RAWBT") {
    const INIT = "\x1b@";
    const FEED_AND_CUT = "\n\n\n\x1dV\x42\x00";
    const chunk = INIT + toAscii(opts.text) + FEED_AND_CUT;
    const repeated = cfg.copies === 2 ? chunk + chunk : chunk;
    window.location.href = `rawbt:base64,${btoa(repeated)}`;
    return "silent";
  }

  if (cfg.mode === "BLUETOOTH" && native) {
    if (!cfg.btAddress) {
      throw new Error("Bluetooth printer tanlanmagan. Sozlamalar → Chek printeri bo'limidan printerni tanlang.");
    }
    await PosPrinterNative.printBluetooth({
      address: cfg.btAddress,
      text: opts.text,
      paperWidthMm: thermalWidth,
      copies: cfg.copies,
    });
    return "silent";
  }

  if (cfg.mode === "NETWORK" && native) {
    if (!cfg.netHost.trim()) {
      throw new Error("Wi-Fi printer IP manzili kiritilmagan");
    }
    await PosPrinterNative.printNetwork({
      host: cfg.netHost.trim(),
      port: cfg.netPort || 9100,
      text: opts.text,
      paperWidthMm: thermalWidth,
      copies: cfg.copies,
    });
    return "silent";
  }

  // Windows Desktop (Electron): so'ramasdan darhol tanlangan (yoki Xprinter) printerdan chiqaradi!
  if (isElectronDesktop() && window.savdoDesktop) {
    const res = await window.savdoDesktop.printSilent(html, cfg.paperWidth, cfg.desktopPrinter);
    if (!res.ok) throw new Error(res.error || "Printerga yuborib bo'lmadi");
    return "silent";
  }

  if (native) {
    await PosPrinterNative.printSystem({ html, jobName: opts.jobName || "SavdoPOS Chek" });
    return "dialog";
  }

  printHtmlInBrowser(html);
  return "dialog";
}

export async function printSaleReceipt(sale: LocalSale, debt?: LocalDebt | null, override?: Partial<PrinterConfig>) {
  const cfg = { ...getPrinterConfig(), ...override };
  return printDocument({
    text: receiptText(sale, debt, cfg.paperWidth),
    html: buildReceiptHtml(sale, debt, cfg.paperWidth, cfg.copies),
    jobName: `Chek #${receiptNumber(sale)}`,
    override,
  });
}

export async function printQuoteReceipt(quote: LocalQuote, override?: Partial<PrinterConfig>) {
  const cfg = { ...getPrinterConfig(), ...override };
  return printDocument({
    text: quoteReceiptText(quote, cfg.paperWidth),
    html: buildQuoteReceiptHtml(quote, cfg.paperWidth, cfg.copies),
    jobName: `Smeta #${quote.id ?? quote.client_uuid.slice(0, 6)}`,
    override,
  });
}

export async function printTestReceipt(shopName: string, override?: Partial<PrinterConfig>) {
  const cfg = { ...getPrinterConfig(), ...override };
  return printDocument({
    text: buildTestReceiptText(shopName, cfg.paperWidth),
    html: buildTestReceiptHtml(shopName, cfg.paperWidth, cfg.copies),
    jobName: "SavdoPOS Sinov Cheki",
    override,
  });
}

export function buildTestReceiptText(shopName: string, paperWidth: PaperWidth): string {
  const cols = paperWidth >= 80 ? 44 : 32;
  const line = "-".repeat(cols);
  const dbl = "=".repeat(cols);
  const center = (s: string) => " ".repeat(Math.max(0, Math.floor((cols - s.length) / 2))) + s;
  const now = new Date();
  const dt = `${String(now.getDate()).padStart(2, "0")}.${String(now.getMonth() + 1).padStart(2, "0")}.${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return [
    center((shopName || "SavdoPOS").toUpperCase()),
    center("SINOV CHEKI / TEST"),
    dbl,
    `Sana: ${dt}`,
    `Qog'oz: ${paperLabel(paperWidth)}`,
    line,
    "Mahsulot #1 (o'zbek/ўзбек)",
    " 2 dona x 15 000        30 000",
    "Mahsulot #2 (1 dona)",
    " 1 dona x 21 000        21 000",
    dbl,
    "JAMI               51 000 so'm",
    dbl,
    center("Printer muvaffaqiyatli ulandi!"),
  ].join("\n");
}
