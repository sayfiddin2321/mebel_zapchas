import { useMemo, useRef, useState } from "react";
import { Check, CheckSquare, ListChecks, Minus, Plus, ScanLine, Search, Trash2, X } from "lucide-react";
import type { LocalCategory, LocalProduct } from "../lib/db";
import { findByCode, normalizeBarcode } from "../lib/barcode";
import { formatUZS, matchesSearch, parseNum, round2, round3 } from "../lib/util";
import Scanner, { type ScanFeedback } from "./Scanner";
import { Btn, Chip, Field, inputCls, NumInput, toast } from "./ui";

interface Row {
  uuid: string;
  unit: string;
  qty: string;
  cost: string;
}

export interface ItemLinesOptions {
  currency?: "UZS" | "USD";
  usdRate?: number;
  categories?: LocalCategory[];
  /** Do'konda yo'q shtrix-kod skaner qilinganda (masalan yangi mahsulotni 3 soniyada qo'shish uchun) */
  onUnknownBarcode?: (code: string) => void;
}

function defaultCostFor(p: LocalProduct, currency: "UZS" | "USD", usdRate: number, multiplier = 1): string {
  if (currency === "USD") {
    if (p.cost_price_usd != null && p.cost_price_usd > 0) return String(round2(p.cost_price_usd * multiplier));
    if (p.cost_price != null && p.cost_price > 0 && usdRate > 0) return String(round2((p.cost_price / usdRate) * multiplier));
    return "";
  }
  if (p.cost_price != null && p.cost_price > 0) return String(round2(p.cost_price * multiplier));
  return "";
}

const makeRow = (p: LocalProduct, currency: "UZS" | "USD", usdRate: number, qty = "1"): Row => ({
  uuid: p.client_uuid,
  unit: p.base_unit_name,
  qty,
  cost: defaultCostFor(p, currency, usdRate, 1),
});

/**
 * Kirim va ta'minotchiga qaytarish hujjatlari uchun tezkor ko'p-tovarli ro'yxat:
 * 1) Uzluksiz kamera shtrix-kod skaneri (BIP-BIP bilan 20–50 ta tovarni ketma-ket urish)
 * 2) USB/Bluetooth skaner (Enter bosilishi bilan darhol qo'shadi yoki +1 qiladi)
 * 3) Ko'plab tanlash (Multi-select + "Kam qolganlar"ni 1 bosishda belgilash)
 * 4) Har qatorda miqdor stepper (- / + / +10), birlik va kelish narxi
 */
