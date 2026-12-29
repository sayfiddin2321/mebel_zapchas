export function formatUZS(val: number | string | null | undefined): string {
  const num = Number(val || 0);
  return `${Math.round(num).toLocaleString("ru-RU")} so'm`;
}

/** Foydalanuvchi "2,5" yoki "12 000" deb yozsa ham to'g'ri o'qiydi. Noto'g'ri qiymat: 0. */
export function parseNum(raw: string | number | null | undefined): number {
  const n = Number(String(raw ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

const pad = (n: number) => String(n).padStart(2, "0");

/** Mahalliy (Toshkent) sana. toISOString() UTC beradi va tunda kunni adashtiradi. */
export function localDate(value: Date | string = new Date()): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const localDateTime = (value: string) => `${localDate(value)} ${localTime(value)}`;

export function addDays(days: number, from = new Date()): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return localDate(d);
}

/** '+998901112233' yoki chala raqam uchun ''. Server qoidasi bilan bir xil. */
export function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 9) digits = `998${digits}`;
  return digits.length < 11 || digits.length > 15 ? "" : `+${digits}`;
}

const CYR_MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ғ: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z",
  и: "i", й: "y", к: "k", қ: "q", л: "l", м: "m", н: "n", о: "o", ў: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ҳ: "h", ц: "ts", ч: "ch", ш: "sh",
  щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "yu", я: "ya",
};

/** Kirill, ruscha va lotincha matnni yagona qidiruv ko'rinishiga o'tkazadi. */
export function toSearchKey(raw: string | null | undefined): string {
  const lower = String(raw ?? "").toLowerCase();
  let out = "";
  for (const ch of lower) {
    out += CYR_MAP[ch] ?? ch;
  }
  return out
    .replace(/['‘’`ʻʼ]/g, "")
    .replace(/shch/g, "sh")
    .replace(/x/g, "h");
}

/** Kirillda yozsa lotinni, lotinda yozsa kirillni ham topadi. */
export function matchesSearch(haystack: string, query: string): boolean {
  const words = toSearchKey(query).trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = toSearchKey(haystack);
  return words.every((w) => text.includes(w));
}
