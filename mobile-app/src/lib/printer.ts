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

/** Yorliq/sennik kabi tayyor HTML. Android WebView'da window.print() ishlamaydi, shuning uchun tizim printeri orqali. */
export async function printHtml(html: string, paperWidth: number, jobName: string): Promise<void> {
  if (isElectronDesktop() && window.savdoDesktop && paperWidth === 80) {
    const res = await window.savdoDesktop.printSilent(html, 80, getPrinterConfig().desktopPrinter);
    if (!res.ok) throw new Error(res.error || "Printerga yuborib bo'lmadi");
    return;
  }
  if (isNativeAndroid()) {
    await PosPrinterNative.printSystem({ html, jobName });
    return;
  }
  printHtmlInBrowser(html);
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

export interface ZReportPrintPayload {
  shopName: string;
  startDate: string;
  endDate: string;
  salesCount: number;
  netSales: number;
  salesCash: number;
  salesCard: number;
  nasiyaIssued: number;
  nasiyaCollected: number;
  returnsTotal: number;
  expensesTotal: number;
  salariesTotal: number;
  stockInTotal: number;
  stockInPaid: number;
  stockInDebt: number;
  supplierPaymentsTotal: number;
  cashInTotal: number;
  cashOutTotal: number;
  netProfit: number;
  cashboxCash: number;
  cashboxCard: number;
  cashboxTotal: number;
  stockCost: number;
  stockSell: number;
  stockProductsCount: number;
  customerDebt: number;
  supplierDebt: number;
}

function fmtNum(v: number): string {
  return Math.round(Number(v || 0)).toLocaleString("ru-RU");
}

export function buildZReportText(r: ZReportPrintPayload, paperWidth: PaperWidth): string {
  const cols = paperWidth >= 80 ? 44 : 32;
  const line = "-".repeat(cols);
  const dbl = "=".repeat(cols);
  const center = (s: string) => " ".repeat(Math.max(0, Math.floor((cols - s.length) / 2))) + s;
  const kv = (k: string, v: string) => {
    const gap = Math.max(1, cols - k.length - v.length);
    return `${k}${" ".repeat(gap)}${v}`;
  };
  const now = new Date();
  const dt = `${String(now.getDate()).padStart(2, "0")}.${String(now.getMonth() + 1).padStart(2, "0")}.${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const periodLabel = r.startDate === r.endDate ? r.startDate : `${r.startDate} .. ${r.endDate}`;

  return [
    center((r.shopName || "SAVDOPOS").toUpperCase()),
    center("Z-HISOBOT (KASSA VA OMBOR)"),
    dbl,
    kv("Davr:", periodLabel),
    kv("Chop etildi:", dt),
    line,
    "1. SAVDO VA TUSHUM",
    kv(`Savdolar (${r.salesCount} chek):`, fmtNum(r.netSales)),
    kv("  Naqd savdo:", fmtNum(r.salesCash)),
    kv("  Karta savdo:", fmtNum(r.salesCard)),
    kv("  Nasiyaga berildi:", fmtNum(r.nasiyaIssued)),
    kv("  Nasiyadan yig'ildi:", fmtNum(r.nasiyaCollected)),
    kv("  Qaytarishlar:", fmtNum(r.returnsTotal)),
    kv("SOF FOYDA:", fmtNum(r.netProfit)),
    line,
    "2. ISHLATILGAN PULLAR (CHIQIM)",
    kv("Xarajatlar:", fmtNum(r.expensesTotal)),
    kv("Oylik / Avans:", fmtNum(r.salariesTotal)),
    kv("Kirim to'lovlari:", fmtNum(r.stockInPaid)),
    kv("Ta'minotchiga to'lov:", fmtNum(r.supplierPaymentsTotal)),
    kv("Jami kirim pul:", `+${fmtNum(r.cashInTotal)}`),
    kv("Jami chiqim pul:", `-${fmtNum(r.cashOutTotal)}`),
    line,
    "3. KELGAN TOVARLAR (KIRIM)",
    kv("Kelgan tovar jami:", fmtNum(r.stockInTotal)),
    kv("  To'langan pul:", fmtNum(r.stockInPaid)),
    kv("  Qarz bo'lib qoldi:", fmtNum(r.stockInDebt)),
    line,
    "4. KASSA VA OMBOR HOLATI",
    kv("Kassada NAQD:", fmtNum(r.cashboxCash)),
    kv("Kassada KARTA:", fmtNum(r.cashboxCard)),
    kv("JAMI KASSA:", fmtNum(r.cashboxTotal)),
    kv(`Ombor (${r.stockProductsCount} xil, kelish):`, fmtNum(r.stockCost)),
    kv("Ombor (sotish narxi):", fmtNum(r.stockSell)),
    line,
    "5. QARZLAR BALANSI",
    kv("Mijozlar qarzi:", fmtNum(r.customerDebt)),
    kv("Bizning qarzimiz:", fmtNum(r.supplierDebt)),
    dbl,
    center("SavdoPOS - Aniq hisob!"),
  ].join("\n");
}

export function buildZReportHtml(r: ZReportPrintPayload, paperWidth: PaperWidth): string {
  const is58 = paperWidth <= 58;
  const widthCss = paperWidth === 210 ? "180mm" : is58 ? "52mm" : "74mm";
  const periodLabel = r.startDate === r.endDate ? r.startDate : `${r.startDate} — ${r.endDate}`;
  const now = new Date();
  const dt = `${String(now.getDate()).padStart(2, "0")}.${String(now.getMonth() + 1).padStart(2, "0")}.${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const row = (k: string, v: string, bold = false) =>
    `<div class="r${bold ? " b" : ""}"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${paperWidth === 210 ? "A4 portrait" : `${paperWidth}mm auto`}; margin: 0; }
* { box-sizing: border-box; color: #000 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; padding: 2mm 1.5mm; background: #fff; font-family: Arial, 'Segoe UI', sans-serif; }
.wrap { width: ${widthCss}; margin: 0 auto; font-size: ${is58 ? "11px" : "12.5px"}; line-height: 1.35; font-weight: 700; }
.c { text-align: center; }
.title { font-size: ${is58 ? "14px" : "16px"}; font-weight: 900; letter-spacing: 0.3px; }
.sub { font-size: ${is58 ? "11px" : "12px"}; font-weight: 800; margin-top: 2px; }
.sec { font-size: ${is58 ? "11px" : "12px"}; font-weight: 900; margin-top: 6px; padding-bottom: 2px; border-bottom: 1.5px solid #000; }
.hr { border-top: 1.5px dashed #000; margin: 5px 0; }
.dbl { border-top: 2.5px solid #000; margin: 6px 0; }
.r { display: flex; justify-content: space-between; gap: 6px; padding: 1.5px 0; }
.r.b { font-weight: 900; font-size: ${is58 ? "12px" : "13.5px"}; padding-top: 3px; }
</style></head><body><div class="wrap">
  <div class="c title">${escapeHtml((r.shopName || "SAVDOPOS").toUpperCase())}</div>
  <div class="c sub">Z-HISOBOT · ${escapeHtml(periodLabel)}</div>
  <div class="c" style="font-size:10.5px;margin-top:2px;">Chop etildi: ${escapeHtml(dt)}</div>
  <div class="dbl"></div>

  <div class="sec">1. SAVDO VA FOYDA</div>
  ${row(`Savdolar (${r.salesCount} chek)`, `${fmtNum(r.netSales)} so'm`, true)}
  ${row("Naqd savdo", fmtNum(r.salesCash))}
  ${row("Karta savdo", fmtNum(r.salesCard))}
  ${row("Nasiyaga berildi", fmtNum(r.nasiyaIssued))}
  ${row("Nasiyadan yig'ildi", fmtNum(r.nasiyaCollected))}
  ${row("Qaytarishlar", fmtNum(r.returnsTotal))}
  ${row("SOF FOYDA", `${fmtNum(r.netProfit)} so'm`, true)}

  <div class="sec">2. ISHLATILGAN PULLAR</div>
  ${row("Xarajatlar", fmtNum(r.expensesTotal))}
  ${row("Ishchilar oylik/avans", fmtNum(r.salariesTotal))}
  ${row("Kirim to'lovlari", fmtNum(r.stockInPaid))}
  ${row("Ta'minotchiga to'lov", fmtNum(r.supplierPaymentsTotal))}
  ${row("Jami kirdi / chiqdi", `+${fmtNum(r.cashInTotal)} / -${fmtNum(r.cashOutTotal)}`)}

  <div class="sec">3. KELGAN TOVARLAR (KIRIM)</div>
  ${row("Kelgan tovar summasi", fmtNum(r.stockInTotal), true)}
  ${row("To'langan pul", fmtNum(r.stockInPaid))}
  ${row("Qarz qolgan", fmtNum(r.stockInDebt))}

  <div class="sec">4. KASSA VA OMBOR QOLDIG'I</div>
  ${row("Kassa NAQD", fmtNum(r.cashboxCash))}
  ${row("Kassa KARTA", fmtNum(r.cashboxCard))}
  ${row("JAMI KASSA", `${fmtNum(r.cashboxTotal)} so'm`, true)}
  ${row(`Ombor (${r.stockProductsCount} xil, kelish)`, `${fmtNum(r.stockCost)} so'm`)}
  ${row("Ombor (sotish narxida)", `${fmtNum(r.stockSell)} so'm`)}

  <div class="sec">5. QARZLAR</div>
  ${row("Mijozlar qarzi (bergan)", `${fmtNum(r.customerDebt)} so'm`)}
  ${row("Bizning qarz (olgan)", `${fmtNum(r.supplierDebt)} so'm`)}

  <div class="dbl"></div>
  <div class="c" style="font-size:10.5px;">SavdoPOS · Aniq kassa va ombor hisoboti</div>
</div></body></html>`;
}

export async function printZReport(report: ZReportPrintPayload, override?: Partial<PrinterConfig>) {
  const cfg = { ...getPrinterConfig(), ...override, copies: 1 as const };
  return printDocument({
    text: buildZReportText(report, cfg.paperWidth),
    html: buildZReportHtml(report, cfg.paperWidth),
    jobName: `Z-Hisobot ${report.startDate}`,
    override: { ...override, copies: 1 },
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
