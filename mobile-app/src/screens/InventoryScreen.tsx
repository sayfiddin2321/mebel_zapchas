import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, FileDown, FileUp, MapPin, PackagePlus, Pencil, ScanLine, Trash2 } from "lucide-react";
import { db, enqueueOp, enqueueUpsert, makeUuid, type LocalCategory, type LocalProduct, type LocalSupplier, type LocalUnit } from "../lib/db";
import { api, apiRaw } from "../lib/api";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { saveBlob } from "../lib/files";
import { formatUZS, matchesSearch, parseNum, round2, round3 } from "../lib/util";
import { ask, Btn, Chip, confirmAsk, Empty, Field, inputCls, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import { useItemLines } from "../components/ItemLines";
import Scanner from "../components/Scanner";

interface Props {
  user: AuthUser;
  onDataChanged: () => void;
  refreshTick: number;
}

export default function InventoryScreen({ user, onDataChanged, refreshTick }: Props) {
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [units, setUnits] = useState<LocalUnit[]>([]);
  const [categories, setCategories] = useState<LocalCategory[]>([]);
  const [query, setQuery] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [category, setCategory] = useState<number | null>(null);
  const [editing, setEditing] = useState<LocalProduct | "new" | null>(null);
  const [stockIn, setStockIn] = useState<LocalProduct | "empty" | null>(null);
  const [importing, setImporting] = useState(false);

  const canManage = can(user, "can_manage_products");
  const canStockIn = can(user, "can_stock_in");
  const canCost = can(user, "can_view_cost_price");

  useEffect(() => {
    Promise.all([db.products.orderBy("name").toArray(), db.units.toArray(), db.categories.orderBy("name").toArray()]).then(([p, u, c]) => {
      setProducts(p);
      setUnits(u);
      setCategories(c);
    });
  }, [refreshTick]);

  const filtered = useMemo(() => {
    return products.filter(
      (p) =>
        (!lowOnly || p.stock_qty <= p.min_stock) &&
        (category === null || p.category_id === category) &&
        matchesSearch(`${p.name} ${p.barcode} ${p.warehouse_location}`, query)
    );
  }, [products, query, lowOnly, category]);
  const { shown, more } = useLimited(filtered, `${query}${lowOnly}${category}`);

  const done = () => {
    setEditing(null);
    setStockIn(null);
    setImporting(false);
    onDataChanged();
  };

  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <SearchBox value={query} onChange={setQuery} placeholder="Mahsulot, shtrix-kod yoki joy (A-01)..." />
      <div className="flex flex-wrap gap-2">
        {canManage && (
          <Btn small onClick={() => setEditing("new")}>
            <PackagePlus className="w-4 h-4" /> Yangi mahsulot
          </Btn>
        )}
        {canStockIn && (
          <Btn small tone="green" onClick={() => setStockIn("empty")}>
            <ArrowDownToLine className="w-4 h-4" /> Kirim hujjati
          </Btn>
        )}
        {canManage && (
          <Btn small tone="gray" onClick={() => setImporting(true)}>
            <FileUp className="w-4 h-4" /> Exceldan yuklash
          </Btn>
        )}
        {can(user, "can_view_reports") && (
          <Btn
            small
            tone="gray"
            onClick={async () => {
              try {
                const res = await apiRaw("/reports/export/?type=products&file_format=xlsx");
                saveBlob(await res.blob(), "ombor_mahsulotlar.xlsx");
                toast("Ombor Excelga yuklandi");
              } catch {
                toast("Yuklash uchun internet kerak", true);
              }
            }}
          >
            <FileDown className="w-4 h-4" /> Excelga yuklash
          </Btn>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip active={lowOnly} onClick={() => setLowOnly(!lowOnly)}>
          Kam qolgan ({products.filter((p) => p.stock_qty <= p.min_stock).length})
        </Chip>
        {categories.map((c) => (
          <Chip key={c.client_uuid} active={category === c.id} onClick={() => setCategory(category === c.id ? null : c.id)}>
            {c.name}
          </Chip>
        ))}
      </div>

      {filtered.length === 0 ? (
        <Empty>Mahsulot topilmadi</Empty>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="overflow-x-auto thin-scroll">
            <table className="w-full text-left border-collapse min-w-[640px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-10">#</th>
                  <th className="py-3 px-3">Mahsulot nomi</th>
                  <th className="py-3 px-3">Ombordagi joyi</th>
                  <th className="py-3 px-3 text-right">Qoldiq</th>
                  {canCost && <th className="py-3 px-3 text-right">Kelish narxi</th>}
                  <th className="py-3 px-3 text-right">Sotish narxi</th>
                  {(canManage || canStockIn) && <th className="py-3 pl-3 pr-4 text-right">Amallar</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {shown.map((p, idx) => {
                  const low = p.stock_qty <= p.min_stock;
                  return (
                    <tr key={p.client_uuid} className="hover:bg-brand-50/35 transition">
                      <td className="py-2.5 pl-4 pr-2 text-xs font-semibold text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 leading-tight">{p.name}</div>
                        {p.barcode && <div className="text-[11px] font-mono text-slate-400 mt-0.5">#{p.barcode}</div>}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {p.warehouse_location ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 text-xs font-semibold">
                            <MapPin className="w-3 h-3" /> {p.warehouse_location}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <span className={`inline-block px-2.5 py-1 rounded-xl text-xs font-bold tabular-nums ${low ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>
                          {p.stock_qty} {p.base_unit_name}
                        </span>
                      </td>
                      {canCost && (
                        <td className="py-2.5 px-3 text-right text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {p.cost_price !== null ? (
                            <>
                              {formatUZS(p.cost_price)}
                              {p.price_currency === "USD" && p.cost_price_usd != null && (
                                <span className="block text-[11px] text-slate-400">${p.cost_price_usd}</span>
                              )}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      )}
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <span className="font-bold text-slate-900 tabular-nums">{formatUZS(p.sell_price)}</span>
                        {p.price_currency === "USD" && p.sell_price_usd != null && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold text-[11px]">
                            ${p.sell_price_usd}
                          </span>
                        )}
                      </td>
                      {(canManage || canStockIn) && (
                        <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canManage && (
                              <Btn small tone="gray" aria-label="Tahrirlash" onClick={() => setEditing(p)}>
                                <Pencil className="w-3.5 h-3.5" />
                              </Btn>
                            )}
                            {canStockIn && (
                              <Btn small tone="gray" className="!text-emerald-700 !bg-emerald-50 hover:!bg-emerald-100" onClick={() => setStockIn(p)}>
                                Kirim
                              </Btn>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {more}

      {editing && (
        <ProductSheet product={editing === "new" ? null : editing} units={units} categories={categories} canCost={canCost} onClose={() => setEditing(null)} onDone={done} />
      )}
      {stockIn && <StockInSheet initial={stockIn === "empty" ? null : stockIn} products={products} canPay={can(user, "can_manage_expenses")} onClose={() => setStockIn(null)} onDone={done} />}
      {importing && <ImportSheet onClose={() => setImporting(false)} onDone={onDataChanged} />}
    </div>
  );
}

interface ProductSheetProps {
  product: LocalProduct | null;
  units: LocalUnit[];
  categories: LocalCategory[];
  canCost: boolean;
  onClose: () => void;
  onDone: () => void;
}

function ProductSheet({ product, units, categories, canCost, onClose, onDone }: ProductSheetProps) {
  const usdRate = Number(getShopMeta()?.usd_rate || 12900);
  const initialCurrency = product?.price_currency === "USD" ? "USD" : "UZS";
  const [form, setForm] = useState({
    name: product?.name ?? "",
    barcode: product?.barcode ?? "",
    warehouse_location: product?.warehouse_location ?? "",
    unit: product?.base_unit_name ?? "dona",
    category: product?.category_id ? String(product.category_id) : "",
    price_currency: initialCurrency as "UZS" | "USD",
    cost_price:
      initialCurrency === "USD"
        ? product?.cost_price_usd != null
          ? String(product.cost_price_usd)
          : ""
        : product?.cost_price != null
        ? String(product.cost_price)
        : "",
    sell_price:
      initialCurrency === "USD"
        ? product?.sell_price_usd != null
          ? String(product.sell_price_usd)
          : ""
        : product
        ? String(product.sell_price)
        : "",
    wholesale_price:
      initialCurrency === "USD"
        ? product?.wholesale_price_usd != null
          ? String(product.wholesale_price_usd)
          : ""
        : product?.wholesale_price != null
        ? String(product.wholesale_price)
        : "",
    stock_qty: "",
    min_stock: String(product?.min_stock ?? 5),
  });
  const [scanning, setScanning] = useState(false);
  const { busy, run } = useBusy();
  const isUsd = form.price_currency === "USD";
  /** Valyuta almashganda kiritilgan narxlar kurs bo'yicha o'giriladi */
  const switchCurrency = (to: "UZS" | "USD") => {
    if (to === form.price_currency) return;
    const conv = (v: string) => (v.trim() ? String(round2(to === "USD" ? parseNum(v) / usdRate : parseNum(v) * usdRate)) : "");
    setForm({ ...form, price_currency: to, cost_price: conv(form.cost_price), sell_price: conv(form.sell_price), wholesale_price: conv(form.wholesale_price) });
  };
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  async function pickCategory(value: string) {
    if (value !== "new") return setForm({ ...form, category: value });
    const name = (await ask({ title: "Yangi kategoriya", label: "Nomi", ok: "Qo'shish" }))?.trim();
    if (!name) return;
    run(async () => {
      const created = await api<LocalCategory>("/inventory/categories/", "POST", { name });
      await db.categories.put({ client_uuid: created.client_uuid, id: created.id, name: created.name });
      categories.push(created);
      setForm((f) => ({ ...f, category: String(created.id) }));
    });
  }

  const save = () =>
    run(async () => {
      const name = form.name.trim();
      if (!name) throw new Error("Mahsulot nomini kiriting");
      const sellRaw = parseNum(form.sell_price);
      if (sellRaw <= 0) throw new Error("Sotish narxini kiriting");
      const costRaw = parseNum(form.cost_price);
      const wholesaleRaw = form.wholesale_price.trim() ? parseNum(form.wholesale_price) : null;

      const sellUzs = isUsd ? round2(sellRaw * usdRate) : sellRaw;
      const costUzs = isUsd ? round2(costRaw * usdRate) : costRaw;
      const wholesaleUzs = wholesaleRaw !== null ? (isUsd ? round2(wholesaleRaw * usdRate) : wholesaleRaw) : null;

      const currencyFields = isUsd
        ? {
            price_currency: "USD" as const,
            sell_price: sellUzs,
            sell_price_usd: sellRaw,
            wholesale_price: wholesaleUzs,
            wholesale_price_usd: wholesaleRaw,
            ...(canCost || !product ? { cost_price: costUzs, cost_price_usd: costRaw } : {}),
          }
        : {
            price_currency: "UZS" as const,
            sell_price: sellUzs,
            sell_price_usd: null,
            wholesale_price: wholesaleUzs,
            wholesale_price_usd: null,
            ...(canCost || !product ? { cost_price: costUzs, cost_price_usd: null } : {}),
          };

      if (product) {
        const cleanBarcode = form.barcode.trim();
        if (cleanBarcode && cleanBarcode !== product.barcode) {
          const clash = await db.products.where("barcode").equals(cleanBarcode).filter((p) => p.client_uuid !== product.client_uuid).count();
          if (clash) throw new Error("Bu shtrix-kod boshqa mahsulotda bor");
        }
        const catId = form.category ? Number(form.category) : null;
        await db.transaction("rw", [db.products, db.sync_queue], async () => {
          await db.products.update(product.client_uuid, {
            name,
            barcode: cleanBarcode,
            warehouse_location: form.warehouse_location.trim(),
            category_id: catId,
            min_stock: parseNum(form.min_stock),
            ...currencyFields,
            updated_at: new Date().toISOString(),
          });
          await enqueueUpsert(product.client_uuid, "product_upsert", {
            name,
            barcode: cleanBarcode,
            category_id: catId,
            min_stock: parseNum(form.min_stock),
            warehouse_location: form.warehouse_location.trim(),
            ...currencyFields,
          });
        });
      } else {
        const unit = units.find((u) => u.short_name === form.unit);
        const uuid = makeUuid();
        const row: LocalProduct = {
          client_uuid: uuid,
          name,
          barcode: form.barcode.trim(),
          category_id: form.category ? Number(form.category) : null,
          base_unit_id: unit?.id,
          base_unit_name: form.unit,
          price_currency: form.price_currency,
          cost_price: costUzs,
          sell_price: sellUzs,
          wholesale_price: wholesaleUzs,
          cost_price_usd: isUsd ? costRaw : null,
          sell_price_usd: isUsd ? sellRaw : null,
          wholesale_price_usd: isUsd ? wholesaleRaw : null,
          stock_qty: parseNum(form.stock_qty),
          min_stock: parseNum(form.min_stock),
          warehouse_location: form.warehouse_location.trim(),
          conversions: [],
          updated_at: new Date().toISOString(),
        };
        if (row.barcode && (await db.products.where("barcode").equals(row.barcode).count())) throw new Error("Bu shtrix-kod boshqa mahsulotda bor");
        await db.transaction("rw", [db.products, db.sync_queue], async () => {
          await db.products.add(row);
          await enqueueOp(uuid, "product_upsert", {
            name, barcode: row.barcode, category_id: row.category_id, base_unit_id: unit?.id, base_unit_uuid: unit?.client_uuid,
            ...currencyFields, initial_stock_qty: row.stock_qty, min_stock: row.min_stock, warehouse_location: row.warehouse_location,
          });
        });
      }
      toast("Mahsulot saqlandi");
      onDone();
    });

  const adjust = async (kind: "count" | "write-off") => {
    const raw = await ask({
      title: kind === "count" ? "Ombor sanog'i" : "Hisobdan chiqarish",
      text: `${product!.name}. Tizimda: ${product!.stock_qty} ${product!.base_unit_name}`,
      label: kind === "count" ? "Haqiqiy sanalgan miqdor" : "Chiqariladigan miqdor",
      type: "number",
      ok: "Davom etish",
    });
    if (raw === null || raw.trim() === "") return;
    const value = parseNum(raw);
    const note = await ask({ title: "Izoh", label: "Masalan: yirtilgan, oylik sanoq" });
    if (note === null) return;
    run(async () => {
      if (kind === "count") await api("/inventory/inventory-counts/", "POST", { product: product!.id, actual_qty: value, note });
      else await api(`/inventory/products/${product!.id}/write-off/`, "POST", { quantity: value, note });
      toast("Qoldiq yangilandi");
      onDone();
    });
  };

  const remove = async () => {
    if (!(await confirmAsk("Mahsulot o'chirilsinmi?", `${product!.name}. Savdo tarixi saqlanadi.`))) return;
    run(async () => {
      await api(`/inventory/products/${product!.id}/`, "DELETE");
      toast("Mahsulot o'chirildi");
      onDone();
    });
  };

  return (
    <Sheet title={product ? "Mahsulotni tahrirlash" : "Yangi mahsulot"} onClose={onClose}>
      <Field label="Nomi">
        <input value={form.name} onChange={set("name")} placeholder="Masalan: Mahsulot nomi" className={inputCls} />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Shtrix-kod">
          <div className="flex gap-1.5">
            <input value={form.barcode} onChange={set("barcode")} className={inputCls} />
            <button type="button" aria-label="Skanerlash" onClick={() => setScanning(true)} className="px-2.5 rounded-xl bg-slate-900 text-white">
              <ScanLine className="w-4 h-4" />
            </button>
          </div>
        </Field>
        <Field label="Ombordagi joyi">
          <input value={form.warehouse_location} onChange={set("warehouse_location")} placeholder="A-01" className={inputCls} />
        </Field>
        <Field label="Asosiy birlik">
          <select value={form.unit} onChange={set("unit")} disabled={Boolean(product)} className={inputCls}>
            {units.map((u) => (
              <option key={u.client_uuid} value={u.short_name}>
                {u.name} ({u.short_name})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Kategoriya">
          <select value={form.category} onChange={(e) => pickCategory(e.target.value)} className={inputCls}>
            <option value="">Tanlanmagan</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="new">+ Yangi kategoriya...</option>
          </select>
        </Field>
        {(canCost || !product) && (
          <div className="col-span-2 flex items-center justify-between gap-2 pt-1">
            <span className="text-xs font-semibold text-slate-600">Narx valyutasi:</span>
            <div className="flex gap-1.5">
              <Chip active={!isUsd} onClick={() => switchCurrency("UZS")}>
                So&apos;m (UZS)
              </Chip>
              <Chip active={isUsd} onClick={() => switchCurrency("USD")}>
                Dollar ($)
              </Chip>
            </div>
          </div>
        )}
        {isUsd && (
          <div className="col-span-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            Kurs: <b>1 $ = {formatUZS(usdRate)}</b>
            {parseNum(form.sell_price) > 0 && (
              <span> · Sotish: <b>{formatUZS(parseNum(form.sell_price) * usdRate)}</b></span>
            )}
          </div>
        )}
        {(canCost || !product) && (
          <Field label={isUsd ? "Kelish narxi ($)" : "Kelish narxi (so'm)"}>
            <NumInput value={form.cost_price} onChange={set("cost_price")} />
          </Field>
        )}
        <Field label={isUsd ? "Sotish narxi ($)" : "Sotish narxi (so'm)"}>
          <NumInput value={form.sell_price} onChange={set("sell_price")} />
        </Field>
        <Field label={isUsd ? "Ulgurji narx ($, ixtiyoriy)" : "Ulgurji narx (ixtiyoriy)"}>
          <NumInput value={form.wholesale_price} onChange={set("wholesale_price")} />
        </Field>
        <Field label="Minimal qoldiq">
          <NumInput value={form.min_stock} onChange={set("min_stock")} />
        </Field>
        {!product && (
          <Field label="Boshlang'ich qoldiq">
            <NumInput value={form.stock_qty} onChange={set("stock_qty")} placeholder="0" />
          </Field>
        )}
      </div>
      <Btn disabled={busy} onClick={save}>
        {busy ? "Saqlanmoqda..." : "Saqlash"}
      </Btn>
      {product?.id && (
        <>
          <Conversions product={product} units={units} onDone={onDone} />
          <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100">
            <Btn small tone="gray" onClick={() => adjust("count")}>
              Sanoq
            </Btn>
            <Btn small tone="gray" onClick={() => adjust("write-off")}>
              Hisobdan chiqarish
            </Btn>
            <Btn small tone="red" onClick={remove}>
              O&apos;chirish
            </Btn>
          </div>
        </>
      )}
      {scanning && (
        <Scanner
          onClose={() => setScanning(false)}
          onCode={(code) => {
            setScanning(false);
            setForm((f) => ({ ...f, barcode: code }));
          }}
        />
      )}
    </Sheet>
  );
}

function Conversions({ product, units, onDone }: { product: LocalProduct; units: LocalUnit[]; onDone: () => void }) {
  const options = units.filter((u) => u.id && u.id !== product.base_unit_id);
  const [unit, setUnit] = useState("");
  const [mult, setMult] = useState("");
  const [price, setPrice] = useState("");
  const { busy, run } = useBusy();

  const add = () =>
    run(async () => {
      if (!unit || parseNum(mult) <= 0) throw new Error("Birlik va miqdorni kiriting");
      await api(`/inventory/products/${product.id}/add-conversion/`, "POST", {
        from_unit: Number(unit),
        multiplier_to_base: parseNum(mult),
        sell_price_override: price.trim() ? parseNum(price) : null,
      });
      toast("Birlik qo'shildi");
      onDone();
    });

  return (
    <div className="pt-3 border-t border-slate-100 space-y-2">
      <div className="text-xs font-bold text-slate-500">Qo&apos;shimcha birliklar (pachka, quti...)</div>
      {product.conversions.map((c) => (
        <div key={c.from_unit} className="flex items-center justify-between text-sm bg-slate-50 rounded-xl px-3 py-2">
          <span>
            1 {c.from_unit_name} = {c.multiplier_to_base} {product.base_unit_name} ·{" "}
            {formatUZS(c.sell_price_override ?? c.multiplier_to_base * product.sell_price)}
          </span>
          <button
            type="button"
            aria-label="Birlikni o'chirish"
            onClick={() =>
              run(async () => {
                await api(`/inventory/products/${product.id}/remove-conversion/`, "POST", { id: c.id });
                onDone();
              })
            }
            className="text-rose-500"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
      <div className="grid grid-cols-3 gap-2">
        <select aria-label="Birlik" value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
          <option value="">Birlik</option>
          {options.map((u) => (
            <option key={u.id} value={u.id}>
              {u.short_name}
            </option>
          ))}
        </select>
        <NumInput value={mult} onChange={(e) => setMult(e.target.value)} placeholder={`Nechta ${product.base_unit_name}`} />
        <NumInput value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Narxi" />
      </div>
      <Btn small tone="gray" disabled={busy} onClick={add}>
        Birlik qo&apos;shish
      </Btn>
    </div>
  );
}

function StockInSheet({ initial, products, canPay, onClose, onDone }: { initial: LocalProduct | null; products: LocalProduct[]; canPay: boolean; onClose: () => void; onDone: () => void }) {
  const { lines, total: rawTotal, editor } = useItemLines(products, initial);
  const usdRate = Number(getShopMeta()?.usd_rate || 12900);
  const [costCurrency, setCostCurrency] = useState<"UZS" | "USD">("UZS");
  const isUsd = costCurrency === "USD";
  const mult = isUsd ? usdRate : 1;
  const total = round2(rawTotal * mult);

  const [suppliers, setSuppliers] = useState<LocalSupplier[]>([]);
  const [supplier, setSupplier] = useState("");
  const [payMode, setPayMode] = useState<"FULL" | "NASIYA" | "NONE">(canPay ? "FULL" : "NONE");
  const [partialPaid, setPartialPaid] = useState("0");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [balance, setBalance] = useState<{ cash_balance: number; card_balance: number } | null>(null);
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();

  useEffect(() => {
    db.suppliers.orderBy("name").toArray().then(setSuppliers);
    if (canPay) {
      api<{ cash_balance: number; card_balance: number }>("/sales/cashbox/balance/").then(setBalance).catch(() => setBalance(null));
    }
  }, [canPay]);

  const paidNum = payMode === "FULL" ? total : payMode === "NASIYA" ? round2(parseNum(partialPaid)) : 0;
  const debtNum = payMode === "NASIYA" ? round2(Math.max(0, total - paidNum)) : 0;
  const save = () =>
    run(async () => {
      if (!lines.length || lines.some((l) => l.qtyNum <= 0 || l.costNum <= 0)) throw new Error("Har bir tovar uchun miqdor va kelish narxini kiriting");
      if (payMode === "NASIYA") {
        if (!supplier) throw new Error("Nasiyaga kirim qilish uchun ta'minotchini tanlang");
        if (paidNum < 0 || paidNum > total) throw new Error("To'langan summa 0 dan jami summagacha bo'lsin");
      }
      const chosenSupplier = suppliers.find((s) => s.client_uuid === supplier) || null;
      const stock: Record<string, number> = {};
      for (const l of lines) stock[l.uuid] = round3((stock[l.uuid] || 0) + l.qtyNum * l.multiplier);
      await db.transaction("rw", [db.products, db.suppliers, db.sync_queue], async () => {
        for (const l of lines) {
          const current = await db.products.get(l.uuid);
          if (!current) continue;
          const uzsUnitCost = round2(l.costNum * mult);
          await db.products.update(l.uuid, {
            stock_qty: round3(current.stock_qty + l.qtyNum * l.multiplier),
            ...(current.cost_price !== null ? { cost_price: round2(uzsUnitCost / l.multiplier) } : {}),
          });
        }
        if (chosenSupplier && payMode === "NASIYA" && debtNum > 0) {
          const curSup = await db.suppliers.get(chosenSupplier.client_uuid);
          if (curSup) await db.suppliers.update(chosenSupplier.client_uuid, { balance: round2(curSup.balance + debtNum) });
        }
        await enqueueOp(
          makeUuid(),
          "stock_in_create",
          {
            supplier_id: chosenSupplier?.id ?? null,
            supplier_uuid: chosenSupplier?.client_uuid ?? null,
            paid_amount: payMode === "NONE" ? null : paidNum,
            payment_method: method,
            note: (note.trim() || "Kirim") + (isUsd ? ` (kurs: ${usdRate})` : ""),
            occurred_at: new Date().toISOString(),
            items: lines.map((l) => ({
              product_id: l.product.id,
              product_uuid: l.uuid,
              unit_id: l.unitId,
              quantity: l.qtyNum,
              unit_cost: round2(l.costNum * mult),
            })),
          },
          { stock_delta: stock }
        );
      });
      toast(payMode === "NASIYA" && debtNum > 0 ? `Kirim saqlandi (qarz: ${formatUZS(debtNum)})` : "Kirim saqlandi");
      onDone();
    });

  return (
    <Sheet title="Kirim hujjati" onClose={onClose}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-semibold text-slate-600">Kelish narxi valyutasi:</span>
        <div className="flex gap-1.5">
          <Chip active={!isUsd} onClick={() => setCostCurrency("UZS")}>So&apos;m (UZS)</Chip>
          <Chip active={isUsd} onClick={() => setCostCurrency("USD")}>Dollar ($)</Chip>
        </div>
      </div>
      {isUsd && (
        <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          Narxlarni <b>$ (USD)</b> da kiriting · Kurs: <b>1 $ = {formatUZS(usdRate)}</b> · Jami: <b>${rawTotal.toFixed(2)} = {formatUZS(total)}</b>
        </div>
      )}
      {editor}
      <Field label={payMode === "NASIYA" ? "Ta'minotchi (majburiy) *" : "Ta'minotchi (ixtiyoriy)"}>
        <select value={supplier} onChange={(e) => setSupplier(e.target.value)} className={inputCls}>
          <option value="">Tanlanmagan</option>
          {suppliers.map((s) => (
            <option key={s.client_uuid} value={s.client_uuid}>
              {s.name}{s.balance > 0 ? ` (qarzimiz: ${formatUZS(s.balance)})` : ""}
            </option>
          ))}
        </select>
      </Field>

      {canPay && (
        <div className="space-y-2.5 p-3 rounded-2xl bg-slate-50 border border-slate-200/80">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-slate-700">Hisob-kitob turi</span>
            {balance && (
              <span className="text-[11px] text-slate-500">
                Kassa: <b>{formatUZS(balance.cash_balance)}</b> · Karta: <b>{formatUZS(balance.card_balance)}</b>
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              ["FULL", "To'liq to'lash"],
              ["NASIYA", "Nasiya / Qisman"],
              ["NONE", "Kassasiz"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPayMode(key)}
                className={`py-2 px-2 rounded-xl text-xs font-bold border transition ${
                  payMode === key ? "bg-brand-600 text-white border-brand-600 shadow-sm" : "bg-white text-slate-600 border-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {payMode === "NASIYA" && (
            <div className="space-y-2 pt-1">
              <Field label="Hozir to'langan summa (0 bo'lsa to'liq nasiya)">
                <NumInput value={partialPaid} onChange={(e) => setPartialPaid(e.target.value)} placeholder="0" />
              </Field>
            </div>
          )}

          {payMode !== "NONE" && (payMode === "FULL" || paidNum > 0) && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-slate-600">Qaysi hisobdan chiqsin?</span>
              <div className="flex gap-1.5">
                <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>Naqd kassa</Chip>
                <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>Karta / Hisob</Chip>
              </div>
            </div>
          )}

          {payMode === "NONE" && (
            <p className="text-[11px] text-slate-500">
              Pul kassadan yechilmaydi va ta&apos;minotchiga qarz yozilmaydi (faqat ombor qoldig&apos;i ko&apos;payadi).
            </p>
          )}
        </div>
      )}

      <Field label="Izoh">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Masalan: Toshkent omboridan partiya #4" className={inputCls} />
      </Field>

      <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1 text-sm">
        <div className="flex justify-between">
          <span className="text-slate-500">Jami kirim:</span>
          <b>{formatUZS(total)}</b>
        </div>
        {canPay && payMode !== "NONE" && (
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">Hozir kassadan ({method === "CASH" ? "Naqd" : "Karta"}):</span>
            <b className="text-emerald-700">{formatUZS(paidNum)}</b>
          </div>
        )}
        {canPay && payMode === "NASIYA" && debtNum > 0 && (
          <div className="flex justify-between text-xs font-bold text-rose-600 pt-1 border-t border-slate-200/70">
            <span>Ta&apos;minotchiga qarzga yoziladi:</span>
            <span>{formatUZS(debtNum)}</span>
          </div>
        )}
      </div>

      <Btn tone="green" disabled={busy || !lines.length} onClick={save}>
        {busy ? "Saqlanmoqda..." : "Omborga qo'shish"}
      </Btn>
    </Sheet>
  );
}

function ImportSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [result, setResult] = useState<{ created: number; updated: number; errors: string[] } | null>(null);
  const { busy, run } = useBusy();

  const upload = () =>
    run(async () => {
      const file = fileRef.current?.files?.[0];
      if (!file) throw new Error("Excel faylni tanlang");
      const body = new FormData();
      body.append("file", file);
      setResult(await api("/inventory/products/import-excel/", "POST", body));
      onDone();
    });

  return (
    <Sheet title="Exceldan yuklash" onClose={onClose}>
      <p className="text-sm text-slate-600">
        Shablonni to&apos;ldirib yuklang. Shtrix-kodi yoki nomi mos kelgan mahsulotning narxi yangilanadi, qoldig&apos;iga tegilmaydi.
      </p>
      <Btn tone="gray" disabled={busy} onClick={() => run(async () => saveBlob(await (await apiRaw("/inventory/products/import-template/")).blob(), "mahsulotlar_shablon.xlsx"))}>
        Shablonni olish
      </Btn>
      <input ref={fileRef} type="file" accept=".xlsx" aria-label="Excel fayl" className="w-full text-sm" />
      <Btn disabled={busy} onClick={upload}>
        {busy ? "Yuklanmoqda..." : "Yuklash"}
      </Btn>
      {result && (
        <div className="p-3 rounded-xl bg-slate-50 text-sm space-y-1">
          <div>
            Yangi: <b>{result.created}</b>, yangilandi: <b>{result.updated}</b>, xato: <b>{result.errors.length}</b>
          </div>
          {result.errors.slice(0, 20).map((e) => (
            <div key={e} className="text-xs text-rose-600">
              {e}
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
}
