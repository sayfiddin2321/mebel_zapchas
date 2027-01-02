/**
 * Standart EAN-13 va Code-128B vektor SVG shtrix-kod generatori.
 * Ham telefon kamerasi, ham USB lazer skaner 100% birinchi urinishda o'qiydi.
 */

// GS1 EAN-13 jadvallari
const EAN_L = [
  "0001101", "0011001", "0010011", "0111101", "0100011",
  "0110001", "0101111", "0111011", "0110111", "0001011",
];
const EAN_G = [
  "0100111", "0110011", "0011011", "0100001", "0011101",
  "0111001", "0000101", "0010001", "0001001", "0010111",
];
const EAN_R = [
  "1110010", "1100110", "1101100", "1000010", "1011100",
  "1001110", "1010000", "1000100", "1001000", "1110100",
];
const EAN_PARITY = [
  "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG",
  "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL",
];

// Code-128B (0..106) rasmiy modul jadvallari
const CODE128_PATTERNS = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232","2331112",
];

export function ean13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = Number(first12[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  return (10 - (sum % 10)) % 10;
}

/** Ichki do'kon mahsulotlari uchun standart GS1 200... EAN-13 shtrix-kod yaratadi */
export function generateInternalEan13(existingCodes: Set<string>): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rand = String(Math.floor(100000000 + Math.random() * 899999999));
    const base12 = `200${rand}`.slice(0, 12);
    const full = `${base12}${ean13CheckDigit(base12)}`;
    if (!existingCodes.has(full)) return full;
  }
  const ts12 = `20${String(Date.now()).slice(-10)}`;
  return `${ts12}${ean13CheckDigit(ts12)}`;
}

function encodeEan13Bits(code: string): string | null {
  if (!/^\d{13}$/.test(code)) return null;
  if (ean13CheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const first = Number(code[0]);
  const parity = EAN_PARITY[first];
  let bits = "101";
  for (let i = 1; i <= 6; i++) {
    const d = Number(code[i]);
    bits += parity[i - 1] === "L" ? EAN_L[d] : EAN_G[d];
  }
  bits += "01010";
  for (let i = 7; i <= 12; i++) {
    bits += EAN_R[Number(code[i])];
  }
  bits += "101";
  return bits;
}

function encodeCode128BBits(raw: string): string {
  // Faqat ASCII 32..126 belgilarini qoldiramiz
  const clean = raw.replace(/[^\x20-\x7E]/g, "") || "0000";
  const values: number[] = [104]; // Start B
  let checksum = 104;
  for (let i = 0; i < clean.length; i++) {
    const v = clean.charCodeAt(i) - 32;
    values.push(v);
    checksum += v * (i + 1);
  }
  values.push(checksum % 103);
  values.push(106); // Stop

  let bits = "";
  for (const val of values) {
    const pat = CODE128_PATTERNS[val];
    let isBar = true;
    for (const ch of pat) {
      bits += (isBar ? "1" : "0").repeat(Number(ch));
      isBar = !isBar;
    }
  }
  return bits;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Tiniq, barcha skanerlar o'qiydigan SVG shtrix-kod qaytaradi */
export function renderBarcodeSvg(code: string, opts?: { height?: number; showText?: boolean }): string {
  const clean = (code || "").trim();
  if (!clean) return "";
  const height = opts?.height ?? 42;
  const showText = opts?.showText ?? true;

  const bits = encodeEan13Bits(clean) ?? encodeCode128BBits(clean);
  const quiet = 10;
  const totalWidth = bits.length + quiet * 2;
  const textHeight = showText ? 14 : 0;
  const svgHeight = height + textHeight;

  const rects: string[] = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === "1") {
      let j = i + 1;
      while (j < bits.length && bits[j] === "1") j++;
      rects.push(`<rect x="${quiet + i}" y="0" width="${j - i}" height="${height}" fill="#000"/>`);
      i = j;
    } else {
      i++;
    }
  }

  const label = showText
    ? `<text x="${totalWidth / 2}" y="${height + 11}" text-anchor="middle" font-family="Consolas, 'Courier New', monospace" font-size="11" font-weight="700" fill="#000" letter-spacing="1">${escapeXml(clean)}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${svgHeight}" width="100%" height="${svgHeight}" preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges"><rect width="${totalWidth}" height="${svgHeight}" fill="#fff"/>${rects.join("")}${label}</svg>`;
}
