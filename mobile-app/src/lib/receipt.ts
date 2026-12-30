import type { LocalDebt, LocalQuote, LocalSale } from "./db";
import { getShopMeta } from "./sync";
import { localDateTime } from "./util";

const money = (n: number) => Math.round(n).toLocaleString("ru-RU").replace(/\s/g, " ");

export const receiptNumber = (sale: LocalSale) => (sale.id ? String(sale.id) : sale.client_uuid.slice(0, 8).toUpperCase());

function row(left: string, right: string, width: number): string {
  const space = width - left.length - right.length;
  return space > 0 ? left + " ".repeat(space) + right : `${left}\n${right.padStart(width)}`;
}

const center = (text: string, width: number) => " ".repeat(Math.max(0, Math.floor((width - text.length) / 2))) + text;

const wrap = (text: string, width: number) => text.match(new RegExp(`.{1,${width}}(\\s|$)`, "g"))?.map((l) => l.trim()) ?? [text];

export function receiptText(sale: LocalSale, debt?: LocalDebt | null, paperWidthMm: 58 | 80 = 58): string {
  const width = paperWidthMm === 80 ? 44 : 32;
  const shop = getShopMeta();
  const net = sale.total_amount - sale.discount_amount;
  const line = "-".repeat(width);
  const out = [center(shop?.name || "MebelPOS", width)];
  if (shop?.address) out.push(...wrap(shop.address, width).map((l) => center(l, width)));
  if (shop?.phone) out.push(center(shop.phone, width));
  out.push(line, row(`Chek: #${receiptNumber(sale)}`, localDateTime(sale.sold_at), width));
  if (sale.sold_by_name) out.push(`Sotuvchi: ${sale.sold_by_name}`);
  if (sale.customer_name && sale.customer_name !== "Naqd mijoz") {
    out.push(`Mijoz: ${sale.customer_name}${sale.customer_phone ? ` (${sale.customer_phone})` : ""}`);
  } else if (sale.customer_phone) {
    out.push(`Mijoz: ${sale.customer_name}`);
  }
  out.push(line);
  for (const item of sale.items) {
    out.push(item.name, row(` ${item.quantity} ${item.unit} x ${money(item.unit_price)}`, money(item.subtotal), width));
  }
  out.push(line);
  if (sale.discount_amount > 0) out.push(row("Summa", money(sale.total_amount), width), row("Chegirma", `-${money(sale.discount_amount)}`, width));
  out.push(row("JAMI", `${money(net)} so'm`, width));
  if (sale.paid_cash > 0) out.push(row("Naqd", money(sale.paid_cash), width));
  if (sale.paid_card > 0) out.push(row("Karta", money(sale.paid_card), width));
  if (sale.debt_amount > 0) out.push(row("Nasiya", money(sale.debt_amount), width));
  if (sale.returned_amount > 0) out.push(row("Qaytarilgan", `-${money(sale.returned_amount)}`, width));
  if (debt && sale.debt_amount > 0) {
    out.push(line, center("NASIYA MA'LUMOTI", width), `Tel: ${debt.customer_phone}`);
    if (debt.customer_address) out.push(...wrap(`Manzil: ${debt.customer_address}`, width));
    out.push(row("Qaytarish sanasi", debt.due_date.split("-").reverse().join("."), width), "", `Imzo: ${"_".repeat(Math.max(12, width - 6))}`);
  }
  out.push(line);
  if (shop?.receipt_footer) out.push(...wrap(shop.receipt_footer, width).map((l) => center(l, width)));
  // Bu savdo cheki, fiskal (soliq) cheki emas
  return out.join("\n");
}

export function printInBrowser(sale: LocalSale, debt?: LocalDebt | null, paperWidthMm: 58 | 80 = 58) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const style = doc.createElement("style");
  style.textContent = `@page{size:${paperWidthMm}mm auto;margin:2mm}body{margin:0}pre{font:11.5px/1.35 'Courier New',monospace;white-space:pre-wrap}`;
  const pre = doc.createElement("pre");
  pre.textContent = receiptText(sale, debt, paperWidthMm);
  doc.head.appendChild(style);
  doc.body.appendChild(pre);
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 60_000);
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "x", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "'", ы: "i", ь: "", э: "e", ю: "yu",
  я: "ya", ў: "o'", қ: "q", ғ: "g'", ҳ: "h",
};

