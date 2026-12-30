import type { LocalDebt, LocalQuote, LocalSale } from "./db";
import { getShopMeta } from "./sync";
import { localDateTime } from "./util";

export type PaperWidth = 58 | 80 | 210;

const money = (n: number) => Math.round(n).toLocaleString("ru-RU").replace(/\s/g, " ");

export const receiptNumber = (sale: LocalSale) => (sale.id ? String(sale.id) : sale.client_uuid.slice(0, 8).toUpperCase());

function row(left: string, right: string, width: number): string {
  const space = width - left.length - right.length;
  return space > 0 ? left + " ".repeat(space) + right : `${left}\n${right.padStart(width)}`;
}

const center = (text: string, width: number) => " ".repeat(Math.max(0, Math.floor((width - text.length) / 2))) + text;

const wrap = (text: string, width: number) => text.match(new RegExp(`.{1,${width}}(\\s|$)`, "g"))?.map((l) => l.trim()) ?? [text];

const esc = (s: string) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Matn ko'rinishidagi chek (Bluetooth termoprinter, Telegram va WhatsApp uchun). */
export function receiptText(sale: LocalSale, debt?: LocalDebt | null, paperWidthMm: PaperWidth = 58): string {
  const width = paperWidthMm >= 80 ? 44 : 32;
  const shop = getShopMeta();
  const net = sale.total_amount - sale.discount_amount;
  const line = "-".repeat(width);
  const dbl = "=".repeat(width);
  const out = [center((shop?.name || "SavdoPOS").toUpperCase(), width)];
  if (shop?.address) out.push(...wrap(shop.address, width).map((l) => center(l, width)));
  if (shop?.phone) out.push(center(shop.phone, width));
  out.push(dbl, row(`Chek: #${receiptNumber(sale)}`, localDateTime(sale.sold_at), width));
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
  out.push(dbl);
  if (sale.discount_amount > 0) out.push(row("Summa", money(sale.total_amount), width), row("Chegirma", `-${money(sale.discount_amount)}`, width));
  out.push(row("JAMI", `${money(net)} so'm`, width));
  out.push(dbl);
  if (sale.paid_cash > 0) out.push(row("Naqd", `${money(sale.paid_cash)} so'm`, width));
  if (sale.paid_card > 0) out.push(row("Karta", `${money(sale.paid_card)} so'm`, width));
  if (sale.debt_amount > 0) out.push(row("Nasiya", `${money(sale.debt_amount)} so'm`, width));
  if (sale.returned_amount > 0) out.push(row("Qaytarilgan", `-${money(sale.returned_amount)} so'm`, width));
  if (debt && sale.debt_amount > 0) {
    out.push(line, center("NASIYA MA'LUMOTI", width), `Tel: ${debt.customer_phone}`);
    if (debt.customer_address) out.push(...wrap(`Manzil: ${debt.customer_address}`, width));
    out.push(row("Qaytarish sanasi", debt.due_date.split("-").reverse().join("."), width), "", `Imzo: ${"_".repeat(Math.max(12, width - 6))}`);
  }
  out.push(line);
  if (shop?.receipt_footer) out.push(...wrap(shop.receipt_footer, width).map((l) => center(l, width)));
  return out.join("\n");
}

