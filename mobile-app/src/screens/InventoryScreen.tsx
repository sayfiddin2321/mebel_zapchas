import { useEffect, useState } from "react";
import { MapPin, PackagePlus, Plus, Search, ArrowDownToLine, X } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalProduct, type LocalUnit } from "../lib/db";
import { formatUZS } from "../lib/sync";
import { useGsapStagger } from "../lib/motion";

interface Props {
  onDataChanged: () => void;
  refreshTick: number;
  canViewCost: boolean;
}

export default function InventoryScreen({ onDataChanged, refreshTick, canViewCost }: Props) {
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [units, setUnits] = useState<LocalUnit[]>([]);
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [stockInProd, setStockInProd] = useState<LocalProduct | null>(null);

  const [form, setForm] = useState({
    name: "",
    barcode: "",
    warehouse_location: "",
    base_unit_name: "dona",
    cost_price: "",
    sell_price: "",
    stock_qty: "0",
    min_stock: "5",
  });

  const [inQty, setInQty] = useState("10");
  const [inCost, setInCost] = useState("");
  const [inNote, setInNote] = useState("");

  const ref = useGsapStagger([refreshTick]);

  useEffect(() => {
    Promise.all([db.products.orderBy("name").toArray(), db.units.toArray()]).then(([p, u]) => {
      setProducts(p);
      setUnits(u);
    });
  }, [refreshTick]);

  const filtered = products.filter((p) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.warehouse_location.toLowerCase().includes(q) ||
      p.barcode.toLowerCase().includes(q)
    );
  });

  async function handleAddProduct(e: React.FormEvent) {
    e.preventDefault();
    const clientUuid = makeUuid();
    const unitObj = units.find((u) => u.short_name === form.base_unit_name);
    const prod: LocalProduct = {
      client_uuid: clientUuid,
      name: form.name.trim(),
      barcode: form.barcode.trim(),
      base_unit_id: unitObj?.id,
      base_unit_name: form.base_unit_name,
      cost_price: Number(form.cost_price) || 0,
      sell_price: Number(form.sell_price) || 0,
      stock_qty: Number(form.stock_qty) || 0,
      min_stock: Number(form.min_stock) || 5,
      warehouse_location: form.warehouse_location.trim(),
      conversions: [],
      updated_at: new Date().toISOString(),
    };
    await db.products.put(prod);
    await enqueueOp(clientUuid, "product_upsert", {
      name: prod.name,
      barcode: prod.barcode,
      base_unit_id: unitObj?.id,
      base_unit_uuid: unitObj?.client_uuid,
      cost_price: prod.cost_price,
      sell_price: prod.sell_price,
      initial_stock_qty: prod.stock_qty,
      min_stock: prod.min_stock,
      warehouse_location: prod.warehouse_location,
    });
    setShowAdd(false);
    setForm({ name: "", barcode: "", warehouse_location: "", base_unit_name: "dona", cost_price: "", sell_price: "", stock_qty: "0", min_stock: "5" });
    onDataChanged();
  }

  async function handleStockIn(e: React.FormEvent) {
    e.preventDefault();
    if (!stockInProd) return;
    const qty = Number(inQty) || 0;
    const cost = Number(inCost) || stockInProd.cost_price || 0;
    if (qty <= 0) return;

    const opUuid = makeUuid();
    await db.products.update(stockInProd.client_uuid, {
      stock_qty: Number((stockInProd.stock_qty + qty).toFixed(3)),
      cost_price: cost,
    });
    await enqueueOp(opUuid, "stock_in_create", {
      note: inNote || "Kirim",
      items: [
        {
          product_id: stockInProd.id,
          product_uuid: stockInProd.client_uuid,
          unit_id: stockInProd.base_unit_id,
          quantity: qty,
          unit_cost: cost,
        },
      ],
    });
    setStockInProd(null);
    setInQty("10");
    setInCost("");
    setInNote("");
    onDataChanged();
  }

  return (
    <div ref={ref} className="p-4 pb-28 space-y-3">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Mahsulot yoki joy (A-01)..."
            className="w-full pl-10 pr-3 py-3 rounded-2xl bg-white border border-slate-200 text-sm"
          />
        </div>
        <button
          onClick={() => setShowAdd(true)}
          className="px-4 rounded-2xl bg-blue-600 text-white font-semibold text-sm flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" /> Qo&apos;shish
        </button>
      </div>

      <div className="space-y-2.5">
        {filtered.map((p) => {
          const low = p.stock_qty <= p.min_stock;
          return (
            <div
              key={p.client_uuid}
              className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-slate-900">{p.name}</div>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    {p.warehouse_location && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-semibold">
                        <MapPin className="w-3 h-3" /> {p.warehouse_location}
                      </span>
                    )}
                    {p.barcode && (
                      <span className="text-[11px] font-mono text-slate-400">#{p.barcode}</span>
                    )}
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-xl text-xs font-bold shrink-0 ${
                    low ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"
                  }`}
                >
                  {p.stock_qty} {p.base_unit_name}
                </span>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <div className="text-xs text-slate-500">
                  Sotish: <b className="text-slate-900">{formatUZS(p.sell_price)}</b>
                  {canViewCost && p.cost_price !== null && (
                    <span className="ml-2">· Kelish: {formatUZS(p.cost_price)}</span>
                  )}
                </div>
                <button
                  onClick={() => {
                    setStockInProd(p);
                    setInCost(String(p.cost_price ?? 0));
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 text-xs font-bold"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" /> Kirim
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Product Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end justify-center">
          <form onSubmit={handleAddProduct} className="w-full max-w-[480px] bg-white rounded-t-3xl p-5 space-y-3 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold flex items-center gap-2">
                <PackagePlus className="w-5 h-5 text-blue-600" /> Yangi mahsulot
              </h3>
              <button type="button" onClick={() => setShowAdd(false)} className="p-2 rounded-full bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Mahsulot nomi (masalan: Petlya GTV)" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
            <div className="grid grid-cols-2 gap-2.5">
              <input value={form.warehouse_location} onChange={(e) => setForm({ ...form, warehouse_location: e.target.value })} placeholder="Ombordagi joyi (A-01)" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
              <select value={form.base_unit_name} onChange={(e) => setForm({ ...form, base_unit_name: e.target.value })} className="w-full px-3 py-2.5 rounded-xl border text-sm">
                {(units.length ? units.map((u) => u.short_name) : ["dona", "kg", "pachka", "quti", "m", "l"]).map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <input type="number" required value={form.cost_price} onChange={(e) => setForm({ ...form, cost_price: e.target.value })} placeholder="Kelish narxi" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
              <input type="number" required value={form.sell_price} onChange={(e) => setForm({ ...form, sell_price: e.target.value })} placeholder="Sotish narxi" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <input type="number" value={form.stock_qty} onChange={(e) => setForm({ ...form, stock_qty: e.target.value })} placeholder="Boshlang'ich qoldiq" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
              <input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} placeholder="Shtrix-kod (ixtiyoriy)" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
            </div>
            <button type="submit" className="w-full py-3.5 rounded-2xl bg-blue-600 text-white font-bold text-sm">
              Saqlash
            </button>
          </form>
        </div>
      )}

      {/* Stock-In Modal */}
      {stockInProd && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end justify-center">
          <form onSubmit={handleStockIn} className="w-full max-w-[480px] bg-white rounded-t-3xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Kirim: {stockInProd.name}</h3>
              <button type="button" onClick={() => setStockInProd(null)} className="p-2 rounded-full bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Miqdor ({stockInProd.base_unit_name})</label>
                <input type="number" step="any" required value={inQty} onChange={(e) => setInQty(e.target.value)} className="w-full mt-1 px-3 py-2.5 rounded-xl border text-sm" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Kelish narxi</label>
                <input type="number" required value={inCost} onChange={(e) => setInCost(e.target.value)} className="w-full mt-1 px-3 py-2.5 rounded-xl border text-sm" />
              </div>
            </div>
            <input value={inNote} onChange={(e) => setInNote(e.target.value)} placeholder="Yetkazib beruvchi / izoh" className="w-full px-3.5 py-2.5 rounded-xl border text-sm" />
            <button type="submit" className="w-full py-3.5 rounded-2xl bg-emerald-600 text-white font-bold text-sm">
              Omborga qo&apos;shish
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
