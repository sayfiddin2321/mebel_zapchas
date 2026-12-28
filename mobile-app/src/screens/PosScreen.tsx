import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { Search, Plus, Minus, Trash2, MapPin, CheckCircle2, X } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalProduct } from "../lib/db";
import { formatUZS } from "../lib/sync";
import { pulseElement, useGsapStagger } from "../lib/motion";

interface CartItem {
  product: LocalProduct;
  unitId?: number;
  unitName: string;
  multiplier: number;
  qty: number;
  unitPrice: number;
}

interface Props {
  onDataChanged: () => void;
  refreshTick: number;
}

export default function PosScreen({ onDataChanged, refreshTick }: Props) {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCheckout, setShowCheckout] = useState(false);

  const [paymentType, setPaymentType] = useState<"CASH" | "CARD" | "NASIYA">("CASH");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("+998");
  const [initialPaid, setInitialPaid] = useState("0");
  const [dueDate, setDueDate] = useState(
    new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
  );
  const [toast, setToast] = useState("");

  const listRef = useGsapStagger([refreshTick]);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    db.products.orderBy("name").toArray().then(setProducts);
  }, [refreshTick]);

  useEffect(() => {
    if (showCheckout && sheetRef.current) {
      gsap.fromTo(
        sheetRef.current,
        { y: 120, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.35, ease: "power3.out" }
      );
    }
  }, [showCheckout]);

  const filtered = products.filter((p) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.barcode.toLowerCase().includes(q) ||
      p.warehouse_location.toLowerCase().includes(q)
    );
  });

  const cartTotal = cart.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);

  function addToCart(product: LocalProduct, btnEl?: HTMLElement | null) {
    pulseElement(btnEl || null);
    setCart((prev) => {
      const idx = prev.findIndex(
        (c) => c.product.client_uuid === product.client_uuid && c.unitName === product.base_unit_name
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], qty: copy[idx].qty + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          product,
          unitId: product.base_unit_id,
          unitName: product.base_unit_name,
          multiplier: 1,
          qty: 1,
          unitPrice: product.sell_price,
        },
      ];
    });
  }

  function switchItemUnit(index: number, unitName: string) {
    setCart((prev) => {
      const copy = [...prev];
      const item = copy[index];
      if (unitName === item.product.base_unit_name) {
        copy[index] = {
          ...item,
          unitId: item.product.base_unit_id,
          unitName: item.product.base_unit_name,
          multiplier: 1,
          unitPrice: item.product.sell_price,
        };
      } else {
        const conv = item.product.conversions.find((c) => c.from_unit_name === unitName);
        if (conv) {
          copy[index] = {
            ...item,
            unitId: conv.from_unit,
            unitName: conv.from_unit_name,
            multiplier: conv.multiplier_to_base,
            unitPrice: conv.sell_price_override ?? item.product.sell_price * conv.multiplier_to_base,
          };
        }
      }
      return copy;
    });
  }

  async function finalizeSale() {
    if (paymentType === "NASIYA" && (!customerName.trim() || customerPhone.trim().length < 9)) {
      alert("Nasiya savdo uchun mijoz ismi va telefon raqamini kiriting!");
      return;
    }

    const saleUuid = makeUuid();
    const debtUuid = makeUuid();
    const nowIso = new Date().toISOString();
    const paid = paymentType === "NASIYA" ? Math.min(cartTotal, Math.max(0, Number(initialPaid) || 0)) : cartTotal;
    const debt = paymentType === "NASIYA" ? Math.max(0, cartTotal - paid) : 0;
    const itemsSummary = cart.map((c) => `${c.product.name} (${c.qty} ${c.unitName})`).join(", ");

    // 1) Save immediately to local IndexedDB (works 100% OFFLINE!)
    await db.transaction("rw", [db.sales, db.products, db.debts], async () => {
      await db.sales.put({
        client_uuid: saleUuid,
        customer_name: paymentType === "NASIYA" ? customerName.trim() : "Naqd mijoz",
        customer_phone: paymentType === "NASIYA" ? customerPhone.trim() : "",
        payment_type: paymentType,
        total_amount: cartTotal,
        paid_amount: paid,
        debt_amount: debt,
        items_summary: itemsSummary,
        sold_at: nowIso,
        synced: 0,
      });

      for (const item of cart) {
        const baseDeduct = item.qty * item.multiplier;
        const current = await db.products.get(item.product.client_uuid);
        if (current) {
          await db.products.update(current.client_uuid, {
            stock_qty: Number((current.stock_qty - baseDeduct).toFixed(3)),
          });
        }
      }

      if (debt > 0) {
        await db.debts.put({
          client_uuid: debtUuid,
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim(),
          items_summary: itemsSummary,
          total_amount: cartTotal,
          initial_payment: paid,
          remaining_amount: debt,
          issued_date: nowIso.slice(0, 10),
          due_date: dueDate,
          status: paid > 0 ? "PARTIAL" : "OPEN",
          synced: 0,
        });
      }
    });

    // 2) Enqueue idempotent sync operation
    await enqueueOp(saleUuid, "sale_create", {
      payment_type: paymentType,
      paid_amount: paid,
      customer_name: customerName.trim(),
      customer_phone: customerPhone.trim(),
      due_date: dueDate,
      debt_client_uuid: debt > 0 ? debtUuid : null,
      sold_at: nowIso,
      items: cart.map((c) => ({
        product_id: c.product.id,
        product_uuid: c.product.client_uuid,
        unit_id: c.unitId,
        quantity: c.qty,
        unit_price: c.unitPrice,
      })),
    });

    setCart([]);
    setShowCheckout(false);
    setCustomerName("");
    setCustomerPhone("+998");
    setInitialPaid("0");
    setToast(
      navigator.onLine
        ? "Savdo saqlandi va sinxronlanmoqda!"
        : "Offline saqlandi! Internet qaytgach avtomatik yuboriladi va SMS ketadi."
    );
    setTimeout(() => setToast(""), 3500);
    onDataChanged();
  }

  return (
    <div ref={listRef} className="p-4 pb-44 space-y-3">
      {toast && (
        <div className="p-3 rounded-2xl bg-emerald-600 text-white text-xs font-semibold flex items-center gap-2 shadow-lg">
          <CheckCircle2 className="w-4 h-4 shrink-0" /> {toast}
        </div>
      )}

      {/* Search */}
      <div className="relative sticky top-16 z-10">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Mahsulot nomi, shtrix-kod yoki joyi (A-01)..."
          className="w-full pl-10 pr-4 py-3 rounded-2xl bg-white border border-slate-200 shadow-sm text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {/* Product Cards */}
      <div className="space-y-2.5">
        {filtered.map((p) => {
          const low = p.stock_qty <= p.min_stock;
          return (
            <div
              key={p.client_uuid}
              onClick={(e) => addToCart(p, e.currentTarget)}
              className="gsap-item bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-sm flex items-center justify-between cursor-pointer active:bg-blue-50/40 transition"
            >
              <div className="min-w-0 pr-3">
                <div className="text-sm font-bold text-slate-900 truncate">{p.name}</div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  {p.warehouse_location && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-semibold">
                      <MapPin className="w-3 h-3" /> {p.warehouse_location}
                    </span>
                  )}
                  <span className={`text-xs font-medium ${low ? "text-rose-600 font-bold" : "text-slate-500"}`}>
                    Qoldiq: {p.stock_qty} {p.base_unit_name}
                  </span>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-sm font-bold text-blue-700">{formatUZS(p.sell_price)}</div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 mt-0.5">
                  <Plus className="w-3.5 h-3.5" /> Savatga
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Floating Cart Bar */}
      {cart.length > 0 && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 w-[calc(100%-24px)] max-w-[456px] z-30">
          <div className="bg-slate-950 text-white rounded-2xl p-3.5 shadow-2xl space-y-2.5">
            <div className="max-h-36 overflow-y-auto space-y-2 pr-1">
              {cart.map((item, idx) => (
                <div key={`${item.product.client_uuid}-${idx}`} className="flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate">{item.product.name}</div>
                    {item.product.conversions.length > 0 && (
                      <div className="flex gap-1 mt-1">
                        {[item.product.base_unit_name, ...item.product.conversions.map((c) => c.from_unit_name)].map((u) => (
                          <button
                            key={u}
                            onClick={() => switchItemUnit(idx, u)}
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              item.unitName === u ? "bg-blue-500 text-white" : "bg-white/10 text-slate-300"
                            }`}
                          >
                            {u}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() =>
                        setCart((prev) =>
                          prev
                            .map((c, i) => (i === idx ? { ...c, qty: c.qty - 1 } : c))
                            .filter((c) => c.qty > 0)
                        )
                      }
                      className="w-6 h-6 rounded-lg bg-white/10 flex items-center justify-center"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-8 text-center font-bold">{item.qty}</span>
                    <button
                      onClick={() =>
                        setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, qty: c.qty + 1 } : c)))
                      }
                      className="w-6 h-6 rounded-lg bg-white/10 flex items-center justify-center"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                      className="ml-1 text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-white/10 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-slate-400">{cart.length} xil tovar</div>
                <div className="text-lg font-bold">{formatUZS(cartTotal)}</div>
              </div>
              <button
                onClick={() => setShowCheckout(true)}
                className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 font-bold text-sm"
              >
                Sotish →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Bottom Sheet */}
      {showCheckout && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end justify-center">
          <div ref={sheetRef} className="w-full max-w-[480px] bg-white rounded-t-3xl p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500">Umumiy summa</div>
                <div className="text-2xl font-bold text-slate-900">{formatUZS(cartTotal)}</div>
              </div>
              <button onClick={() => setShowCheckout(false)} className="p-2 rounded-full bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(["CASH", "CARD", "NASIYA"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setPaymentType(t)}
                  className={`py-2.5 rounded-xl text-sm font-bold border transition ${
                    paymentType === t
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  {t === "CASH" ? "Naqd" : t === "CARD" ? "Karta" : "Nasiya"}
                </button>
              ))}
            </div>

            {paymentType === "NASIYA" && (
              <div className="space-y-3 pt-1">
                <input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Mijoz ism-familiyasi"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
                />
                <input
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Telefon raqami (+998...)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Boshlang&apos;ich to&apos;lov</label>
                    <input
                      type="number"
                      value={initialPaid}
                      onChange={(e) => setInitialPaid(e.target.value)}
                      className="w-full mt-1 px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Qaytarish sanasi</label>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full mt-1 px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                  <b>5-SMS avtomatika:</b> Hozir darhol 1 ta SMS + qaytarishdan 3, 2, 1 kun oldin va qaytarish kuni kuniga 1 martadan eslatma SMS boradi.
                </div>
              </div>
            )}

            <button
              onClick={finalizeSale}
              className="w-full py-3.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm"
            >
              Savdoni yakunlash
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