function receiptCss(paperWidthMm: PaperWidth): string {
  if (paperWidthMm === 210) {
    return `
@page { size: A4 portrait; margin: 12mm; }
* { box-sizing: border-box; color: #000 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; padding: 0; background: #fff; font-family: 'Segoe UI', Arial, sans-serif; color: #000; }
.rcpt { width: 100%; max-width: 186mm; margin: 0 auto; }
.rcpt-head { text-align: center; padding-bottom: 10px; border-bottom: 2.5px solid #000; margin-bottom: 12px; }
.rcpt-shop { font-size: 26px; font-weight: 900; letter-spacing: 0.4px; text-transform: uppercase; line-height: 1.15; }
.rcpt-sub { font-size: 14px; font-weight: 700; margin-top: 4px; }
.rcpt-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px 18px; font-size: 14px; font-weight: 700; margin-bottom: 12px; }
.rcpt-tbl { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
.rcpt-tbl th, .rcpt-tbl td { border: 1.5px solid #000; padding: 7px 9px; font-size: 14px; font-weight: 700; }
.rcpt-tbl th { background: #eaeaea; text-align: left; font-weight: 900; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.rcpt-totals { margin-left: auto; width: 320px; max-width: 100%; border: 2px solid #000; padding: 10px 14px; }
.trow { display: flex; justify-content: space-between; gap: 12px; font-size: 15px; font-weight: 700; padding: 3px 0; }
.trow.grand { font-size: 22px; font-weight: 900; border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 7px 0; margin: 5px 0; }
.nasiya-box { margin-top: 14px; border: 2px solid #000; padding: 10px 14px; font-size: 14px; font-weight: 700; }
.nasiya-title { font-size: 15px; font-weight: 900; text-transform: uppercase; margin-bottom: 6px; }
.sign { margin-top: 24px; display: flex; justify-content: space-between; font-size: 14px; font-weight: 800; }
.rcpt-foot { text-align: center; margin-top: 18px; padding-top: 10px; border-top: 2px dashed #000; font-size: 15px; font-weight: 800; }
.cut { page-break-before: always; }
`;
  }
  const is80 = paperWidthMm === 80;
  const w = is80 ? "74mm" : "53mm";
  const shopSz = is80 ? "21px" : "18px";
  const bodySz = is80 ? "14px" : "12.5px";
  const grandSz = is80 ? "20px" : "17px";
  return `
@page { size: ${paperWidthMm}mm auto; margin: 1.5mm; }
* { box-sizing: border-box; color: #000 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; padding: 1.5mm; background: #fff; font-family: 'Segoe UI', Arial, sans-serif; color: #000; }
.rcpt { width: ${w}; margin: 0 auto; }
.rcpt-head { text-align: center; padding-bottom: 6px; border-bottom: 2.5px solid #000; margin-bottom: 7px; }
.rcpt-shop { font-size: ${shopSz}; font-weight: 900; text-transform: uppercase; line-height: 1.15; letter-spacing: 0.2px; }
.rcpt-sub { font-size: ${bodySz}; font-weight: 700; margin-top: 2px; line-height: 1.25; }
.rcpt-meta { font-size: ${bodySz}; font-weight: 700; line-height: 1.35; padding-bottom: 6px; border-bottom: 2px solid #000; margin-bottom: 6px; }
.mrow { display: flex; justify-content: space-between; gap: 6px; }
.item { padding: 4px 0; border-bottom: 1.5px dashed #000; }
.item:last-child { border-bottom: none; }
.iname { font-size: ${bodySz}; font-weight: 800; line-height: 1.25; word-break: break-word; }
.icalc { display: flex; justify-content: space-between; gap: 6px; font-size: ${bodySz}; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
.isum { font-weight: 900; white-space: nowrap; }
.rcpt-totals { border-top: 2.5px solid #000; margin-top: 6px; padding-top: 6px; }
.trow { display: flex; justify-content: space-between; gap: 6px; font-size: ${bodySz}; font-weight: 700; padding: 2px 0; font-variant-numeric: tabular-nums; }
.trow.grand { font-size: ${grandSz}; font-weight: 900; border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 5px 0; margin: 4px 0; }
.nasiya-box { margin-top: 7px; border: 2px solid #000; padding: 6px; font-size: ${bodySz}; font-weight: 700; line-height: 1.35; }
.nasiya-title { font-weight: 900; text-align: center; text-transform: uppercase; margin-bottom: 4px; }
.sign { margin-top: 16px; font-weight: 800; }
.rcpt-foot { text-align: center; margin-top: 9px; padding-top: 7px; border-top: 2px solid #000; font-size: ${bodySz}; font-weight: 800; }
.cut { page-break-before: always; margin-top: 8mm; border-top: 1.5px dashed #000; }
`;
}

