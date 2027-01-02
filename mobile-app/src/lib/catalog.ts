import { api } from "./api";
import { normalizeBarcode } from "./barcode";
import { db, type CatalogItem } from "./db";

export interface CatalogHit {
  found: boolean;
  in_shop?: boolean;
  source?: string;
  name?: string;
  category_name?: string;
  category_id?: number | null;
  unit_short?: string;
  image_url?: string;
}

const CURSOR_KEY = "savdopos_catalog_cursor";
const TIME_KEY = "savdopos_catalog_time";
const EVERY_MS = 3 * 3600 * 1000;
let running = false;

/** Umumiy bazani telefonga yuklaydi, keyin faqat yangilarini. Xatosi sinxronga ta'sir qilmaydi. */
export async function syncCatalog(shopType: string): Promise<void> {
  if (running || !navigator.onLine) return;
  const empty = (await db.catalog.count()) === 0;
  // Do'kon turi almashsa 3 soat kutilmaydi
  const sameType = (localStorage.getItem(CURSOR_KEY) || "").startsWith(`${shopType}~`);
  if (sameType && !empty && Date.now() - Number(localStorage.getItem(TIME_KEY) || 0) < EVERY_MS) return;
  running = true;
  try {
    let cursor = empty ? "" : localStorage.getItem(CURSOR_KEY) || "";
    for (;;) {
      const page = await api<{ items: string[][]; cursor: string; has_more: boolean; reset?: boolean }>(
        `/inventory/catalog-sync/?cursor=${encodeURIComponent(cursor)}`
      );
      // Do'kon turi almashgan: endi boshqa sohaning tovarlari kerak
      if (page.reset) await db.catalog.clear();
      await db.catalog.bulkPut(
        page.items.map(([barcode, name, category_name, unit_short, image_url, source]): CatalogItem => ({
          barcode, name, category_name, unit_short, image_url, source,
        }))
      );
      cursor = page.cursor;
      localStorage.setItem(CURSOR_KEY, cursor);
      if (!page.has_more) break;
    }
    localStorage.setItem(TIME_KEY, String(Date.now()));
  } catch {
    // Keyingi sinxronda davom etadi
  } finally {
    running = false;
  }
}

/** Avval telefondagi baza (darhol, internetsiz ham), topilmasa server: u soliq va xalqaro bazalardan ham izlaydi. */
export async function lookupCatalog(raw: string): Promise<CatalogHit> {
  const code = normalizeBarcode(raw);
  const local = await db.catalog.get(code);
  if (local) return { found: true, ...local, category_id: await categoryId(local.category_name) };
  if (!navigator.onLine) return { found: false };
  const hit = await api<CatalogHit>(`/inventory/barcode-lookup/?code=${encodeURIComponent(code)}`);
  if (hit.found && !hit.in_shop && hit.name) {
    await db.catalog.put({
      barcode: code, name: hit.name, category_name: hit.category_name || "", unit_short: hit.unit_short || "dona",
      image_url: hit.image_url || "", source: hit.source || "",
    });
  }
  return hit;
}

async function categoryId(name: string): Promise<number | null> {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  return (await db.categories.filter((c) => c.name.toLowerCase() === key).first())?.id ?? null;
}

export const sourceLabel = (source?: string) =>
  source === "SOLIQ" ? "Soliq bazasidan topildi" : source === "OPENFOODFACTS" ? "Xalqaro bazadan topildi" : "SavdoPOS umumiy bazasidan topildi";
