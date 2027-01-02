import type { LocalProduct } from "./db";

/** backend/apps/inventory/barcodes.py bilan bir xil qoida. */
export function gtinValid(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = code.padStart(14, "0").split("").map(Number);
  const sum = d.slice(0, 13).reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === d[13];
}

/** UPC-A (12 xona), GTIN-14 va Asl Belgisi DataMatrix kodlarini 13 xonali EAN ko'rinishiga keltiradi. */
export function normalizeBarcode(raw: string): string {
  // eslint-disable-next-line no-control-regex
  let text = String(raw ?? "").replace(/[\s\x00-\x1f\x7f]/g, "").replace(/^\][A-Za-z]\d/, "");
  const gs1 = /^\(?01\)?(\d{14})(?=\(?21|\(?17|\(?10|$)/.exec(text);
  if (gs1 && gtinValid(gs1[1])) text = gs1[1];
  if (gtinValid(text)) {
    if (text.length === 12) return `0${text}`;
    if (text.length === 14 && text[0] === "0") return text.startsWith("000000") ? text.slice(6) : text.slice(1);
  }
  return text.slice(0, 64);
}

/** Zavod kodiga o'xshaydi, lekin nazorat raqami to'g'ri emas: qo'lda xato yozilgan yoki do'konning ichki kodi. */
export const looksMisread = (code: string) => /^(\d{8}|\d{12,13})$/.test(code) && !gtinValid(code);

export const misreadWarning = (code: string): [string, string] => [
  "Shtrix-kod to'g'rimi?",
  `${code} zavod kodi qoidasiga to'g'ri kelmaydi: raqam xato yozilgan bo'lishi mumkin. Do'koningizning ichki kodi bo'lsa, "Ha" ni bosing.`,
];

export const splitExtra = (raw?: string) => [...new Set((raw || "").split(/[,;\s]+/).map(normalizeBarcode).filter(Boolean))];

export const productCodes = (p: LocalProduct) => [normalizeBarcode(p.barcode), ...splitExtra(p.extra_barcodes)].filter(Boolean);

export const findByCode = (products: LocalProduct[], raw: string): LocalProduct | undefined => {
  const code = normalizeBarcode(raw);
  return code ? products.find((p) => productCodes(p).includes(code)) : undefined;
};

export interface ScaleHit {
  product: LocalProduct;
  weight: number;
}

/** Tarozi yorlig'i: 2X + 5 xonali PLU + 5 xonali gramm + nazorat raqami. */
export function findByScaleCode(products: LocalProduct[], raw: string): ScaleHit | undefined {
  const code = normalizeBarcode(raw);
  if (!/^2\d{12}$/.test(code) || !gtinValid(code)) return undefined;
  const plu = Number(code.slice(2, 7));
  const weight = Number(code.slice(7, 12)) / 1000;
  if (!plu || !weight) return undefined;
  const product = products.find((p) => productCodes(p).some((c) => (/^\d{1,5}$/.test(c) && Number(c) === plu) || c === code.slice(0, 7)));
  return product && { product, weight };
}
