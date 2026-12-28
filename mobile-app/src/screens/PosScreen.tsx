import { useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Minus, Plus, ScanLine, ShoppingCart, Trash2, UserRound } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalCustomer, type LocalProduct, type LocalSale, type PaymentType } from "../lib/db";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { addDays, formatUZS, localDate, normalizePhone, parseNum, round2, round3 } from "../lib/util";
import { pulseElement } from "../lib/motion";
import { Btn, Chip, Empty, Field, inputCls, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import ReceiptSheet from "../components/ReceiptSheet";
import Scanner from "../components/Scanner";

interface CartLine {
  uuid: string;
  unit: string;
  qty: string;
  /** null: rasmiy narx, matn: kassir o'zgartirgan narx */
  price: string | null;
}

interface PricedLine extends CartLine {
  product: LocalProduct;
  unitId?: number;
  multiplier: number;
  qtyNum: number;
  listPrice: number;
  unitPrice: number;
  subtotal: number;
}

type PayMode = "CASH" | "CARD" | "SPLIT" | "NASIYA";
const PAY_LABELS: Record<PayMode, string> = { CASH: "Naqd", CARD: "Karta", SPLIT: "Aralash", NASIYA: "Nasiya" };
const CART_KEY = "mebelpos_cart";

function loadCart(): CartLine[] {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY) || "[]");
  } catch {
    return [];
  }
}