/** Termoprinterlar RawBT rejimida kirill va maxsus belgilarda adashadi, shuning uchun ASCII ga o'giramiz. */
export function toAscii(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const mapped = CYRILLIC[ch.toLowerCase()];
      if (mapped === undefined) return ch;
      return ch === ch.toLowerCase() ? mapped : mapped.charAt(0).toUpperCase() + mapped.slice(1);
    })
    .join("")
    .replace(/[ʻʼ‘’`]/g, "'")
    .replace(/[^\x20-\x7e\n]/g, "?");
}

/** Android'dagi RawBT ilovasi orqali Bluetooth/USB termoprinterga yuboradi. */
export function printViaRawBT(sale: LocalSale, debt?: LocalDebt | null, paperWidthMm: 58 | 80 = 58) {
  const INIT = "\x1b@";
  const FEED_AND_CUT = "\n\n\n\x1dV\x42\x00";
  window.location.href = `rawbt:base64,${btoa(INIT + toAscii(receiptText(sale, debt, paperWidthMm)) + FEED_AND_CUT)}`;
}

/** Smeta / Zakaz (Bron) termoprinter matni */
export function quoteReceiptText(quote: LocalQuote, paperWidthMm: 58 | 80 = 58): string {
  const width = paperWidthMm === 80 ? 44 : 32;
  const shop = getShopMeta();
  const net = Math.max(0, quote.total_amount - quote.discount_amount);
  const line = "-".repeat(width);
  const out = [
    center(shop?.name || "MebelPOS", width),
    center(quote.is_reserved ? "ZAKAZ (BRON)" : "SMETA / HISOB", width),
  ];
  if (shop?.phone) out.push(center(shop.phone, width));
  out.push(line, row(`Hujjat: #${quote.id ?? quote.client_uuid.slice(0, 6).toUpperCase()}`, quote.valid_until || "", width));
  if (quote.customer_name) out.push(`Mijoz: ${quote.customer_name}${quote.customer_phone ? ` (${quote.customer_phone})` : ""}`);
  out.push(line);
  for (const it of quote.items) {
    const loc = it.warehouse_location ? ` [${it.warehouse_location}]` : "";
    out.push(`${it.product_name}${loc}`, row(` ${it.quantity} ${it.unit_name} x ${money(it.unit_price)}`, money(it.subtotal), width));
  }
  out.push(line);
  if (quote.discount_amount > 0) out.push(row("Summa", money(quote.total_amount), width), row("Chegirma", `-${money(quote.discount_amount)}`, width));
  out.push(row("JAMI", `${money(net)} so'm`, width));
  if (quote.note) out.push(...wrap(`Izoh: ${quote.note}`, width));
  out.push(line);
  if (shop?.receipt_footer) out.push(...wrap(shop.receipt_footer, width).map((l) => center(l, width)));
  return out.join("\n");
}

/** Smeta / Zakaz (Bron) matni — Telegram va WhatsApp uchun chiroyli formatda */
export function quoteText(quote: LocalQuote): string {
  const shop = getShopMeta();
  const net = Math.max(0, quote.total_amount - quote.discount_amount);
  const usdRate = Number(shop?.usd_rate || 0);
  const lines: string[] = [
    `📋 ${quote.is_reserved ? "ZAKAZ (BRON)" : "SMETA / HISOB-KITOB"} #${quote.id ?? quote.client_uuid.slice(0, 6).toUpperCase()}`,
    `🏪 ${shop?.name || "MebelPOS"}`,
  ];
  if (shop?.phone) lines.push(`📞 ${shop.phone}`);
  if (shop?.address) lines.push(`📍 ${shop.address}`);
  lines.push("--------------------------------");
  if (quote.customer_name) lines.push(`👤 Mijoz: ${quote.customer_name}${quote.customer_phone ? ` (${quote.customer_phone})` : ""}`);
  if (quote.valid_until) lines.push(`📅 Amal qilish muddati: ${quote.valid_until.split("-").reverse().join(".")}`);
  lines.push("--------------------------------");
  quote.items.forEach((it, idx) => {
    const loc = it.warehouse_location ? ` [${it.warehouse_location}]` : "";
    lines.push(`${idx + 1}. ${it.product_name}${loc}`);
    lines.push(`   ${it.quantity} ${it.unit_name} × ${money(it.unit_price)} = ${money(it.subtotal)} so'm`);
  });
  lines.push("--------------------------------");
  if (quote.discount_amount > 0) {
    lines.push(`Summa: ${money(quote.total_amount)} so'm`);
    lines.push(`Chegirma: -${money(quote.discount_amount)} so'm`);
  }
  lines.push(`💰 JAMI: ${money(net)} so'm`);
  if (usdRate > 0) {
    lines.push(`💵 Taxminan: $${(net / usdRate).toFixed(2)} (kurs: ${money(usdRate)})`);
  }
  if (quote.note) lines.push(`📝 Izoh: ${quote.note}`);
  if (shop?.receipt_footer) lines.push("", shop.receipt_footer);
  return lines.join("\n");
}

export function openTelegramShare(text: string) {
  const url = `https://t.me/share/url?url=${encodeURIComponent(" ")}&text=${encodeURIComponent(text)}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

export function openWhatsAppShare(text: string, phone?: string) {
  const digits = (phone || "").replace(/\D/g, "");
  const base = digits.length >= 9 ? `https://wa.me/${digits}` : "https://wa.me/";
  window.open(`${base}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
}