/** To'q qora, qalin shriftli professional HTML chek (58mm, 80mm va A4 printerlar uchun). */
export function buildReceiptHtml(sale: LocalSale, debt?: LocalDebt | null, paperWidthMm: PaperWidth = 80, copies: 1 | 2 = 1): string {
  const shop = getShopMeta();
  const net = sale.total_amount - sale.discount_amount;
  const shopName = esc(shop?.name || "SavdoPOS");
  const isA4 = paperWidthMm === 210;

  const itemsHtml = isA4
    ? `<table class="rcpt-tbl">
        <thead><tr><th style="width:36px">№</th><th>Mahsulot</th><th class="num">Miqdor</th><th class="num">Narxi</th><th class="num">Summa</th></tr></thead>
        <tbody>${sale.items
          .map(
            (it, i) =>
              `<tr><td>${i + 1}</td><td>${esc(it.name)}</td><td class="num">${esc(`${it.quantity} ${it.unit}`)}</td><td class="num">${money(it.unit_price)}</td><td class="num">${money(it.subtotal)}</td></tr>`
          )
          .join("")}</tbody>
      </table>`
    : `<div class="items">${sale.items
        .map(
          (it) => `<div class="item">
            <div class="iname">${esc(it.name)}</div>
            <div class="icalc"><span>${esc(`${it.quantity} ${it.unit}`)} × ${money(it.unit_price)}</span><span class="isum">${money(it.subtotal)}</span></div>
          </div>`
        )
        .join("")}</div>`;

  const nasiyaHtml =
    debt && sale.debt_amount > 0
      ? `<div class="nasiya-box">
          <div class="nasiya-title">Nasiya ma'lumoti</div>
          <div>Mijoz: ${esc(debt.customer_name)} (${esc(debt.customer_phone)})</div>
          ${debt.customer_address ? `<div>Manzil: ${esc(debt.customer_address)}</div>` : ""}
          <div>Qaytarish sanasi: <b>${esc(debt.due_date.split("-").reverse().join("."))}</b></div>
          <div class="sign"><span>Mijoz imzosi: ____________________</span></div>
        </div>`
      : "";

  const single = `<div class="rcpt">
    <div class="rcpt-head">
      <div class="rcpt-shop">${shopName}</div>
      ${shop?.address ? `<div class="rcpt-sub">${esc(shop.address)}</div>` : ""}
      ${shop?.phone ? `<div class="rcpt-sub">Tel: ${esc(shop.phone)}</div>` : ""}
    </div>
    <div class="rcpt-meta">
      <div class="mrow"><span>Chek: #${esc(receiptNumber(sale))}</span><span>${esc(localDateTime(sale.sold_at))}</span></div>
      ${sale.sold_by_name ? `<div>Sotuvchi: ${esc(sale.sold_by_name)}</div>` : ""}
      ${sale.customer_name && sale.customer_name !== "Naqd mijoz" ? `<div>Mijoz: ${esc(sale.customer_name)}${sale.customer_phone ? ` (${esc(sale.customer_phone)})` : ""}</div>` : ""}
    </div>
    ${itemsHtml}
    <div class="rcpt-totals">
      ${sale.discount_amount > 0 ? `<div class="trow"><span>Summa:</span><span>${money(sale.total_amount)} so'm</span></div><div class="trow"><span>Chegirma:</span><span>-${money(sale.discount_amount)} so'm</span></div>` : ""}
      <div class="trow grand"><span>JAMI:</span><span>${money(net)} so'm</span></div>
      ${sale.paid_cash > 0 ? `<div class="trow"><span>Naqd:</span><span>${money(sale.paid_cash)} so'm</span></div>` : ""}
      ${sale.paid_card > 0 ? `<div class="trow"><span>Karta:</span><span>${money(sale.paid_card)} so'm</span></div>` : ""}
      ${sale.debt_amount > 0 ? `<div class="trow"><span>Nasiya:</span><span>${money(sale.debt_amount)} so'm</span></div>` : ""}
      ${sale.returned_amount > 0 ? `<div class="trow"><span>Qaytarilgan:</span><span>-${money(sale.returned_amount)} so'm</span></div>` : ""}
    </div>
    ${nasiyaHtml}
    ${shop?.receipt_footer ? `<div class="rcpt-foot">${esc(shop.receipt_footer)}</div>` : ""}
  </div>`;

  const body = copies === 2 ? `${single}<div class="cut"></div>${single}` : single;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Chek #${esc(receiptNumber(sale))}</title><style>${receiptCss(paperWidthMm)}</style></head><body>${body}</body></html>`;
}

