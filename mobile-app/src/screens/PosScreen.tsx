import { useEffect, useMemo, useRef, useState } from "react";
import { Banknote, CreditCard, Eye, EyeOff, HandCoins, MapPin, Minus, Plus, ScanLine, Wallet, ShoppingCart, Trash2, UserRound } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalCategory, type LocalCustomer, type LocalProduct, type LocalQuote, type LocalSale, type PaymentType } from "../lib/db";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { addDays, formatUZS, localDate, matchesSearch, normalizePhone, parseNum, round2, round3 } from "../lib/util";
import { pulseElement } from "../lib/motion";
import { Avatar, Btn, Chip, confirmAsk, Empty, Field, inputCls, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import ReceiptSheet from "../components/ReceiptSheet";
import Scanner from "../components/Scanner";
import { QuoteShareSheet } from "./QuotesScreen";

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
  /** null: kelish narxi kiritilmagan yoki ko'rishga ruxsat yo'q */
  unitCost: number | null;
  subtotal: number;
}

type PayMode = "CASH" | "CARD" | "SPLIT" | "NASIYA";
const PAY: Record<PayMode, { label: string; icon: typeof Banknote }> = {
  CASH: { label: "Naqd", icon: Banknote },
  CARD: { label: "Karta", icon: CreditCard },
  SPLIT: { label: "Naqd + karta", icon: Wallet },
  NASIYA: { label: "Nasiya", icon: HandCoins },
};
const CART_KEY = "mebelpos_cart";
const HIDE_PROFIT_KEY = "mebelpos_hide_profit";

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
  const [categories, setCategories] = useState<LocalCategory[]>([]);
  const [category, setCategory] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [receipt, setReceipt] = useState<LocalSale | null>(null);
  const [showQuoteSheet, setShowQuoteSheet] = useState(false);
  const [savedQuote, setSavedQuote] = useState<LocalQuote | null>(null);

  const canDiscount = can(user, "can_give_discount");
  const canCost = can(user, "can_view_cost_price");
  // Ekran mijozga ko'rinib turganda foydani yashirish mumkin
  const [hideProfit, setHideProfit] = useState(() => localStorage.getItem(HIDE_PROFIT_KEY) === "1");
  const showProfit = canCost && !hideProfit;
  const toggleProfit = () => {
    localStorage.setItem(HIDE_PROFIT_KEY, hideProfit ? "0" : "1");
    setHideProfit(!hideProfit);
  };
  const meta = getShopMeta();

  useEffect(() => {
    Promise.all([db.products.orderBy("name").toArray(), db.customers.orderBy("full_name").toArray(), db.categories.orderBy("name").toArray()]).then(([p, c, cats]) => {
      setCategories(cats);
      setProducts(p);
      setCustomers(c);
    });
  }, [refreshTick]);

  useEffect(() => localStorage.setItem(CART_KEY, JSON.stringify(cart)), [cart]);

  const filtered = useMemo(() => {
    return products.filter((p) => {
      if (category !== null && p.category_id !== category) return false;
      return matchesSearch(`${p.name} ${p.barcode} ${p.warehouse_location}`, query);
    });
  }, [products, query, category]);
  const { shown, more } = useLimited(filtered, `${query}${category}`);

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
          ...line, product, multiplier, qtyNum, listPrice, unitPrice, unitCost: product.cost_price ? round2(product.cost_price * multiplier) : null,
          unit: conv ? line.unit : product.base_unit_name,
          unitId: conv?.from_unit ?? product.base_unit_id,
          subtotal: round2(qtyNum * unitPrice),
        },
      ];
    });
  }, [cart, products, customer]);

  const total = round2(lines.reduce((sum, l) => sum + l.subtotal, 0));

  // Bitta tovarning kelish narxi noma'lum bo'lsa ham jami foyda noto'g'ri chiqadi, shuning uchun null
  const cost = lines.every((l) => l.unitCost !== null) ? round2(lines.reduce((sum, l) => sum + l.qtyNum * l.unitCost!, 0)) : null;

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
    <div className="space-y-2.5">
      {lines.length === 0 && (
        <div className="py-10 text-center text-sm text-slate-400">
          Savat bo&apos;sh. Mahsulotni bosing yoki shtrix-kodni skanerlang.
        </div>
      )}
      {lines.map((l) => {
        const index = cart.findIndex((c) => c.uuid === l.uuid && c.unit === l.unit);
        const short = needed[l.uuid] > l.product.stock_qty;
        return (
          <div key={`${l.uuid}-${l.unit}`} className="p-3 rounded-2xl border border-slate-200/90 bg-slate-50/60 space-y-2 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900 leading-snug min-w-0 flex-1 break-words">{l.product.name}</div>
              <button
                type="button"
                aria-label="Savatdan olib tashlash"
                onClick={() => removeLine(index)}
                className="p-1.5 -m-1 rounded-lg text-rose-500 hover:bg-rose-50 shrink-0 transition"
              >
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
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-40 ${l.unit === u ? "bg-brand-600 text-white" : "bg-white border border-slate-200 text-slate-600"}`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label="Kamaytirish"
                  onClick={() => (l.qtyNum <= 1 ? removeLine(index) : patchLine(index, { qty: String(round3(l.qtyNum - 1)) }))}
                  className="w-8 h-8 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center shrink-0"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <NumInput
                  aria-label="Miqdor"
                  value={l.qty}
                  onChange={(e) => patchLine(index, { qty: e.target.value })}
                  className="!w-14 text-center text-sm font-bold !px-1 !py-1.5 !bg-white"
                />
                <button
                  type="button"
                  aria-label="Ko'paytirish"
                  onClick={() => patchLine(index, { qty: String(round3(l.qtyNum + 1)) })}
                  className="w-8 h-8 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 flex items-center justify-center shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              <b className="text-sm sm:text-base text-slate-900 text-right tabular-nums leading-tight">{formatUZS(l.subtotal)}</b>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 shrink-0">1 {l.unit}:</span>
              {canDiscount ? (
                <NumInput
                  aria-label="Sotish narxi"
                  value={l.price ?? String(l.listPrice)}
                  onChange={(e) => patchLine(index, { price: e.target.value })}
                  className="!py-1.5 !px-2.5 min-w-0 flex-1 text-xs sm:text-sm font-bold !bg-white"
                />
              ) : (
                <span className="font-semibold text-slate-800">{formatUZS(l.unitPrice)}</span>
              )}
              {l.unitPrice !== l.listPrice && (
                <button type="button" onClick={() => patchLine(index, { price: null })} className="shrink-0 font-semibold text-brand-700 underline">
                  Asli {l.listPrice.toLocaleString("ru-RU")}
                </button>
              )}
            </div>
            {canCost && l.unitCost !== null && l.unitPrice < l.unitCost && (
              <div className="text-xs font-semibold text-rose-600">
                Kelish narxidan past, zarar{showProfit && `: ${formatUZS((l.unitCost - l.unitPrice) * l.qtyNum)}`}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] pt-1 border-t border-slate-200/70">
              <span className={short ? "text-rose-600 font-semibold" : "text-slate-500"}>
                Qoldiq: {l.product.stock_qty} {l.product.base_unit_name}
              </span>
              {showProfit &&
                (l.unitCost === null ? (
                  <span className="text-slate-400">Kelish narxi yo&apos;q</span>
                ) : (
                  <span className="text-slate-500 text-right">
                    Kelish {formatUZS(l.unitCost)}
                    {l.unitPrice >= l.unitCost && <b className="ml-1.5 text-emerald-700">+{formatUZS((l.unitPrice - l.unitCost) * l.qtyNum)}</b>}
                  </span>
                ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const cartFooter = (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-slate-500">{lines.length} xil tovar</span>
        <span className="text-lg sm:text-xl font-bold text-slate-900 tabular-nums">{formatUZS(total)}</span>
      </div>
      {canCost && lines.length > 0 && (
        <div className="flex items-center justify-between text-xs sm:text-sm">
          <button type="button" onClick={toggleProfit} className="flex items-center gap-1.5 text-slate-500 hover:text-slate-700">
            {hideProfit ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />} {hideProfit ? "Foydani ko'rsatish" : "Sof foyda"}
          </button>
          {showProfit && <Profit value={cost === null ? null : total - cost} />}
        </div>
      )}
      {cartProblem && <div className="text-xs font-semibold text-rose-600">{cartProblem}</div>}
      <Btn disabled={!lines.length || Boolean(cartProblem) || meta?.subscription_expired} onClick={() => setCheckout(true)}>
        To&apos;lovga o&apos;tish
      </Btn>
      {lines.length > 0 && !meta?.subscription_expired && (
        <Btn tone="gray" disabled={Boolean(cartProblem)} onClick={() => setShowQuoteSheet(true)}>
          Smeta / Bron saqlash
        </Btn>
      )}
      {lines.length > 0 && (
        <button
          type="button"
          onClick={async () => (await confirmAsk("Savat tozalansinmi?")) && setCart([])}
          className="w-full text-xs font-medium text-slate-500 hover:text-rose-600 py-1.5 transition"
        >
          Savatni tozalash
        </button>
      )}
    </div>
  );

  return (
    <div className="p-4 pb-52 lg:pb-6 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px] lg:gap-5 lg:items-start">
      <div className="min-w-0 space-y-3">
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
          <button type="button" aria-label="Kamera bilan skanerlash" onClick={() => setScanning(true)} className="px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white shrink-0 transition">
            <ScanLine className="w-5 h-5" />
          </button>
        </form>

        {categories.length > 0 && (
          <div className="flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
            <Chip active={category === null} onClick={() => setCategory(null)}>
              Hammasi
            </Chip>
            {categories.map((c) => (
              <Chip key={c.client_uuid} active={category === c.id} onClick={() => setCategory(c.id)}>
                {c.name}
              </Chip>
            ))}
          </div>
        )}
        {filtered.length === 0 && <Empty>Mahsulot topilmadi</Empty>}
        <div className="grid gap-2.5 sm:grid-cols-2">
          {shown.map((p) => (
            <button
              type="button"
              key={p.client_uuid}
              onClick={(e) => addToCart(p, e.currentTarget)}
              className={`min-w-0 w-full text-left bg-white hover:bg-brand-50/30 rounded-2xl p-3 shadow-sm flex items-center gap-3 transition ring-2 ${needed[p.client_uuid] ? "ring-brand-500 bg-brand-50/20" : "ring-transparent"}`}
            >
              <span className="relative shrink-0">
                <Avatar name={p.name} className="w-11 h-11" />
                {needed[p.client_uuid] > 0 && (
                  <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-brand-600 text-white text-xs font-bold flex items-center justify-center shadow-sm">
                    {needed[p.client_uuid]}
                  </span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-slate-900 leading-snug line-clamp-2 break-words">{p.name}</div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 mt-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {p.warehouse_location && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 text-[11px] font-semibold shrink-0">
                        <MapPin className="w-3 h-3" /> {p.warehouse_location}
                      </span>
                    )}
                    <span className={`text-xs font-medium truncate ${p.stock_qty <= p.min_stock ? "text-rose-600 font-bold" : "text-slate-500"}`}>
                      {p.stock_qty} {p.base_unit_name}
                    </span>
                  </div>
                  <span className="text-sm font-bold text-brand-700 whitespace-nowrap tabular-nums">
                    {formatUZS(p.sell_price)}
                    {p.price_currency === "USD" && p.sell_price_usd != null && (
                      <span className="ml-1 text-[11px] font-semibold text-emerald-700">(${p.sell_price_usd})</span>
                    )}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
        {more}
      </div>

      {/* Kompyuter: savat doim o'ng tomonda ko'rinib turadi */}
      <aside className="hidden lg:flex flex-col sticky top-[76px] max-h-[calc(100dvh-96px)] bg-white rounded-3xl border border-slate-200/90 shadow-sm p-4 gap-3">
        <div className="flex items-center justify-between shrink-0">
          <div className="text-base font-bold text-slate-900 flex items-center gap-2">
            <ShoppingCart className="w-4 h-4 text-brand-700" /> Savat
          </div>
          {lines.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-xs font-bold">{lines.length}</span>
          )}
        </div>
        <div data-lenis-prevent className="flex-1 min-h-0 overflow-y-auto thin-scroll pr-1">
          {cartPanel}
        </div>
        <div className="shrink-0">{cartFooter}</div>
      </aside>

      {/* Telefon: pastki savat tugmasi */}
      {lines.length > 0 && (
        <button
          type="button"
          onClick={() => setShowCart(true)}
          className="lg:hidden fixed bottom-[104px] left-1/2 -translate-x-1/2 w-[calc(100%-32px)] max-w-[560px] z-30 bg-brand-800 text-white rounded-2xl p-4 shadow-lift flex items-center justify-between"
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
          cost={showProfit ? cost : null}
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
      {showQuoteSheet && (
        <QuoteCreateSheet
          lines={lines}
          total={total}
          customer={customer}
          onClose={() => setShowQuoteSheet(false)}
          onDone={(quote) => {
            setShowQuoteSheet(false);
            setShowCart(false);
            setCart([]);
            setCustomer(null);
            setSavedQuote(quote);
            onDataChanged();
          }}
        />
      )}
      {savedQuote && <QuoteShareSheet quote={savedQuote} onClose={() => setSavedQuote(null)} />}
    </div>
  );
}

function QuoteCreateSheet({
  lines,
  total,
  customer,
  onClose,
  onDone,
}: {
  lines: PricedLine[];
  total: number;
  customer: LocalCustomer | null;
  onClose: () => void;
  onDone: (quote: LocalQuote) => void;
}) {
  const [name, setName] = useState(customer?.full_name || "");
  const [phone, setPhone] = useState(customer?.phone || "+998");
  const [isReserved, setIsReserved] = useState(true);
  const [validUntil, setValidUntil] = useState(addDays(3));
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();

  const submit = () =>
    run(async () => {
      const uuid = makeUuid();
      const now = new Date().toISOString();
      const cleanPhone = phone.trim().length > 4 ? normalizePhone(phone) || phone.trim() : "";
      const quote: LocalQuote = {
        client_uuid: uuid,
        customer_name: name.trim() || "Mijoz",
        customer_phone: cleanPhone,
        status: isReserved ? "RESERVED" : "OPEN",
        is_reserved: isReserved,
        valid_until: validUntil,
        total_amount: total,
        discount_amount: 0,
        note: note.trim(),
        items: lines.map((l) => ({
          product_id: l.product.id,
          product_name: l.product.name,
          warehouse_location: l.product.warehouse_location,
          unit_name: l.unit,
          quantity: l.qtyNum,
          unit_price: l.unitPrice,
          subtotal: l.subtotal,
        })),
        created_at: now,
        synced: 0,
      };
      const stockDelta: Record<string, number> = {};
      if (isReserved) {
        for (const l of lines) {
          const base = round3(l.qtyNum * l.multiplier);
          stockDelta[l.product.client_uuid] = (stockDelta[l.product.client_uuid] || 0) - base;
        }
      }
      await db.transaction("rw", [db.quotes, db.products, db.sync_queue], async () => {
        await db.quotes.put(quote);
        if (isReserved) {
          for (const [puuid, delta] of Object.entries(stockDelta)) {
            const p = await db.products.get(puuid);
            if (p) await db.products.update(puuid, { stock_qty: round3(p.stock_qty + delta) });
          }
        }
        await enqueueOp(
          uuid,
          "quote_create",
          {
            is_reserved: isReserved,
            customer_id: customer?.id,
            customer_uuid: customer?.client_uuid,
            customer_name: quote.customer_name,
            customer_phone: cleanPhone,
            valid_until: validUntil,
            note: note.trim(),
            items: lines.map((l) => ({
              product_id: l.product.id,
              product_uuid: l.product.client_uuid,
              unit_id: l.unitId,
              quantity: l.qtyNum,
              unit_price: l.unitPrice,
            })),
          },
          isReserved ? { stock_delta: stockDelta } : {}
        );
      });
      toast(isReserved ? "Zakaz (Bron) saqlandi!" : "Smeta saqlandi!");
      onDone(quote);
    });

  return (
    <Sheet title={`Smeta / Bron — ${formatUZS(total)}`} onClose={onClose}>
      <Field label="Mijoz / Usta ismi">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Masalan: Usta Rustam" className={inputCls} />
      </Field>
      <Field label="Telefon raqami (Telegram / WhatsApp uchun)">
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
      </Field>
      <Field label="Amal qilish muddati">
        <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className={inputCls} />
      </Field>
      <Field label="Izoh (ixtiyoriy)">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Oshxona mebeli uchun" className={inputCls} />
      </Field>
      <label className="flex items-center gap-2.5 text-sm font-medium p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950">
        <input type="checkbox" className="w-4 h-4" checked={isReserved} onChange={(e) => setIsReserved(e.target.checked)} />
        Tovarlarni ombordan bron (band) qilib qo&apos;yish
      </label>
      <Btn disabled={busy} onClick={submit}>
        {busy ? "Saqlanmoqda..." : isReserved ? "Bron qilib saqlash" : "Smeta sifatida saqlash"}
      </Btn>
    </Sheet>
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
  /** null: foyda ko'rsatilmaydi */
  cost: number | null;
}

const Profit = ({ value }: { value: number | null }) =>
  value === null ? (
    <span className="text-xs text-slate-400">kelish narxi to&apos;liq emas</span>
  ) : (
    <b className={value < 0 ? "text-rose-600" : "text-emerald-700"}>{formatUZS(value)}</b>
  );

function Checkout({ user, lines, total, cost, needed, customers, customer, onCustomer, onClose, onDone }: CheckoutProps) {
  const [mode, setMode] = useState<PayMode>("CASH");
  const [discount, setDiscount] = useState("");
  const [percent, setPercent] = useState(false);
  const [given, setGiven] = useState("");
  const [cardPart, setCardPart] = useState("");
  const [downPayment, setDownPayment] = useState("");
  const [downMethod, setDownMethod] = useState<"CASH" | "CARD">("CASH");
  const [dueDate, setDueDate] = useState(addDays(7));
  const [search, setSearch] = useState("");
  const [half, setHalf] = useState(false);
  const [address, setAddress] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("+998");
  const { busy, run } = useBusy();
  const saved = useRef(false);

  const rawDiscount = percent ? (total * parseNum(discount)) / 100 : parseNum(discount);
  const discountSum = round2(Math.min(total, Math.max(0, rawDiscount)));
  const net = round2(total - discountSum);
  const down = half ? round2(parseNum(downPayment)) : 0;
  const card = mode === "CARD" ? net : mode === "SPLIT" ? round2(parseNum(cardPart)) : mode === "NASIYA" && downMethod === "CARD" ? down : 0;
  const cash = mode === "CASH" ? net : mode === "SPLIT" ? round2(net - card) : mode === "NASIYA" && downMethod === "CASH" ? down : 0;
  const debt = round2(net - cash - card);
  const change = mode === "CASH" && parseNum(given) > 0 ? parseNum(given) - net : 0;
  const phone = customer?.phone ?? normalizePhone(newPhone);
  const name = customer?.full_name ?? newName.trim();

  const fullAddress = customer?.address || address.trim();

  // Shu raqam boshqa mijozda bo'lsa qarz jimgina uning nomiga yozilib ketmasin
  const samePhone = customer || !phone ? undefined : customers.find((c) => c.phone === phone);

  const matches = search.trim()
    ? customers.filter((c) => matchesSearch(`${c.full_name} ${c.phone} ${c.address}`, search)).slice(0, 5)
    : [];

  let problem = "";
  if (mode === "SPLIT" && (card <= 0 || cash <= 0)) problem = "Karta summasi 0 dan katta va jamidan kichik bo'lsin";
  if (mode === "NASIYA") {
    if (!name) problem = "Mijoz ismini kiriting";
    else if (!phone) problem = "Telefon raqamini to'liq kiriting";
    else if (samePhone) problem = "Bu raqam boshqa mijozda bor. Uni tanlang yoki raqamni o'zgartiring";
    else if (!fullAddress) problem = "Yashash manzilini kiriting";
    else if (half && down <= 0) problem = "Hozir qancha to'layotganini kiriting";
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
            customer_address: fullAddress,
            sale_uuid: saleUuid,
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
            customer_address: debt > 0 ? fullAddress : "",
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
      <div className="hero p-5">
        <div className="text-xs text-brand-100">To&apos;lanadigan summa</div>
        <div className="text-4xl font-bold tracking-tight mt-1">{formatUZS(net)}</div>
        {cost !== null && (
          <div className="flex justify-between text-sm text-brand-100 mt-3 pt-3 border-t border-white/15">
            <span>{net < cost ? "Zarar" : "Sof foyda"}</span>
            <b className={net < cost ? "text-rose-200" : "text-white"}>{formatUZS(Math.abs(net - cost))}</b>
          </div>
        )}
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
        {modes.map((m) => {
          const Icon = PAY[m].icon;
          return (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`py-3 px-1 rounded-2xl flex flex-col items-center gap-1.5 text-xs font-semibold leading-tight border-2 transition ${
                mode === m ? "border-brand-600 bg-brand-50 text-brand-800" : "border-slate-200 text-slate-500"
              }`}
            >
              <Icon className="w-6 h-6" /> {PAY[m].label}
            </button>
          );
        })}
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
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-slate-100">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                onClick={() => {
                  setHalf(value);
                  if (value && !downPayment) setDownPayment(String(Math.round(net / 2)));
                }}
                className={`py-2.5 rounded-xl text-sm font-semibold transition ${half === value ? "bg-white text-brand-800 shadow-sm" : "text-slate-500"}`}
              >
                {value ? "Bir qismini to'laydi" : "Hammasi nasiya"}
              </button>
            ))}
          </div>
          {half && (
            <div className="space-y-2.5">
              <Field label="Hozir to'laydi">
                <NumInput value={downPayment} onChange={(e) => setDownPayment(e.target.value)} className="!text-lg !font-bold" />
              </Field>
              <div className="flex flex-wrap gap-2">
                {[25, 50, 75].map((p) => (
                  <Chip key={p} active={down === Math.round((net * p) / 100)} onClick={() => setDownPayment(String(Math.round((net * p) / 100)))}>
                    {p}%
                  </Chip>
                ))}
              </div>
              <div className="flex gap-2">
                <Chip active={downMethod === "CASH"} onClick={() => setDownMethod("CASH")}>
                  Naqd
                </Chip>
                <Chip active={downMethod === "CARD"} onClick={() => setDownMethod("CARD")}>
                  Karta
                </Chip>
              </div>
            </div>
          )}
          {!customer && (
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Mijoz ismi">
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Ism familiya" className={inputCls} />
              </Field>
              <Field label="Telefon raqami">
                <input type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} className={inputCls} />
              </Field>
            </div>
          )}
          {samePhone && (
            <button type="button" onClick={() => onCustomer(samePhone)} className="w-full text-left flex items-center gap-3 p-3 rounded-2xl bg-amber-50 text-amber-950">
              <Avatar name={samePhone.full_name} />
              <span className="flex-1 min-w-0 text-xs">
                <b className="block text-sm">{samePhone.full_name}</b> Bu raqam shu mijoznikida saqlangan
              </span>
              <span className="text-xs font-bold text-brand-700">Tanlash</span>
            </button>
          )}
          {!customer?.address && (
            <Field label="Yashash manzili">
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Tuman, ko'cha, uy" className={inputCls} />
            </Field>
          )}
          <Field label="Qachon qaytaradi">
            <input type="date" value={dueDate} min={localDate()} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
          </Field>
          <div className="flex gap-2">
            {[7, 15, 30].map((d) => (
              <Chip key={d} active={dueDate === addDays(d)} onClick={() => setDueDate(addDays(d))}>
                {d} kun
              </Chip>
            ))}
          </div>
          <div className="grid grid-cols-2 rounded-2xl bg-amber-50 text-amber-950 p-4">
            <div>
              <div className="text-xs text-amber-800">Hozir to&apos;laydi</div>
              <div className="text-base font-bold">{formatUZS(down)}</div>
            </div>
            <div>
              <div className="text-xs text-amber-800">Qarz bo&apos;lib qoladi</div>
              <div className="text-base font-bold">{formatUZS(Math.max(0, debt))}</div>
            </div>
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