export function useItemLines(products: LocalProduct[], initial: LocalProduct | null = null, options: ItemLinesOptions = {}) {
  const currency = options.currency ?? "UZS";
  const usdRate = options.usdRate ?? 12900;
  const categories = options.categories ?? [];

  const [rows, setRows] = useState<Row[]>(() => (initial ? [makeRow(initial, currency, usdRate)] : []));
  const [search, setSearch] = useState("");
  const [scanning, setScanning] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkQuery, setBulkQuery] = useState("");
  const [bulkLowOnly, setBulkLowOnly] = useState(false);
  const [bulkCategory, setBulkCategory] = useState<number | null>(null);
  const [pickedUuids, setPickedUuids] = useState<Set<string>>(new Set());
  const [lastFlashUuid, setLastFlashUuid] = useState<string>("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const lines = useMemo(
    () =>
      rows.flatMap((r) => {
        const product = products.find((p) => p.client_uuid === r.uuid);
        if (!product) return [];
        const conv = product.conversions.find((c) => c.from_unit_name === r.unit);
        const multiplier = conv?.multiplier_to_base ?? 1;
        const qtyNum = parseNum(r.qty);
        const costNum = parseNum(r.cost);
        return [
          {
            ...r,
            product,
            unitId: conv?.from_unit ?? product.base_unit_id,
            multiplier,
            qtyNum,
            costNum,
            lineTotal: round2(qtyNum * costNum),
          },
        ];
      }),
    [rows, products]
  );

  const total = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  const totalQty = round3(lines.reduce((s, l) => s + l.qtyNum, 0));

  const flashRow = (uuid: string) => {
    setLastFlashUuid(uuid);
    window.setTimeout(() => setLastFlashUuid((cur) => (cur === uuid ? "" : cur)), 900);
  };

  /** Bitta tovarni qo'shish (agar ro'yxatda bor bo'lsa miqdorini +delta oshiradi va tepaga chiqaradi) */
  const addOrIncrement = (p: LocalProduct, delta = 1, customCost?: string) => {
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.uuid === p.client_uuid);
      if (idx !== -1) {
        const cur = prev[idx];
        const nextQty = round3(parseNum(cur.qty) + delta);
        const updated: Row = { ...cur, qty: String(nextQty), ...(customCost ? { cost: customCost } : {}) };
        return [updated, ...prev.filter((_, i) => i !== idx)];
      }
      const created = makeRow(p, currency, usdRate, String(delta));
      if (customCost) created.cost = customCost;
      return [created, ...prev];
    });
    flashRow(p.client_uuid);
  };

  /** Ko'plab tovarlarni bittada qo'shish */
  const addMany = (items: LocalProduct[]) => {
    if (!items.length) return;
    setRows((prev) => {
      const existing = new Set(prev.map((r) => r.uuid));
      const fresh = items.filter((p) => !existing.has(p.client_uuid)).map((p) => makeRow(p, currency, usdRate));
      return [...fresh, ...prev];
    });
  };

  /** Valyuta UZS <-> USD almashganda mavjud qatorlar narxini kurs bo'yicha o'girish */
  const convertCurrency = (from: "UZS" | "USD", to: "UZS" | "USD") => {
    if (from === to || usdRate <= 0) return;
    setRows((prev) =>
      prev.map((r) => {
        if (!r.cost.trim()) return r;
        const n = parseNum(r.cost);
        if (n <= 0) return r;
        return { ...r, cost: String(round2(to === "USD" ? n / usdRate : n * usdRate)) };
      })
    );
  };

  /** Shtrix-kodni topib ro'yxatga qo'shish (kamera yoki USB skaner uchun) */
  const handleBarcodeCode = (raw: string, fromCamera = false): ScanFeedback => {
    const code = normalizeBarcode(raw);
    if (!code) return { ok: false, label: "Kod bo'sh" };
    const found = findByCode(products, code);
    if (found) {
      const existing = rows.find((r) => r.uuid === found.client_uuid);
      const nextQty = existing ? round3(parseNum(existing.qty) + 1) : 1;
      addOrIncrement(found, 1);
      if (!fromCamera) toast(`${found.name} (${nextQty} ${existing?.unit || found.base_unit_name})`);
      return { ok: true, label: `${found.name} · ${nextQty} ${existing?.unit || found.base_unit_name}` };
    }
    if (options.onUnknownBarcode) {
      if (fromCamera) setScanning(false);
      options.onUnknownBarcode(code);
      return { ok: false, label: `Yangi kod: ${code}`, close: true };
    }
    toast(`#${code} shtrix-kodi omborda topilmadi`, true);
    return { ok: false, label: `Topilmadi: ${code}` };
  };

  const patch = (uuid: string, value: Partial<Row>) => setRows((prev) => prev.map((r) => (r.uuid === uuid ? { ...r, ...value } : r)));

  const bumpQty = (uuid: string, delta: number) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.uuid !== uuid) return r;
        const next = Math.max(0.001, round3(parseNum(r.qty) + delta));
        return { ...r, qty: String(next) };
      })
    );
  };

  const matches = useMemo(() => {
    if (!search.trim()) return [];
    const inList = new Set(rows.map((r) => r.uuid));
    return products
      .filter((p) => matchesSearch(`${p.name} ${p.barcode} ${p.extra_barcodes || ""} ${p.warehouse_location}`, search))
      .sort((a, b) => Number(inList.has(a.client_uuid)) - Number(inList.has(b.client_uuid)))
      .slice(0, 10);
  }, [products, search, rows]);

  const lowStockProducts = useMemo(() => products.filter((p) => p.stock_qty <= p.min_stock), [products]);

  const bulkFiltered = useMemo(() => {
    return products.filter(
      (p) =>
        (!bulkLowOnly || p.stock_qty <= p.min_stock) &&
        (bulkCategory === null || p.category_id === bulkCategory) &&
        matchesSearch(`${p.name} ${p.barcode} ${p.extra_barcodes || ""} ${p.warehouse_location}`, bulkQuery)
    );
  }, [products, bulkLowOnly, bulkCategory, bulkQuery]);

  const openBulkPicker = (onlyLow = false) => {
    setBulkLowOnly(onlyLow);
    setBulkCategory(null);
    setBulkQuery("");
    if (onlyLow) {
      const existing = new Set(rows.map((r) => r.uuid));
      setPickedUuids(new Set(lowStockProducts.filter((p) => !existing.has(p.client_uuid)).map((p) => p.client_uuid)));
    } else {
      setPickedUuids(new Set());
    }
    setBulkOpen(true);
  };

  const togglePick = (uuid: string) => {
    setPickedUuids((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  };

  const commitBulkPick = () => {
    const chosen = products.filter((p) => pickedUuids.has(p.client_uuid));
    addMany(chosen);
    setBulkOpen(false);
    setPickedUuids(new Set());
    if (chosen.length) toast(`${chosen.length} ta tovar ro'yxatga qo'shildi`);
  };

  const editor = (
    <div className="space-y-3">
      {/* 1. Qidiruv + USB Skaner (Enter) + Kamera uzluksiz skaner */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
          <input
            ref={searchInputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const q = search.trim();
              if (!q) return;
              e.preventDefault();
              const byCode = findByCode(products, q);
              if (byCode) {
                handleBarcodeCode(q, false);
                setSearch("");
                return;
              }
              // Agar faqat raqamli shtrix-kod bo'lsa (6+ raqam) -> yangi kod tekshiruvi
              if (/^\d{6,}$/.test(q)) {
                handleBarcodeCode(q, false);
                setSearch("");
                return;
              }
              if (matches.length === 1) {
                addOrIncrement(matches[0], 1);
                setSearch("");
              }
            }}
            placeholder="Shtrix-kodni skanerlang yoki tovar nomini yozing..."
            className="w-full pl-10 pr-8 py-3 rounded-2xl bg-slate-50 border border-slate-200 text-sm font-medium focus:outline-none focus:bg-white focus:ring-2 focus:ring-brand-500"
          />
          {search && (
            <button
              type="button"
              aria-label="Tozalash"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-3 p-0.5 rounded-full text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setScanning(true)}
          title="Kamera orqali uzluksiz shtrix-kod skanerlash"
          className="px-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs inline-flex items-center gap-1.5 shrink-0 shadow-sm active:scale-[0.98] transition"
        >
          <ScanLine className="w-4 h-4" />
          <span className="hidden sm:inline">Skaner</span>
        </button>
      </div>

      {/* 2. Ko'plab tanlash tez tugmalari */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => openBulkPicker(false)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-50 hover:bg-brand-100 text-brand-700 border border-brand-200 text-xs font-bold transition"
        >
          <ListChecks className="w-3.5 h-3.5" /> Ko&apos;plab tanlash ({products.length})
        </button>
        {lowStockProducts.length > 0 && (
          <button
            type="button"
            onClick={() => openBulkPicker(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold transition"
          >
            <CheckSquare className="w-3.5 h-3.5" /> Kam qolganlar ({lowStockProducts.length})
          </button>
        )}
        {lines.length > 0 && (
          <span className="ml-auto text-xs font-semibold text-slate-500">
            Tanlangan: <b className="text-slate-900">{lines.length} xil</b> · <b>{totalQty}</b>
          </span>
        )}
      </div>

      {/* 3. Tezkor qidiruv natijalari */}
      {matches.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100 max-h-56 overflow-y-auto shadow-sm">
          {matches.map((p) => {
            const existing = rows.find((r) => r.uuid === p.client_uuid);
            return (
              <button
                key={p.client_uuid}
                type="button"
                onClick={() => {
                  addOrIncrement(p, 1);
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
                className="w-full text-left px-3 py-2.5 hover:bg-brand-50/50 text-sm flex items-center justify-between gap-2 transition"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                  <div className="text-[11px] text-slate-400 flex items-center gap-2">
                    {p.barcode && <span className="font-mono">#{p.barcode}</span>}
                    {p.warehouse_location && <span>Joy: {p.warehouse_location}</span>}
                    <span>
                      Qoldiq: {p.stock_qty} {p.base_unit_name}
                    </span>
                  </div>
                </div>
                <span
                  className={`px-2 py-1 rounded-lg text-xs font-bold shrink-0 ${
                    existing ? "bg-emerald-100 text-emerald-800" : "bg-brand-50 text-brand-700"
                  }`}
                >
                  {existing ? `+1 (bor: ${existing.qty})` : "+ Qo'shish"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 4. Ko'plab tanlash paneli (Multi-select modal) */}
      {bulkOpen && (
        <div className="rounded-2xl border-2 border-brand-200 bg-slate-50/80 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <ListChecks className="w-4 h-4 text-brand-600" />
              Bir nechta tovarni belgilang ({pickedUuids.size} ta tanlandi)
            </div>
            <button type="button" onClick={() => setBulkOpen(false)} className="p-1 rounded-lg hover:bg-slate-200 text-slate-500">
              <X className="w-4 h-4" />
            </button>
          </div>

          <input
            value={bulkQuery}
            onChange={(e) => setBulkQuery(e.target.value)}
            placeholder="Nomi, shtrix-kod yoki joy bo'yicha saralash..."
            className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-medium focus:outline-none focus:border-brand-500"
          />

          <div className="flex gap-1.5 overflow-x-auto pb-0.5 thin-scroll">
            <Chip active={!bulkLowOnly && bulkCategory === null} onClick={() => { setBulkLowOnly(false); setBulkCategory(null); }}>
              Hammasi ({products.length})
            </Chip>
            {lowStockProducts.length > 0 && (
              <Chip active={bulkLowOnly} onClick={() => setBulkLowOnly(!bulkLowOnly)}>
                Kam qolgan ({lowStockProducts.length})
              </Chip>
            )}
            {categories.map((c) => (
              <Chip key={c.client_uuid} active={bulkCategory === c.id} onClick={() => setBulkCategory(bulkCategory === c.id ? null : c.id)}>
                {c.name}
              </Chip>
            ))}
          </div>

          <div className="flex items-center justify-between text-[11px] px-1">
            <button
              type="button"
              onClick={() => {
                const existing = new Set(rows.map((r) => r.uuid));
                const visibleNew = bulkFiltered.filter((p) => !existing.has(p.client_uuid)).map((p) => p.client_uuid);
                setPickedUuids(new Set(visibleNew));
              }}
              className="font-bold text-brand-700 hover:underline"
            >
              Ko&apos;rinayotgan barchasini belgilash ({bulkFiltered.length})
            </button>
            {pickedUuids.size > 0 && (
              <button type="button" onClick={() => setPickedUuids(new Set())} className="text-slate-500 hover:underline">
                Bekor qilish
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {bulkFiltered.length === 0 && <div className="p-4 text-center text-xs text-slate-400">Mahsulot topilmadi</div>}
            {bulkFiltered.slice(0, 120).map((p) => {
              const alreadyAdded = rows.some((r) => r.uuid === p.client_uuid);
              const checked = alreadyAdded || pickedUuids.has(p.client_uuid);
              const low = p.stock_qty <= p.min_stock;
              return (
                <button
                  key={p.client_uuid}
                  type="button"
                  disabled={alreadyAdded}
                  onClick={() => togglePick(p.client_uuid)}
                  className={`w-full text-left px-3 py-2 flex items-center gap-2.5 text-xs transition ${
                    alreadyAdded ? "bg-slate-50 opacity-60 cursor-default" : checked ? "bg-brand-50/70" : "hover:bg-slate-50"
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                      checked ? "bg-brand-600 border-brand-600 text-white" : "border-slate-300 bg-white"
                    }`}
                  >
                    {checked && <Check className="w-3.5 h-3.5" />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-2">
                      {p.barcode && <span className="font-mono">#{p.barcode}</span>}
                      {p.cost_price != null && p.cost_price > 0 && <span>Kelish: {formatUZS(p.cost_price)}</span>}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-lg font-bold shrink-0 ${
                      low ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {p.stock_qty} {p.base_unit_name}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex gap-2">
            <Btn small tone="gray" className="flex-1" onClick={() => setBulkOpen(false)}>
              Yopish
            </Btn>
            <Btn small tone="green" className="flex-[2]" disabled={pickedUuids.size === 0} onClick={commitBulkPick}>
              {pickedUuids.size} ta tovarni qo&apos;shish
            </Btn>
          </div>
        </div>
      )}

      {/* 5. Tanlangan tovarlar ro'yxati */}
      {lines.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center text-xs text-slate-500">
          Shtrix-kodni skanerlang, nomini qidiring yoki <b>«Ko&apos;plab tanlash»</b> orqali birdaniga o&apos;nlab tovar qo&apos;shing.
        </div>
      ) : (
        <div className="space-y-2 max-h-[42dvh] overflow-y-auto pr-0.5 thin-scroll">
          {lines.map((l, idx) => {
            const flashed = lastFlashUuid === l.uuid;
            return (
              <div
                key={l.uuid}
                className={`p-3 rounded-2xl border transition space-y-2 ${
                  flashed ? "border-emerald-400 bg-emerald-50/50 shadow-sm" : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 leading-tight flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold text-slate-400">#{idx + 1}</span>
                      <span>{l.product.name}</span>
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap mt-0.5">
                      {l.product.barcode && <span className="font-mono">#{l.product.barcode}</span>}
                      <span>
                        Omborda: <b>{l.product.stock_qty} {l.product.base_unit_name}</b>
                      </span>
                      {l.lineTotal > 0 && (
                        <span className="font-bold text-emerald-700">
                          = {currency === "USD" ? `$${l.lineTotal.toFixed(2)}` : formatUZS(l.lineTotal)}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Olib tashlash"
                    onClick={() => setRows((prev) => prev.filter((r) => r.uuid !== l.uuid))}
                    className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-5 sm:col-span-5">
                    <Field label="Miqdor">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => bumpQty(l.uuid, -1)}
                          className="w-8 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center shrink-0 text-slate-700"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <NumInput
                          value={l.qty}
                          onChange={(e) => patch(l.uuid, { qty: e.target.value })}
                          className="!px-2 !py-2.5 text-center font-bold"
                        />
                        <button
                          type="button"
                          onClick={() => bumpQty(l.uuid, 1)}
                          className="w-8 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center shrink-0 text-slate-700"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => bumpQty(l.uuid, 10)}
                          title="+10 qo'shish"
                          className="hidden sm:flex px-1.5 h-10 rounded-xl bg-brand-50 hover:bg-brand-100 text-brand-700 items-center justify-center text-[11px] font-bold shrink-0"
                        >
                          +10
                        </button>
                      </div>
                    </Field>
                  </div>
                  <div className="col-span-3 sm:col-span-3">
                    <Field label="Birlik">
                      <select
                        value={l.unit}
                        onChange={(e) => {
                          const nextUnit = e.target.value;
                          const conv = l.product.conversions.find((c) => c.from_unit_name === nextUnit);
                          const mult = conv?.multiplier_to_base ?? 1;
                          patch(l.uuid, {
                            unit: nextUnit,
                            cost: defaultCostFor(l.product, currency, usdRate, mult),
                          });
                        }}
                        className={`${inputCls} !px-2 !py-2.5`}
                      >
                        {[l.product.base_unit_name, ...l.product.conversions.map((c) => c.from_unit_name)].map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="col-span-4 sm:col-span-4">
                    <Field label={`1 ${l.unit} (${currency === "USD" ? "$" : "so'm"})`}>
                      <NumInput
                        value={l.cost}
                        onChange={(e) => patch(l.uuid, { cost: e.target.value })}
                        placeholder="0"
                        className="!px-2.5 !py-2.5"
                      />
                    </Field>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Uzluksiz kamera skaner */}
      {scanning && (
        <Scanner
          continuous
          onClose={() => setScanning(false)}
          onCode={(code) => {
            setScanning(false);
            handleBarcodeCode(code, false);
          }}
          onContinuousCode={(code) => handleBarcodeCode(code, true)}
        />
      )}
    </div>
  );

  return { lines, total, totalQty, addOrIncrement, addMany, convertCurrency, clear: () => setRows([]), editor };
}