export default function PosScreen({ user, onDataChanged, refreshTick }: { user: AuthUser; onDataChanged: () => void; refreshTick: number }) {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [customers, setCustomers] = useState<LocalCustomer[]>([]);
  const [cart, setCart] = useState<CartLine[]>(loadCart);
  const [customer, setCustomer] = useState<LocalCustomer | null>(null);
  const [showCart, setShowCart] = useState(false);
  const [checkout, setCheckout] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [receipt, setReceipt] = useState<LocalSale | null>(null);

  const canDiscount = can(user, "can_give_discount");
  const meta = getShopMeta();

  useEffect(() => {
    Promise.all([db.products.orderBy("name").toArray(), db.customers.orderBy("full_name").toArray()]).then(([p, c]) => {
      setProducts(p);
      setCustomers(c);
    });
  }, [refreshTick]);

  useEffect(() => localStorage.setItem(CART_KEY, JSON.stringify(cart)), [cart]);

  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return products;
    return products.filter((p) => {
      const text = `${p.name} ${p.barcode} ${p.warehouse_location}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [products, query]);
  const { shown, more } = useLimited(filtered, query);

  const lines = useMemo<PricedLine[]>(() => {
    const byUuid = new Map(products.map((p) => [p.client_uuid, p]));
    const wholesale = customer?.price_type === "WHOLESALE";
    return cart.flatMap((line) => {
      const product = byUuid.get(line.uuid);
      if (!product) return [];
      const conv = product.conversions.find((c) => c.from_unit_name === line.unit);
      const multiplier = conv?.multiplier_to_base ?? 1;
      const retail = conv?.sell_price_override ?? round2(product.sell_price * multiplier);
      const listPrice = wholesale && product.wholesale_price != null ? round2(product.wholesale_price * multiplier) : retail;
      const unitPrice = line.price === null ? listPrice : Math.max(0, round2(parseNum(line.price)));
      const qtyNum = Math.max(0, round3(parseNum(line.qty)));
      return [
        {
          ...line, product, multiplier, qtyNum, listPrice, unitPrice,
          unit: conv ? line.unit : product.base_unit_name,
          unitId: conv?.from_unit ?? product.base_unit_id,
          subtotal: round2(qtyNum * unitPrice),
        },
      ];
    });
  }, [cart, products, customer]);

  const total = round2(lines.reduce((sum, l) => sum + l.subtotal, 0));

  const needed = useMemo(() => {
    const map: Record<string, number> = {};
    for (const l of lines) map[l.uuid] = round3((map[l.uuid] || 0) + l.qtyNum * l.multiplier);
    return map;
  }, [lines]);

  const cartProblem = lines.some((l) => l.qtyNum <= 0)
    ? "Miqdorni kiriting"
    : !meta?.allow_negative_stock && lines.some((l) => needed[l.uuid] > l.product.stock_qty)
      ? "Omborda yetarli emas"
      : "";

  function addToCart(product: LocalProduct, el?: HTMLElement | null) {
    pulseElement(el ?? null);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.uuid === product.client_uuid && c.unit === product.base_unit_name);
      if (idx < 0) return [...prev, { uuid: product.client_uuid, unit: product.base_unit_name, qty: "1", price: null }];
      return prev.map((c, i) => (i === idx ? { ...c, qty: String(round3(parseNum(c.qty) + 1)) } : c));
    });
  }

  function addByCode(code: string): boolean {
    const product = products.find((p) => p.barcode && p.barcode === code.trim());
    if (!product) return false;
    addToCart(product);
    toast(`${product.name} savatga qo'shildi`);
    return true;
  }

  const patchLine = (index: number, patch: Partial<CartLine>) => setCart((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  const removeLine = (index: number) => setCart((prev) => prev.filter((_, i) => i !== index));

  const cartPanel = (
    <div className="space-y-3">
      {lines.length === 0 && <div className="py-10 text-center text-sm text-slate-400">Savat bo&apos;sh. Mahsulotni bosing yoki skanerlang.</div>}
      {lines.map((l) => {
        const index = cart.findIndex((c) => c.uuid === l.uuid && c.unit === l.unit);
        const short = needed[l.uuid] > l.product.stock_qty;
        return (
          <div key={`${l.uuid}-${l.unit}`} className="p-3 rounded-2xl border border-slate-200 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900">{l.product.name}</div>
              <button type="button" aria-label="Savatdan olib tashlash" onClick={() => removeLine(index)} className="p-1 text-rose-500 shrink-0">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            {l.product.conversions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {[l.product.base_unit_name, ...l.product.conversions.map((c) => c.from_unit_name)].map((u) => (
                  <button
                    key={u}
                    type="button"
                    disabled={u !== l.unit && cart.some((c) => c.uuid === l.uuid && c.unit === u)}
                    onClick={() => patchLine(index, { unit: u, price: null })}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold disabled:opacity-40 ${l.unit === u ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Kamaytirish"
                onClick={() => (l.qtyNum <= 1 ? removeLine(index) : patchLine(index, { qty: String(round3(l.qtyNum - 1)) }))}
                className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center shrink-0"
              >
                <Minus className="w-4 h-4" />
              </button>
              <NumInput aria-label="Miqdor" value={l.qty} onChange={(e) => patchLine(index, { qty: e.target.value })} className="!w-20 text-center font-bold !px-1 !py-2" />
              <button
                type="button"
                aria-label="Ko'paytirish"
                onClick={() => patchLine(index, { qty: String(round3(l.qtyNum + 1)) })}
                className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
              <span className="text-xs text-slate-500">×</span>
              {canDiscount ? (
                <NumInput aria-label="Narx" value={l.price ?? String(l.listPrice)} onChange={(e) => patchLine(index, { price: e.target.value })} className="!py-2 !px-2 min-w-0" />
              ) : (
                <span className="text-xs font-semibold">{formatUZS(l.unitPrice)}</span>
              )}
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className={short ? "text-rose-600 font-semibold" : "text-slate-400"}>
                Qoldiq: {l.product.stock_qty} {l.product.base_unit_name}
              </span>
              <b className="text-sm text-slate-900">{formatUZS(l.subtotal)}</b>
            </div>
          </div>
        );
      })}
    </div>
  );

  const cartFooter = (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-sm text-slate-500">{lines.length} xil tovar</span>
        <span className="text-xl font-bold text-slate-900">{formatUZS(total)}</span>
      </div>
      {cartProblem && <div className="text-xs font-semibold text-rose-600">{cartProblem}</div>}
      <Btn disabled={!lines.length || Boolean(cartProblem) || meta?.subscription_expired} onClick={() => setCheckout(true)}>
        To&apos;lovga o&apos;tish
      </Btn>
      {lines.length > 0 && (
        <button type="button" onClick={() => window.confirm("Savat tozalansinmi?") && setCart([])} className="w-full text-xs text-slate-500 py-1">
          Savatni tozalash
        </button>
      )}
    </div>
  );

  return (
    <div className="p-4 pb-44 lg:pb-6 lg:grid lg:grid-cols-[1fr_400px] lg:gap-5 lg:items-start">
      <div className="space-y-3">
        <form
          className="flex gap-2 sticky top-[68px] z-10"
          onSubmit={(e) => {
            // USB/Bluetooth skaner kodni yozib, Enter yuboradi
            e.preventDefault();
            if (addByCode(query)) setQuery("");
            else if (filtered.length === 1) {
              addToCart(filtered[0]);
              setQuery("");
            }
          }}
        >
          <SearchBox value={query} onChange={setQuery} placeholder="Nomi, shtrix-kod yoki joyi (A-01)..." />
          <button type="button" aria-label="Kamera bilan skanerlash" onClick={() => setScanning(true)} className="px-4 rounded-2xl bg-slate-900 text-white">
            <ScanLine className="w-5 h-5" />
          </button>
        </form>

        {filtered.length === 0 && <Empty>Mahsulot topilmadi</Empty>}
        <div className="grid gap-2.5 xl:grid-cols-2">
          {shown.map((p) => (
            <button
              type="button"
              key={p.client_uuid}
              onClick={(e) => addToCart(p, e.currentTarget)}
              className="text-left bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-sm flex items-center justify-between active:bg-blue-50/40 transition"
            >
              <div className="min-w-0 pr-3">
                <div className="text-sm font-bold text-slate-900 truncate">{p.name}</div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  {p.warehouse_location && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-semibold">
                      <MapPin className="w-3 h-3" /> {p.warehouse_location}
                    </span>
                  )}
                  <span className={`text-xs font-medium ${p.stock_qty <= p.min_stock ? "text-rose-600 font-bold" : "text-slate-500"}`}>
                    Qoldiq: {p.stock_qty} {p.base_unit_name}
                  </span>
                </div>
              </div>
              <div className="text-sm font-bold text-blue-700 shrink-0">{formatUZS(p.sell_price)}</div>
            </button>
          ))}
        </div>
        {more}
      </div>

      {/* Kompyuter: savat doim ko'rinadi */}
      <aside className="hidden lg:block sticky top-[80px] bg-white rounded-3xl border border-slate-200 p-4 space-y-4">
        <div className="text-base font-bold">Savat</div>
        <div data-lenis-prevent className="max-h-[calc(100vh-330px)] overflow-y-auto">
          {cartPanel}
        </div>
        {cartFooter}
      </aside>

      {/* Telefon: pastki savat tugmasi */}
      {lines.length > 0 && (
        <button
          type="button"
          onClick={() => setShowCart(true)}
          className="lg:hidden fixed bottom-20 left-1/2 -translate-x-1/2 w-[calc(100%-24px)] max-w-[456px] z-30 bg-slate-950 text-white rounded-2xl p-4 shadow-2xl flex items-center justify-between"
        >
          <span className="flex items-center gap-2 text-sm font-semibold">
            <ShoppingCart className="w-5 h-5" /> {lines.length} xil tovar
          </span>
          <span className="text-lg font-bold">{formatUZS(total)}</span>
        </button>
      )}
      {showCart && !checkout && (
        <Sheet title="Savat" onClose={() => setShowCart(false)}>
          {cartPanel}
          {cartFooter}
        </Sheet>
      )}

      {scanning && (
        <Scanner
          onClose={() => setScanning(false)}
          onCode={(code) => {
            setScanning(false);
            if (!addByCode(code)) {
              setQuery(code);
              toast(`${code}: bunday shtrix-kodli mahsulot yo'q`, true);
            }
          }}
        />
      )}
      {checkout && (
        <Checkout
          user={user}
          lines={lines}
          total={total}
          needed={needed}
          customers={customers}
          customer={customer}
          onCustomer={setCustomer}
          onClose={() => setCheckout(false)}
          onDone={(sale) => {
            setCheckout(false);
            setShowCart(false);
            setCart([]);
            setCustomer(null);
            setReceipt(sale);
            onDataChanged();
          }}
        />
      )}
      {receipt && <ReceiptSheet sale={receipt} onClose={() => setReceipt(null)} />}
    </div>
  );
}

interface CheckoutProps {
  user: AuthUser;
  lines: PricedLine[];
  total: number;
  needed: Record<string, number>;
  customers: LocalCustomer[];
  customer: LocalCustomer | null;
  onCustomer: (c: LocalCustomer | null) => void;
  onClose: () => void;
  onDone: (sale: LocalSale) => void;
}

function Checkout({ user, lines, total, needed, customers, customer, onCustomer, onClose, onDone }: CheckoutProps) {
  const [mode, setMode] = useState<PayMode>("CASH");
  const [discount, setDiscount] = useState("");
  const [percent, setPercent] = useState(false);
  const [given, setGiven] = useState("");
  const [cardPart, setCardPart] = useState("");
  const [downPayment, setDownPayment] = useState("");
  const [downMethod, setDownMethod] = useState<"CASH" | "CARD">("CASH");
  const [dueDate, setDueDate] = useState(addDays(7));
  const [search, setSearch] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("+998");
  const { busy, run } = useBusy();
  const saved = useRef(false);

  const rawDiscount = percent ? (total * parseNum(discount)) / 100 : parseNum(discount);
  const discountSum = round2(Math.min(total, Math.max(0, rawDiscount)));
  const net = round2(total - discountSum);
  const card = mode === "CARD" ? net : mode === "SPLIT" ? round2(parseNum(cardPart)) : mode === "NASIYA" && downMethod === "CARD" ? round2(parseNum(downPayment)) : 0;
  const cash = mode === "CASH" ? net : mode === "SPLIT" ? round2(net - card) : mode === "NASIYA" && downMethod === "CASH" ? round2(parseNum(downPayment)) : 0;
  const debt = round2(net - cash - card);
  const change = mode === "CASH" && parseNum(given) > 0 ? parseNum(given) - net : 0;
  const phone = customer?.phone ?? normalizePhone(newPhone);
  const name = customer?.full_name ?? newName.trim();

  const matches = search.trim()
    ? customers.filter((c) => `${c.full_name} ${c.phone}`.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 5)
    : [];

  let problem = "";
  if (mode === "SPLIT" && (card <= 0 || cash <= 0)) problem = "Karta summasi 0 dan katta va jamidan kichik bo'lsin";
  if (mode === "NASIYA") {
    if (!phone || !name) problem = "Mijoz ismi va to'liq telefon raqamini kiriting";
    else if (cash < 0 || card < 0 || debt <= 0) problem = "Boshlang'ich to'lov savdo summasidan kichik bo'lsin";
    else if (dueDate < localDate()) problem = "Qaytarish sanasi o'tib ketgan";
    else if (customer && customer.credit_limit > 0 && customer.active_debt + debt > customer.credit_limit)
      problem = `Nasiya limiti oshadi (limit ${formatUZS(customer.credit_limit)}, qarzi ${formatUZS(customer.active_debt)})`;
  }
  if (change < 0) problem = "Berilgan pul yetarli emas";

  function finalize() {
    if (problem || saved.current) return;
    run(async () => {
      const saleUuid = makeUuid();
      const debtUuid = debt > 0 ? makeUuid() : null;
      const now = new Date().toISOString();
      const type: PaymentType = debt > 0 ? (cash + card > 0 ? "MIXED" : "NASIYA") : mode === "NASIYA" ? "CASH" : mode;
      const sale: LocalSale = {
        client_uuid: saleUuid,
        customer_name: phone ? name || phone : "Naqd mijoz",
        customer_phone: phone,
        payment_type: type,
        total_amount: total,
        discount_amount: discountSum,
        paid_amount: round2(cash + card),
        paid_cash: cash,
        paid_card: card,
        debt_amount: debt,
        returned_amount: 0,
        is_returned: false,
        sold_by_name: user.full_name,
        items: lines.map((l) => ({
          name: l.product.name, unit: l.unit, quantity: l.qtyNum, returned_quantity: 0, unit_price: l.unitPrice, subtotal: l.subtotal,
        })),
        sold_at: now,
        synced: 0,
      };
      const stockDelta = Object.fromEntries(Object.entries(needed).map(([uuid, qty]) => [uuid, -qty]));

      // Savdo va navbat bitta tranzaksiyada: yarmi saqlanib qolmaydi
      await db.transaction("rw", [db.sales, db.products, db.debts, db.sync_queue], async () => {
        await db.sales.add(sale);
        for (const [uuid, qty] of Object.entries(needed)) {
          const current = await db.products.get(uuid);
          if (current) await db.products.update(uuid, { stock_qty: round3(current.stock_qty - qty) });
        }
        if (debtUuid) {
          await db.debts.add({
            client_uuid: debtUuid,
            customer_name: name,
            customer_phone: phone,
            items_summary: lines.map((l) => `${l.product.name} (${l.qtyNum} ${l.unit})`).join(", "),
            total_amount: net,
            initial_payment: round2(cash + card),
            remaining_amount: debt,
            issued_date: localDate(),
            due_date: dueDate,
            status: cash + card > 0 ? "PARTIAL" : "OPEN",
            synced: 0,
          });
        }
        await enqueueOp(
          saleUuid,
          "sale_create",
          {
            payment_type: type,
            discount_amount: discountSum,
            payments: [{ method: "CASH", amount: cash }, { method: "CARD", amount: card }].filter((p) => p.amount > 0),
            paid_amount: round2(cash + card),
            customer_uuid: customer?.client_uuid ?? null,
            customer_name: name,
            customer_phone: phone,
            due_date: debt > 0 ? dueDate : null,
            debt_client_uuid: debtUuid,
            sold_at: now,
            items: lines.map((l) => ({
              product_id: l.product.id, product_uuid: l.uuid, unit_id: l.unitId, quantity: l.qtyNum, unit_price: l.unitPrice,
            })),
          },
          { stock_delta: stockDelta }
        );
      });
      saved.current = true;
      toast(navigator.onLine ? "Savdo saqlandi" : "Offline saqlandi, internet qaytganda yuboriladi");
      onDone(sale);
    });
  }

  const modes: PayMode[] = can(user, "can_manage_nasiya") ? ["CASH", "CARD", "SPLIT", "NASIYA"] : ["CASH", "CARD", "SPLIT"];

  return (
    <Sheet title="To'lov" onClose={onClose}>
      <div className="p-4 rounded-2xl bg-slate-950 text-white">
        <div className="text-xs text-slate-400">To&apos;lanadigan summa</div>
        <div className="text-3xl font-bold">{formatUZS(net)}</div>
        {discountSum > 0 && (
          <div className="text-xs text-amber-300 mt-1">
            Jami {formatUZS(total)}, chegirma {formatUZS(discountSum)}
          </div>
        )}
      </div>

      {customer ? (
        <div className="flex items-center justify-between p-3 rounded-2xl bg-blue-50 border border-blue-100">
          <div className="text-sm">
            <b>{customer.full_name}</b> {customer.price_type === "WHOLESALE" && <span className="text-xs text-blue-700">(ulgurji)</span>}
            <div className="text-xs text-slate-500">
              {customer.phone} · qarzi {formatUZS(customer.active_debt)}
            </div>
          </div>
          <Btn small tone="gray" onClick={() => onCustomer(null)}>
            O&apos;zgartirish
          </Btn>
        </div>
      ) : (
        <div className="space-y-2">
          <SearchBox value={search} onChange={setSearch} placeholder="Doimiy mijozni qidirish (ixtiyoriy)" />
          {matches.map((c) => (
            <button
              key={c.client_uuid}
              type="button"
              onClick={() => {
                onCustomer(c);
                setSearch("");
              }}
              className="w-full text-left flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 text-sm"
            >
              <UserRound className="w-4 h-4 text-slate-400" /> {c.full_name} <span className="text-xs text-slate-500">{c.phone}</span>
            </button>
          ))}
        </div>
      )}

      {can(user, "can_give_discount") && (
        <Field label="Chegirma">
          <div className="flex gap-2">
            <NumInput value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
            <Chip active={!percent} onClick={() => setPercent(false)}>
              so&apos;m
            </Chip>
            <Chip active={percent} onClick={() => setPercent(true)}>
              %
            </Chip>
          </div>
        </Field>
      )}

      <div className={`grid gap-2 ${modes.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
        {modes.map((m) => (
          <Chip key={m} active={mode === m} onClick={() => setMode(m)}>
            {PAY_LABELS[m]}
          </Chip>
        ))}
      </div>

      {mode === "CASH" && (
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Mijoz berdi (ixtiyoriy)">
            <NumInput value={given} onChange={(e) => setGiven(e.target.value)} placeholder={String(net)} />
          </Field>
          <div className="pb-2 text-sm">
            Qaytim: <b className="text-emerald-700">{formatUZS(Math.max(0, change))}</b>
          </div>
        </div>
      )}
      {mode === "SPLIT" && (
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Karta orqali">
            <NumInput value={cardPart} onChange={(e) => setCardPart(e.target.value)} placeholder="0" />
          </Field>
          <div className="pb-2 text-sm">
            Naqd: <b>{formatUZS(Math.max(0, cash))}</b>
          </div>
        </div>
      )}
      {mode === "NASIYA" && (
        <div className="space-y-3">
          {!customer && (
            <div className="grid grid-cols-2 gap-2.5">
              <Field label="Mijoz ismi">
                <input value={newName} onChange={(e) => setNewName(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Telefon raqami">
                <input type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} className={inputCls} />
              </Field>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Boshlang'ich to'lov">
              <NumInput value={downPayment} onChange={(e) => setDownPayment(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Qaytarish sanasi">
              <input type="date" value={dueDate} min={localDate()} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
            </Field>
          </div>
          {parseNum(downPayment) > 0 && (
            <div className="flex gap-2">
              <Chip active={downMethod === "CASH"} onClick={() => setDownMethod("CASH")}>
                Naqd
              </Chip>
              <Chip active={downMethod === "CARD"} onClick={() => setDownMethod("CARD")}>
                Karta
              </Chip>
            </div>
          )}
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Nasiyaga qoladi: <b>{formatUZS(Math.max(0, debt))}</b>. Mijozga SMS eslatmalar avtomatik boradi.
          </div>
        </div>
      )}

      {problem && <div className="text-xs font-semibold text-rose-600">{problem}</div>}
      <Btn disabled={busy || Boolean(problem)} onClick={finalize}>
        {busy ? "Saqlanmoqda..." : "Savdoni yakunlash"}
      </Btn>
    </Sheet>
  );
}
