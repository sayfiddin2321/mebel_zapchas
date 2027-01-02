import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Camera, FileDown, FileUp, ImagePlus, MapPin, PackagePlus, Pencil, Scale, ScanLine, Search, Sparkles, Tag, Trash2, Zap } from "lucide-react";
import { db, enqueueOp, enqueueUpsert, makeUuid, type LocalCategory, type LocalProduct, type LocalSupplier, type LocalUnit } from "../lib/db";
import { api, apiRaw } from "../lib/api";
import { can, getShopMeta, syncWithServer, type AuthUser } from "../lib/sync";
import { saveBlob } from "../lib/files";
import { addDays, formatUZS, localDate, matchesSearch, parseNum, round2, round3 } from "../lib/util";
import { ask, Btn, Chip, confirmAsk, Empty, Field, inputCls, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import AIInvoiceSheet from "../components/AIInvoiceSheet";
import LabelPrintSheet from "../components/LabelPrintSheet";
import { useItemLines } from "../components/ItemLines";
import Scanner from "../components/Scanner";
import { findByCode, looksMisread, misreadWarning, normalizeBarcode, splitExtra } from "../lib/barcode";
import { generateInternalEan13 } from "../lib/barcodeSvg";
import { lookupCatalog, sourceLabel } from "../lib/catalog";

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
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [category, setCategory] = useState<number | null>(null);
  const [editing, setEditing] = useState<LocalProduct | "new" | null>(null);
  const [stockIn, setStockIn] = useState<LocalProduct | "empty" | null>(null);
  const [importing, setImporting] = useState(false);
  const [aiInvoice, setAiInvoice] = useState(false);
  const [invScan, setInvScan] = useState(false);
  const [labelPrint, setLabelPrint] = useState<LocalProduct | "empty" | null>(null);

  const canManage = can(user, "can_manage_products");
  const canStockIn = can(user, "can_stock_in");
  const canCost = can(user, "can_view_cost_price");
  const aiEnabled = getShopMeta()?.ai_enabled !== false;

  useEffect(() => {
    Promise.all([db.products.orderBy("name").toArray(), db.units.toArray(), db.categories.orderBy("name").toArray()]).then(([p, u, c]) => {
      setProducts(p);
      setUnits(u);
      setCategories(c);
    });
  }, [refreshTick]);

  const expLimit = addDays(7);
  const expiringCount = useMemo(
    () => products.filter((p) => p.expiry_date && p.expiry_date <= expLimit && p.stock_qty > 0).length,
    [products, expLimit]
  );

  const filtered = useMemo(() => {
    return products.filter(
      (p) =>
        (!lowOnly || p.stock_qty <= p.min_stock) &&
        (!expiringOnly || Boolean(p.expiry_date && p.expiry_date <= expLimit && p.stock_qty > 0)) &&
        (category === null || p.category_id === category) &&
        matchesSearch(`${p.name} ${p.barcode} ${p.extra_barcodes || ""} ${p.warehouse_location} ${p.attributes_note || ""}`, query)
    );
  }, [products, query, lowOnly, expiringOnly, expLimit, category]);
  const { shown, more } = useLimited(filtered, `${query}${lowOnly}${expiringOnly}${category}`);

  const done = () => {
    setEditing(null);
    setStockIn(null);
    setImporting(false);
    setAiInvoice(false);
    onDataChanged();
  };

  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <div className="flex gap-2">
        <SearchBox value={query} onChange={setQuery} placeholder="Mahsulot, shtrix-kod yoki joy (A-01)..." />
        <button
          type="button"
          onClick={() => setInvScan(true)}
          title="Shtrix-kod orqali topish"
          className="px-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs inline-flex items-center gap-1.5 shrink-0 shadow-sm active:scale-[0.98] transition"
        >
          <ScanLine className="w-4 h-4" />
          <span className="hidden sm:inline">Skaner</span>
        </button>
      </div>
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
        {canStockIn && aiEnabled && (
          <Btn small onClick={() => setAiInvoice(true)}>
            <Sparkles className="w-4 h-4" /> AI Faktura
          </Btn>
        )}
        <Btn small tone="gray" onClick={() => setLabelPrint("empty")}>
          <Tag className="w-4 h-4" /> Sennik / Etiketka
        </Btn>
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
        {products.some((p) => /^(kg|кг)$/i.test(p.base_unit_name)) && (
          <Btn
            small
            tone="gray"
            onClick={async () => {
              try {
                const res = await apiRaw("/inventory/scale-plu-export/");
                saveBlob(await res.blob(), "savdopos_tarozi_plu.csv");
                toast("Tarozi PLU ro'yxati yuklandi");
                // Yangi berilgan PLU raqamlari telefonga ham tushsin, aks holda kassa yorliqni tanimaydi
                await syncWithServer();
              } catch {
                toast("Yuklash uchun internet kerak", true);
              }
            }}
          >
            <Scale className="w-4 h-4" /> Tarozi PLU
          </Btn>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip active={lowOnly} onClick={() => setLowOnly(!lowOnly)}>
          Kam qolgan ({products.filter((p) => p.stock_qty <= p.min_stock).length})
        </Chip>
        {expiringCount > 0 && (
          <Chip active={expiringOnly} onClick={() => setExpiringOnly(!expiringOnly)}>
            Muddati yaqin ({expiringCount})
          </Chip>
        )}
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
                        <div className="flex items-center gap-2.5 min-w-0">
                          {p.image_url && (
                            <img
                              src={p.image_url}
                              alt={p.name}
                              loading="lazy"
                              className="w-9 h-9 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-50"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 leading-tight flex items-center gap-1.5 flex-wrap">
                              <span>{p.name}</span>
                              {p.is_quick_item && <Zap className="w-3.5 h-3.5 fill-amber-400 text-amber-600 shrink-0" />}
                              {p.attributes_note && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 text-[10px] font-semibold">
                                  {p.attributes_note}
                                </span>
                              )}
                              {p.expiry_date && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    p.expiry_date < localDate()
                                      ? "bg-rose-100 text-rose-700"
                                      : p.expiry_date <= expLimit
                                        ? "bg-amber-100 text-amber-800"
                                        : "bg-slate-100 text-slate-500"
                                  }`}
                                >
                                  Srok: {p.expiry_date.split("-").reverse().join(".")}
                                </span>
                              )}
                            </div>
                            {p.barcode && <div className="text-[11px] font-mono text-slate-400 mt-0.5">#{p.barcode}</div>}
                          </div>
                        </div>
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
                            <Btn small tone="gray" aria-label="Sennik" title="Shtrix-kod yorlig'i (Sennik)" onClick={() => setLabelPrint(p)}>
                              <Tag className="w-3.5 h-3.5" />
                            </Btn>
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
      {stockIn && (
        <StockInSheet
          initial={stockIn === "empty" ? null : stockIn}
          products={products}
          units={units}
          categories={categories}
          canManage={canManage}
          canPay={can(user, "can_manage_expenses")}
          onClose={() => setStockIn(null)}
          onDone={done}
        />
      )}
      {importing && <ImportSheet onClose={() => setImporting(false)} onDone={onDataChanged} />}
      {aiInvoice && <AIInvoiceSheet products={products} onClose={() => setAiInvoice(false)} onDone={done} />}
      {labelPrint && (
        <LabelPrintSheet
          initial={labelPrint === "empty" ? null : labelPrint}
          products={products}
          onClose={() => setLabelPrint(null)}
          onProductsUpdated={onDataChanged}
        />
      )}
      {invScan && (
        <Scanner
          onClose={() => setInvScan(false)}
          onCode={(code) => {
            setInvScan(false);
            setQuery(code);
          }}
        />
      )}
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
    extra_barcodes: splitExtra(product?.extra_barcodes).join(", "),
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
    expiry_date: product?.expiry_date ?? "",
    is_quick_item: Boolean(product?.is_quick_item),
    attributes_note: product?.attributes_note ?? "",
    image_url: product?.image_url ?? "",
  });
  const [scanning, setScanning] = useState(false);
  const photoRef = useRef<HTMLInputElement>(null);
  const uploadImgRef = useRef<HTMLInputElement>(null);
  const { busy, run } = useBusy();
  const aiEnabled = getShopMeta()?.ai_enabled !== false;

  const lookupByBarcode = (rawCode: string) => {
    const code = normalizeBarcode(rawCode);
    if (!code) return;
    run(async () => {
      const res = await lookupCatalog(code);
      if (!res.found) {
        toast("Bu shtrix-kod bazada topilmadi — nomini qo'lda kiriting yoki rasmdan AI bilan to'ldiring", true);
        return;
      }
      if (res.in_shop && !product) {
        toast(`Bu shtrix-kod do'koningizda allaqachon bor: ${res.name}`, true);
        return;
      }
      setForm((f) => ({
        ...f,
        barcode: code,
        name: res.name || f.name,
        category: res.category_id ? String(res.category_id) : f.category,
        unit: !product && res.unit_short ? res.unit_short : f.unit,
        image_url: res.image_url || f.image_url,
      }));
      toast(`${sourceLabel(res.source)}: ${res.name}`);
    });
  };

  const uploadProductPhoto = (file: File | undefined) => {
    if (!file) return;
    run(async () => {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api<{ image_url: string }>("/inventory/upload-image/", "POST", fd);
      setForm((f) => ({ ...f, image_url: res.image_url }));
      toast("Mahsulot rasmi yuklandi");
    });
  };

  const identifyFromPhoto = (file: File | undefined) => {
    if (!file) return;
    run(async () => {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api<{
        name: string;
        category_id: number | null;
        unit_short: string;
        barcode: string;
        attributes_note: string;
      }>("/ai/identify-product/", "POST", fd);
      setForm((f) => ({
        ...f,
        name: res.name || f.name,
        category: res.category_id ? String(res.category_id) : f.category,
        unit: !product && res.unit_short ? res.unit_short : f.unit,
        barcode: res.barcode || f.barcode,
        attributes_note: res.attributes_note || f.attributes_note,
      }));
      toast("AI mahsulot ma'lumotlarini to'ldirdi!");
    });
  };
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

      const cleanBarcode = normalizeBarcode(form.barcode);
      const extraCodes = splitExtra(form.extra_barcodes).filter((c) => c !== cleanBarcode);
      const extraText = extraCodes.length ? `,${extraCodes.join(",")},` : "";
      const others = (await db.products.toArray()).filter((p) => p.client_uuid !== product?.client_uuid);
      for (const code of [cleanBarcode, ...extraCodes]) {
        // Oldin saqlangan kod haqida qayta so'ralmaydi
        if (looksMisread(code) && !(product && findByCode([product], code)) && !(await confirmAsk(...misreadWarning(code)))) return;
        const owner = findByCode(others, code);
        if (owner) throw new Error(`${code} shtrix-kodi "${owner.name}"da bor`);
      }

      if (product) {
        const catId = form.category ? Number(form.category) : null;
        await db.transaction("rw", [db.products, db.sync_queue], async () => {
          await db.products.update(product.client_uuid, {
            name,
            barcode: cleanBarcode,
            extra_barcodes: extraText,
            warehouse_location: form.warehouse_location.trim(),
            expiry_date: form.expiry_date || null,
            is_quick_item: form.is_quick_item,
            attributes_note: form.attributes_note.trim(),
            image_url: form.image_url.trim(),
            category_id: catId,
            min_stock: parseNum(form.min_stock),
            ...currencyFields,
            updated_at: new Date().toISOString(),
          });
          await enqueueUpsert(product.client_uuid, "product_upsert", {
            name,
            barcode: cleanBarcode,
            extra_barcodes: extraText,
            category_id: catId,
            min_stock: parseNum(form.min_stock),
            warehouse_location: form.warehouse_location.trim(),
            expiry_date: form.expiry_date || null,
            is_quick_item: form.is_quick_item,
            attributes_note: form.attributes_note.trim(),
            image_url: form.image_url.trim(),
            ...currencyFields,
          });
        });
      } else {
        const unit = units.find((u) => u.short_name === form.unit);
        const uuid = makeUuid();
        const row: LocalProduct = {
          client_uuid: uuid,
          name,
          barcode: cleanBarcode,
          extra_barcodes: extraText,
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
          expiry_date: form.expiry_date || null,
          is_quick_item: form.is_quick_item,
          attributes_note: form.attributes_note.trim(),
          image_url: form.image_url.trim(),
          conversions: [],
          updated_at: new Date().toISOString(),
        };
        await db.transaction("rw", [db.products, db.sync_queue], async () => {
          await db.products.add(row);
          await enqueueOp(uuid, "product_upsert", {
            name, barcode: row.barcode, extra_barcodes: extraText, category_id: row.category_id, base_unit_id: unit?.id, base_unit_uuid: unit?.client_uuid,
            ...currencyFields, initial_stock_qty: row.stock_qty, min_stock: row.min_stock, warehouse_location: row.warehouse_location,
            expiry_date: row.expiry_date, is_quick_item: row.is_quick_item, attributes_note: row.attributes_note, image_url: row.image_url,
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
      <input
        ref={uploadImgRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          uploadProductPhoto(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="flex items-center gap-3">
        {form.image_url ? (
          <img src={form.image_url} alt="" className="w-16 h-16 rounded-2xl object-cover border border-slate-200 shrink-0 bg-slate-50" />
        ) : (
          <div className="w-16 h-16 rounded-2xl border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-slate-400 shrink-0">
            <ImagePlus className="w-6 h-6" />
          </div>
        )}
        <div className="flex-1 flex flex-wrap gap-1.5">
          <Btn small tone="gray" disabled={busy} onClick={() => uploadImgRef.current?.click()}>
            <ImagePlus className="w-3.5 h-3.5" /> {form.image_url ? "Rasmni almashtirish" : "Rasm yuklash"}
          </Btn>
          {!product && aiEnabled && (
            <>
              <input
                ref={photoRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  identifyFromPhoto(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Btn small tone="gray" disabled={busy} onClick={() => photoRef.current?.click()}>
                <Camera className="w-3.5 h-3.5 text-brand-600" /> {busy ? "AI..." : "AI rasmdan to'ldirish"}
              </Btn>
            </>
          )}
        </div>
      </div>
      <Field label="Nomi">
        <input value={form.name} onChange={set("name")} placeholder="Masalan: Mahsulot nomi" className={inputCls} />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Shtrix-kod (avto-qidiruv)">
          <div className="flex gap-1">
            <input value={form.barcode} onChange={set("barcode")} placeholder="5449000054227" className={inputCls} />
            <button
              type="button"
              aria-label="Bazadan topish"
              title="Shtrix-kod bo'yicha nom va rasmni bazadan topish"
              disabled={busy || !form.barcode.trim()}
              onClick={() => lookupByBarcode(form.barcode)}
              className="px-2.5 rounded-xl bg-brand-600 text-white disabled:opacity-40"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Kod yaratish"
              title="Standart 200... shtrix-kod yaratish"
              onClick={async () => {
                const all = await db.products.toArray();
                const used = new Set(all.flatMap((p) => [p.barcode, ...splitExtra(p.extra_barcodes)]).filter(Boolean));
                const code = generateInternalEan13(used);
                setForm((f) => ({ ...f, barcode: code }));
                toast(`Shtrix-kod yaratildi: ${code}`);
              }}
              className="px-2.5 rounded-xl bg-emerald-600 text-white"
            >
              <Sparkles className="w-4 h-4" />
            </button>
            <button type="button" aria-label="Skanerlash" onClick={() => setScanning(true)} className="px-2.5 rounded-xl bg-slate-900 text-white">
              <ScanLine className="w-4 h-4" />
            </button>
          </div>
        </Field>
        <Field label="Boshqa shtrix-kodlari (bo'lsa)">
          <input value={form.extra_barcodes} onChange={set("extra_barcodes")} placeholder="vergul bilan" className={inputCls} />
        </Field>
        <Field label="Ombordagi joyi">
          <input value={form.warehouse_location} onChange={set("warehouse_location")} placeholder="A-01" className={inputCls} />
        </Field>
        <Field label="Yaroqlilik muddati (ixtiyoriy)">
          <input type="date" value={form.expiry_date} onChange={set("expiry_date")} className={inputCls} />
        </Field>
        <Field label="O'lcham / Rang / IMEI">
          <input value={form.attributes_note} onChange={set("attributes_note")} placeholder="XL, Qora yoki IMEI" className={inputCls} />
        </Field>
        <label className="col-span-2 flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-amber-50/80 border border-amber-200/80 text-xs font-semibold text-amber-950 cursor-pointer">
          <input
            type="checkbox"
            className="w-4 h-4 accent-brand-600"
            checked={form.is_quick_item}
            onChange={(e) => setForm({ ...form, is_quick_item: e.target.checked })}
          />
          <Zap className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          Tez tugma (kassada 1 bosishda chiqadi — Non, Sut, Paket...)
        </label>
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
            if (!product) lookupByBarcode(code);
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

function StockInSheet({
  initial,
  products,
  units,
  categories,
  canManage,
  canPay,
  onClose,
  onDone,
}: {
  initial: LocalProduct | null;
  products: LocalProduct[];
  units: LocalUnit[];
  categories: LocalCategory[];
  canManage: boolean;
  canPay: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const usdRate = Number(getShopMeta()?.usd_rate || 12900);
  const [localProducts, setLocalProducts] = useState<LocalProduct[]>(products);
  const [costCurrency, setCostCurrency] = useState<"UZS" | "USD">("UZS");
  const isUsd = costCurrency === "USD";
  const mult = isUsd ? usdRate : 1;

  // Do'konda yo'q shtrix-kod skaner qilinganda 3 soniyada yaratib kirim ro'yxatiga qo'shish
  const [quickNew, setQuickNew] = useState<{
    barcode: string;
    name: string;
    unit: string;
    cost: string;
    sell: string;
    qty: string;
    image_url: string;
    source: string;
    loading: boolean;
  } | null>(null);

  const openQuickNew = (code: string) => {
    if (!canManage) {
      toast(`#${code} omborda topilmadi`, true);
      return;
    }
    setQuickNew({
      barcode: code,
      name: "",
      unit: units[0]?.short_name || "dona",
      cost: "",
      sell: "",
      qty: "1",
      image_url: "",
      source: "",
      loading: true,
    });
    lookupCatalog(code)
      .then((res) => {
        setQuickNew((cur) => {
          if (!cur || cur.barcode !== code) return cur;
          return {
            ...cur,
            loading: false,
            name: res.found && res.name ? res.name : cur.name,
            unit: res.found && res.unit_short && units.some((u) => u.short_name === res.unit_short) ? res.unit_short : cur.unit,
            image_url: res.found && res.image_url ? res.image_url : cur.image_url,
            source: res.found ? sourceLabel(res.source) : "",
          };
        });
      })
      .catch(() => setQuickNew((cur) => (cur ? { ...cur, loading: false } : null)));
  };

  const { lines, total: rawTotal, addOrIncrement, convertCurrency, editor } = useItemLines(localProducts, initial, {
    currency: costCurrency,
    usdRate,
    categories,
    onUnknownBarcode: openQuickNew,
  });
  const total = round2(rawTotal * mult);

  const switchCostCurrency = (next: "UZS" | "USD") => {
    if (next === costCurrency) return;
    convertCurrency(costCurrency, next);
    setCostCurrency(next);
  };

  const [suppliers, setSuppliers] = useState<LocalSupplier[]>([]);
  const [supplier, setSupplier] = useState("");
  const [payMode, setPayMode] = useState<"FULL" | "NASIYA" | "NONE">(canPay ? "FULL" : "NONE");
  const [partialPaid, setPartialPaid] = useState("0");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [balance, setBalance] = useState<{ cash_balance: number; card_balance: number } | null>(null);
  const [note, setNote] = useState("");
  const quickPhotoRef = useRef<HTMLInputElement | null>(null);
  const aiEnabled = getShopMeta()?.ai_enabled !== false && navigator.onLine;
  const { busy, run } = useBusy();

  const identifyQuickNewPhoto = (file: File | undefined) => {
    if (!file || !quickNew) return;
    run(async () => {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api<{ name: string; unit_short: string }>("/ai/identify-product/", "POST", fd);
      if (!res.name) throw new Error("Qadoqdan nom o'qilmadi — yaqinroqdan oling yoki qo'lda yozing");
      setQuickNew((cur) =>
        cur
          ? {
              ...cur,
              name: res.name,
              unit: res.unit_short && units.some((u) => u.short_name === res.unit_short) ? res.unit_short : cur.unit,
              source: "AI qadoqdan o'qidi",
            }
          : null
      );
      toast(`AI aniqladi: ${res.name}`);
    });
  };

  const searchQuickNewWeb = () => {
    if (!quickNew?.barcode) return;
    run(async () => {
      const res = await api<{ found: boolean; name?: string; source_title?: string }>("/ai/find-barcode/", "POST", {
        code: quickNew.barcode,
      });
      if (!res.found || !res.name) {
        toast("Internetda ham topilmadi — qadoqni rasmga oling yoki nomini yozing", true);
        return;
      }
      setQuickNew((cur) => (cur ? { ...cur, name: res.name || cur.name, source: `AI: ${res.source_title || "Internet"}` } : null));
      toast(`AI internetdan topdi: ${res.name}`);
    });
  };

  const saveQuickNewAndAdd = () =>
    run(async () => {
      if (!quickNew) return;
      const name = quickNew.name.trim();
      if (!name) throw new Error("Mahsulot nomini kiriting");
      const costInput = parseNum(quickNew.cost);
      const sellInput = parseNum(quickNew.sell);
      const qtyInput = Math.max(0.001, parseNum(quickNew.qty) || 1);
      if (costInput <= 0) throw new Error("Kelish narxini kiriting");
      if (sellInput <= 0) throw new Error("Sotish narxini kiriting");

      const costUzs = isUsd ? round2(costInput * usdRate) : costInput;
      const sellUzs = isUsd ? round2(sellInput * usdRate) : sellInput;
      const unitObj = units.find((u) => u.short_name === quickNew.unit);
      const uuid = makeUuid();
      const row: LocalProduct = {
        client_uuid: uuid,
        name,
        barcode: quickNew.barcode,
        extra_barcodes: "",
        category_id: null,
        base_unit_id: unitObj?.id,
        base_unit_name: quickNew.unit,
        price_currency: costCurrency,
        cost_price: costUzs,
        sell_price: sellUzs,
        wholesale_price: null,
        cost_price_usd: isUsd ? costInput : null,
        sell_price_usd: isUsd ? sellInput : null,
        wholesale_price_usd: null,
        stock_qty: 0,
        min_stock: 5,
        warehouse_location: "",
        expiry_date: null,
        is_quick_item: false,
        attributes_note: "",
        image_url: quickNew.image_url,
        conversions: [],
        updated_at: new Date().toISOString(),
      };
      await db.transaction("rw", [db.products, db.sync_queue], async () => {
        await db.products.add(row);
        await enqueueOp(uuid, "product_upsert", {
          name,
          barcode: row.barcode,
          extra_barcodes: "",
          category_id: null,
          base_unit_id: unitObj?.id,
          base_unit_uuid: unitObj?.client_uuid,
          price_currency: costCurrency,
          cost_price: costUzs,
          sell_price: sellUzs,
          cost_price_usd: isUsd ? costInput : null,
          sell_price_usd: isUsd ? sellInput : null,
          initial_stock_qty: 0,
          min_stock: 5,
          image_url: row.image_url,
        });
      });
      setLocalProducts((prev) => [row, ...prev]);
      addOrIncrement(row, qtyInput, String(costInput));
      setQuickNew(null);
      toast(`"${name}" yaratildi va kirim ro'yxatiga qo'shildi!`);
    });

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
    <Sheet title="Kirim hujjati" wide onClose={onClose}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-semibold text-slate-600">Kelish narxi valyutasi:</span>
        <div className="flex gap-1.5">
          <Chip active={!isUsd} onClick={() => switchCostCurrency("UZS")}>So&apos;m (UZS)</Chip>
          <Chip active={isUsd} onClick={() => switchCostCurrency("USD")}>Dollar ($)</Chip>
        </div>
      </div>
      {isUsd && (
        <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          Narxlarni <b>$ (USD)</b> da kiriting · Kurs: <b>1 $ = {formatUZS(usdRate)}</b> · Jami: <b>${rawTotal.toFixed(2)} = {formatUZS(total)}</b>
        </div>
      )}

      {quickNew && (
        <div className="p-3.5 rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-emerald-950">
              Yangi shtrix-kod: <span className="font-mono">#{quickNew.barcode}</span>
              {quickNew.loading && <span className="ml-2 text-emerald-700 font-normal">Bazadan qidirilmoqda...</span>}
              {!quickNew.loading && quickNew.source && <span className="ml-2 text-emerald-700 font-normal">({quickNew.source})</span>}
            </div>
            <button type="button" onClick={() => setQuickNew(null)} className="text-xs font-bold text-slate-500 hover:text-slate-800">
              Yopish
            </button>
          </div>
          {aiEnabled && (
            <div className="flex flex-wrap gap-2">
              <input
                ref={quickPhotoRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  identifyQuickNewPhoto(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Btn small tone="gray" disabled={busy} onClick={() => quickPhotoRef.current?.click()}>
                <Camera className="w-3.5 h-3.5 text-brand-600" /> {busy ? "AI..." : "AI qadoqdan o'qish"}
              </Btn>
              <Btn small tone="gray" disabled={busy} onClick={searchQuickNewWeb}>
                <Sparkles className="w-3.5 h-3.5 text-blue-600" /> AI Internetdan topish
              </Btn>
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="col-span-2">
              <Field label="Mahsulot nomi *">
                <input
                  value={quickNew.name}
                  onChange={(e) => setQuickNew({ ...quickNew, name: e.target.value })}
                  placeholder="Masalan: Pepsi 1.5L"
                  className={inputCls}
                />
              </Field>
            </div>
            <Field label="Birlik">
              <select value={quickNew.unit} onChange={(e) => setQuickNew({ ...quickNew, unit: e.target.value })} className={inputCls}>
                {units.map((u) => (
                  <option key={u.client_uuid} value={u.short_name}>
                    {u.short_name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Kirim miqdori">
              <NumInput value={quickNew.qty} onChange={(e) => setQuickNew({ ...quickNew, qty: e.target.value })} />
            </Field>
            <div className="col-span-1 sm:col-span-2">
              <Field label={`Kelish narxi (${isUsd ? "$" : "so'm"}) *`}>
                <NumInput value={quickNew.cost} onChange={(e) => setQuickNew({ ...quickNew, cost: e.target.value })} placeholder="0" />
              </Field>
            </div>
            <div className="col-span-1 sm:col-span-2">
              <Field label={`Sotish narxi (${isUsd ? "$" : "so'm"}) *`}>
                <NumInput value={quickNew.sell} onChange={(e) => setQuickNew({ ...quickNew, sell: e.target.value })} placeholder="0" />
              </Field>
            </div>
          </div>
          <Btn small tone="green" disabled={busy} onClick={saveQuickNewAndAdd}>
            Mahsulot yaratib kirim ro&apos;yxatiga qo&apos;shish
          </Btn>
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