/** Smeta / Zakaz (Bron) uchun to'q qora professional HTML chek. */
export function buildQuoteReceiptHtml(quote: LocalQuote, paperWidthMm: PaperWidth = 80, copies: 1 | 2 = 1): string {
  const shop = getShopMeta();
  const net = Math.max(0, quote.total_amount - quote.discount_amount);
  const docNo = String(quote.id ?? quote.client_uuid.slice(0, 6).toUpperCase());
  const isA4 = paperWidthMm === 210;

  const itemsHtml = isA4
    ? `<table class="rcpt-tbl">
        <thead><tr><th style="width:36px">№</th><th>Mahsulot</th><th class="num">Miqdor</th><th class="num">Narxi</th><th class="num">Summa</th></tr></thead>
        <tbody>${quote.items
          .map(
            (it, i) =>
              `<tr><td>${i + 1}</td><td>${esc(it.product_name)}${it.warehouse_location ? ` [${esc(it.warehouse_location)}]` : ""}</td><td class="num">${esc(`${it.quantity} ${it.unit_name}`)}</td><td class="num">${money(it.unit_price)}</td><td class="num">${money(it.subtotal)}</td></tr>`
          )
          .join("")}</tbody>
      </table>`
    : `<div class="items">${quote.items
        .map(
          (it) => `<div class="item">
            <div class="iname">${esc(it.product_name)}${it.warehouse_location ? ` [${esc(it.warehouse_location)}]` : ""}</div>
            <div class="icalc"><span>${esc(`${it.quantity} ${it.unit_name}`)} × ${money(it.unit_price)}</span><span class="isum">${money(it.subtotal)}</span></div>
          </div>`
        )
        .join("")}</div>`;

  const single = `<div class="rcpt">
    <div class="rcpt-head">
      <div class="rcpt-shop">${esc(shop?.name || "SavdoPOS")}</div>
      <div class="rcpt-sub">${quote.is_reserved ? "ZAKAZ (BRON)" : "SMETA / HISOB-KITOB"} #${esc(docNo)}</div>
      ${shop?.phone ? `<div class="rcpt-sub">Tel: ${esc(shop.phone)}</div>` : ""}
    </div>
    <div class="rcpt-meta">
      ${quote.customer_name ? `<div>Mijoz: ${esc(quote.customer_name)}${quote.customer_phone ? ` (${esc(quote.customer_phone)})` : ""}</div>` : ""}
      ${quote.valid_until ? `<div>Amal qilish muddati: ${esc(quote.valid_until.split("-").reverse().join("."))}</div>` : ""}
      ${quote.note ? `<div>Izoh: ${esc(quote.note)}</div>` : ""}
    </div>
    ${itemsHtml}
    <div class="rcpt-totals">
      ${quote.discount_amount > 0 ? `<div class="trow"><span>Summa:</span><span>${money(quote.total_amount)} so'm</span></div><div class="trow"><span>Chegirma:</span><span>-${money(quote.discount_amount)} so'm</span></div>` : ""}
      <div class="trow grand"><span>JAMI:</span><span>${money(net)} so'm</span></div>
    </div>
    ${shop?.receipt_footer ? `<div class="rcpt-foot">${esc(shop.receipt_footer)}</div>` : ""}
  </div>`;

  const body = copies === 2 ? `${single}<div class="cut"></div>${single}` : single;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Smeta #${esc(docNo)}</title><style>${receiptCss(paperWidthMm)}</style></head><body>${body}</body></html>`;
}

/** Sinov cheki HTML. */
export function buildTestReceiptHtml(shopName: string, paperWidthMm: PaperWidth = 80, copies: 1 | 2 = 1): string {
  const now = new Date();
  const fakeSale: LocalSale = {
    client_uuid: "TEST0001",
    id: 1,
    customer_name: "Naqd mijoz",
    customer_phone: "",
    payment_type: "CASH",
    total_amount: 51000,
    discount_amount: 0,
    paid_amount: 51000,
    paid_cash: 51000,
    paid_card: 0,
    debt_amount: 0,
    returned_amount: 0,
    is_returned: false,
    sold_by_name: shopName || "SavdoPOS",
    sold_at: now.toISOString(),
    items: [
      { name: "Mahsulot #1 (o'zbek/ўзбек)", unit: "dona", quantity: 2, returned_quantity: 0, unit_price: 15000, subtotal: 30000 },
      { name: "Mahsulot #2 (sinov)", unit: "dona", quantity: 1, returned_quantity: 0, unit_price: 21000, subtotal: 21000 },
    ],
    synced: 1,
  };
  return buildReceiptHtml(fakeSale, null, paperWidthMm, copies);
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

/** Smeta / Zakaz (Bron) termoprinter matni */
export function quoteReceiptText(quote: LocalQuote, paperWidthMm: PaperWidth = 58): string {
  const width = paperWidthMm >= 80 ? 44 : 32;
  const shop = getShopMeta();
  const net = Math.max(0, quote.total_amount - quote.discount_amount);
  const line = "-".repeat(width);
  const dbl = "=".repeat(width);
  const out = [
    center((shop?.name || "SavdoPOS").toUpperCase(), width),
    center(quote.is_reserved ? "ZAKAZ (BRON)" : "SMETA / HISOB", width),
  ];
  if (shop?.phone) out.push(center(shop.phone, width));
  out.push(dbl, row(`Hujjat: #${quote.id ?? quote.client_uuid.slice(0, 6).toUpperCase()}`, quote.valid_until || "", width));
  if (quote.customer_name) out.push(`Mijoz: ${quote.customer_name}${quote.customer_phone ? ` (${quote.customer_phone})` : ""}`);
  out.push(line);
  for (const it of quote.items) {
    const loc = it.warehouse_location ? ` [${it.warehouse_location}]` : "";
    out.push(`${it.product_name}${loc}`, row(` ${it.quantity} ${it.unit_name} x ${money(it.unit_price)}`, money(it.subtotal), width));
  }
  out.push(dbl);
  if (quote.discount_amount > 0) out.push(row("Summa", money(quote.total_amount), width), row("Chegirma", `-${money(quote.discount_amount)}`, width));
  out.push(row("JAMI", `${money(net)} so'm`, width));
  out.push(dbl);
  if (quote.note) out.push(...wrap(`Izoh: ${quote.note}`, width));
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
    `🏪 ${shop?.name || "SavdoPOS"}`,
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
