import type { LocalDebt, LocalSale } from "./db";
import { getShopMeta } from "./sync";
import { localDateTime } from "./util";

const WIDTH = 32; // 58 mm termoprinter

const money = (n: number) => Math.round(n).toLocaleString("ru-RU").replace(/\s/g, " ");

export const receiptNumber = (sale: LocalSale) => (sale.id ? String(sale.id) : sale.client_uuid.slice(0, 8).toUpperCase());

function row(left: string, right: string): string {
  const space = WIDTH - left.length - right.length;
  return space > 0 ? left + " ".repeat(space) + right : `${left}\n${right.padStart(WIDTH)}`;
}

const center = (text: string) => " ".repeat(Math.max(0, Math.floor((WIDTH - text.length) / 2))) + text;

const wrap = (text: string) => text.match(new RegExp(`.{1,${WIDTH}}(\\s|$)`, "g"))?.map((l) => l.trim()) ?? [text];

export function receiptText(sale: LocalSale, debt?: LocalDebt | null): string {
  const shop = getShopMeta();
  const net = sale.total_amount - sale.discount_amount;
  const line = "-".repeat(WIDTH);
  const out = [center(shop?.name || "MebelPOS")];
  if (shop?.address) out.push(...wrap(shop.address).map(center));
  if (shop?.phone) out.push(center(shop.phone));
  out.push(line, row(`Chek: ${receiptNumber(sale)}`, ""), localDateTime(sale.sold_at));
  if (sale.sold_by_name) out.push(`Sotuvchi: ${sale.sold_by_name}`);
  if (sale.customer_phone) out.push(`Mijoz: ${sale.customer_name}`);
  out.push(line);
  for (const item of sale.items) {
    out.push(item.name, row(` ${item.quantity} ${item.unit} x ${money(item.unit_price)}`, money(item.subtotal)));
  }
  out.push(line);
  if (sale.discount_amount > 0) out.push(row("Summa", money(sale.total_amount)), row("Chegirma", `-${money(sale.discount_amount)}`));
  out.push(row("JAMI", `${money(net)} so'm`));
  if (sale.paid_cash > 0) out.push(row("Naqd", money(sale.paid_cash)));
  if (sale.paid_card > 0) out.push(row("Karta", money(sale.paid_card)));
  if (sale.debt_amount > 0) out.push(row("Nasiya", money(sale.debt_amount)));
  if (sale.returned_amount > 0) out.push(row("Qaytarilgan", `-${money(sale.returned_amount)}`));
  if (debt && sale.debt_amount > 0) {
    out.push(line, "NASIYA", `Tel: ${debt.customer_phone}`);
    if (debt.customer_address) out.push(...wrap(`Manzil: ${debt.customer_address}`));
    out.push(row("Qaytarish sanasi", debt.due_date.split("-").reverse().join(".")), "", "Imzo: _________________________");
  }
  out.push(line);
  if (shop?.receipt_footer) out.push(center(shop.receipt_footer));
  // Bu savdo cheki, fiskal (soliq) cheki emas
  return out.join("\n");
}

export function printInBrowser(sale: LocalSale, debt?: LocalDebt | null) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const style = doc.createElement("style");
  style.textContent = "@page{margin:2mm}body{margin:0}pre{font:12px/1.35 'Courier New',monospace;white-space:pre-wrap}";
  const pre = doc.createElement("pre");
  pre.textContent = receiptText(sale, debt);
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

/** Termoprinterlar kirill va maxsus belgilarda adashadi, shuning uchun ASCII ga o'giramiz. */
function toAscii(text: string): string {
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
export function printViaRawBT(sale: LocalSale, debt?: LocalDebt | null) {
  const INIT = "\x1b@";
  const FEED_AND_CUT = "\n\n\n\x1dV\x42\x00";
  window.location.href = `rawbt:base64,${btoa(INIT + toAscii(receiptText(sale, debt)) + FEED_AND_CUT)}`;
}
