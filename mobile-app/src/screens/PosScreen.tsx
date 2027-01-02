import { useEffect, useMemo, useRef, useState } from "react";
import { Banknote, Camera, ChevronDown, CreditCard, Eye, EyeOff, Globe, HandCoins, MapPin, Maximize2, Mic, Minimize2, Minus, Pencil, Plus, Printer, Scale, ScanLine, Search, Sparkles, Wallet, ShoppingCart, Trash2, UserRound, X, Zap } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalCategory, type LocalCustomer, type LocalProduct, type LocalQuote, type LocalSale, type LocalUnit, type PaymentType } from "../lib/db";
import { api } from "../lib/api";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { addDays, formatUZS, localDate, matchesSearch, normalizePhone, parseNum, round2, round3 } from "../lib/util";
import { pulseElement } from "../lib/motion";
import { getPrinterConfig, printSaleReceipt } from "../lib/printer";
import { ask, Avatar, Btn, Chip, confirmAsk, Empty, Field, inputCls, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import WeightSaleSheet from "../components/WeightSaleSheet";
import AISaleSheet, { type AICommand, type AIParseSaleResult } from "../components/AISaleSheet";
import ReceiptSheet from "../components/ReceiptSheet";
import Scanner from "../components/Scanner";
import { findByCode, findByScaleCode, looksMisread, misreadWarning, normalizeBarcode, splitExtra } from "../lib/barcode";
import { generateInternalEan13 } from "../lib/barcodeSvg";
import { lookupCatalog, sourceLabel } from "../lib/catalog";
import { useHardwareScanner } from "../lib/useHardwareScanner";
import { QuoteShareSheet } from "./QuotesScreen";

interface CartLine {
  uuid: string;
  unit: string;
  qty: string;
  /** null: rasmiy narx, matn: kassir o'zgartirgan narx */
  price: string | null;
}

interface CartTab {
  id: string;
  num: number;
  label: string;
  customerUuid: string | null;
  items: CartLine[];
}

interface CartWorkspace {
  activeId: string;
  nextNum: number;
  tabs: CartTab[];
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
const CARTS_KEY = "mebelpos_carts_v2";
const HIDE_PROFIT_KEY = "mebelpos_hide_profit";
const MAX_PARALLEL_CARTS = 10;

function makeFreshTab(num: number, items: CartLine[] = []): CartTab {
  return { id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, num, label: "", customerUuid: null, items };
}

function loadWorkspace(): CartWorkspace {
  try {
    const raw = JSON.parse(localStorage.getItem(CARTS_KEY) || "null") as CartWorkspace | null;
    if (raw && Array.isArray(raw.tabs) && raw.tabs.length > 0) {
      const activeId = raw.tabs.some((t) => t.id === raw.activeId) ? raw.activeId : raw.tabs[0].id;
      const maxNum = raw.tabs.reduce((m, t) => Math.max(m, t.num || 1), 1);
      return { activeId, nextNum: Math.max(raw.nextNum || 2, maxNum + 1), tabs: raw.tabs };
    }
  } catch {
    // buzilgan JSON bo'lsa yangidan yaratamiz
  }
  // Eski bitta savatdan avtomatik ko'chirish
  let legacyItems: CartLine[] = [];
  try {
    const old = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    if (Array.isArray(old)) legacyItems = old;
  } catch {
    legacyItems = [];
  }
  const first = makeFreshTab(1, legacyItems);
  return { activeId: first.id, nextNum: 2, tabs: [first] };
}

const isWeighable = (p: LocalProduct) => /^(kg|кг)$/i.test(p.base_unit_name.trim());

export default function PosScreen({ user, onDataChanged, refreshTick }: { user: AuthUser; onDataChanged: () => void; refreshTick: number }) {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [customers, setCustomers] = useState<LocalCustomer[]>([]);
  const [workspace, setWorkspace] = useState<CartWorkspace>(loadWorkspace);
  const [showCart, setShowCart] = useState(false);
  const [wideCart, setWideCart] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [categories, setCategories] = useState<LocalCategory[]>([]);
  const [category, setCategory] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [quickAddCode, setQuickAddCode] = useState<string | null>(null);
  const [showAI, setShowAI] = useState(false);
  const [weightProduct, setWeightProduct] = useState<LocalProduct | null>(null);
  const scanAfterWeight = useRef(false);
  const [aiCheckoutHint, setAiCheckoutHint] = useState<{ mode?: PayMode; dueDate?: string | null; given?: number } | null>(null);
  const [receipt, setReceipt] = useState<LocalSale | null>(null);
  const [lastSale, setLastSale] = useState<LocalSale | null>(null);
  const [showQuoteSheet, setShowQuoteSheet] = useState(false);
  const [savedQuote, setSavedQuote] = useState<LocalQuote | null>(null);

  const activeTab = workspace.tabs.find((t) => t.id === workspace.activeId) ?? workspace.tabs[0];
  const cart = activeTab.items;
  const customer = useMemo(
    () => (activeTab.customerUuid ? customers.find((c) => c.client_uuid === activeTab.customerUuid) ?? null : null),
    [activeTab.customerUuid, customers]
  );

  const setCart = (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
    setWorkspace((ws) => ({
      ...ws,
      tabs: ws.tabs.map((t) =>
        t.id === ws.activeId ? { ...t, items: typeof updater === "function" ? updater(t.items) : updater } : t
      ),
    }));
  };

  const setCustomer = (next: LocalCustomer | null) => {
    setWorkspace((ws) => ({
      ...ws,
      tabs: ws.tabs.map((t) => (t.id === ws.activeId ? { ...t, customerUuid: next?.client_uuid ?? null } : t)),
    }));
  };

  const openNewTab = () => {
    if (workspace.tabs.length >= MAX_PARALLEL_CARTS) {
      toast(`Bir vaqtda ko'pi bilan ${MAX_PARALLEL_CARTS} ta savdo ochish mumkin`, true);
      return;
    }
    const created = makeFreshTab(workspace.nextNum);
    setWorkspace((ws) => ({
      activeId: created.id,
      nextNum: ws.nextNum + 1,
      tabs: [...ws.tabs, created],
    }));
    setExpandedKey(null);
    toast(`Savdo #${created.num} ochildi`);
  };

  const switchTab = (id: string) => {
    setWorkspace((ws) => ({ ...ws, activeId: id }));
    setExpandedKey(null);
  };

  const closeTab = async (tab: CartTab) => {
    if (tab.items.length > 0) {
      const title = tab.label || `Savdo #${tab.num}`;
      if (!(await confirmAsk(`${title} da ${tab.items.length} xil tovar bor. Yopilsinmi?`))) return;
    }
    setWorkspace((ws) => {
      if (ws.tabs.length <= 1) {
        const fresh = makeFreshTab(1);
        return { activeId: fresh.id, nextNum: 2, tabs: [fresh] };
      }
      const idx = ws.tabs.findIndex((t) => t.id === tab.id);
      const remaining = ws.tabs.filter((t) => t.id !== tab.id);
      const nextActive = ws.activeId === tab.id ? remaining[Math.max(0, idx - 1)].id : ws.activeId;
      return { ...ws, activeId: nextActive, tabs: remaining };
    });
    setExpandedKey(null);
  };

  const renameTab = async (tab: CartTab) => {
    const next = await ask({
      title: `Savdo #${tab.num} nomi`,
      label: "Mijoz yoki izoh (masalan: Usta Anvar)",
      initial: tab.label,
      ok: "Saqlash",
      danger: false,
    });
    if (next === null) return;
    setWorkspace((ws) => ({
      ...ws,
      tabs: ws.tabs.map((t) => (t.id === tab.id ? { ...t, label: next.trim() } : t)),
    }));
  };

  const finishActiveTab = (kindLabel: string) => {
    const finishedLabel = activeTab.label || `Savdo #${activeTab.num}`;
    if (workspace.tabs.length > 1) {
      const idx = workspace.tabs.findIndex((t) => t.id === activeTab.id);
      const remaining = workspace.tabs.filter((t) => t.id !== activeTab.id);
      const nextTab = remaining[Math.max(0, idx - 1)];
      setWorkspace((ws) => ({ ...ws, activeId: nextTab.id, tabs: remaining }));
      toast(`${finishedLabel} ${kindLabel} · ${nextTab.label || `Savdo #${nextTab.num}`} ga o'tildi`);
    } else {
      const fresh = makeFreshTab(1);
      setWorkspace({ activeId: fresh.id, nextNum: 2, tabs: [fresh] });
    }
    setExpandedKey(null);
  };

  const canDiscount = can(user, "can_give_discount");
  const canCost = can(user, "can_view_cost_price");
  const canManageProducts = can(user, "can_manage_products");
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

  useEffect(() => {
    localStorage.setItem(CARTS_KEY, JSON.stringify(workspace));
  }, [workspace]);

  const tabStats = useMemo(() => {
    const byUuid = new Map(products.map((p) => [p.client_uuid, p]));
    const byCust = new Map(customers.map((c) => [c.client_uuid, c]));
    const out: Record<string, { count: number; total: number; customerName?: string }> = {};
    for (const tab of workspace.tabs) {
      const cust = tab.customerUuid ? byCust.get(tab.customerUuid) : undefined;
      const wholesale = cust?.price_type === "WHOLESALE";
      let sum = 0;
      for (const line of tab.items) {
        const product = byUuid.get(line.uuid);
        if (!product) continue;
        const conv = product.conversions.find((c) => c.from_unit_name === line.unit);
        const multiplier = conv?.multiplier_to_base ?? 1;
        const retail = conv?.sell_price_override ?? round2(product.sell_price * multiplier);
        const listPrice = wholesale && product.wholesale_price != null ? round2(product.wholesale_price * multiplier) : retail;
        const unitPrice = line.price === null ? listPrice : Math.max(0, round2(parseNum(line.price)));
        const qtyNum = Math.max(0, round3(parseNum(line.qty)));
        sum += round2(qtyNum * unitPrice);
      }
      out[tab.id] = { count: tab.items.length, total: round2(sum), customerName: cust?.full_name };
    }
    return out;
  }, [workspace.tabs, products, customers]);

  const filtered = useMemo(() => {
    return products.filter((p) => {
      if (category !== null && p.category_id !== category) return false;
      return matchesSearch(`${p.name} ${p.barcode} ${p.extra_barcodes || ""} ${p.warehouse_location}`, query);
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

  function addToCart(product: LocalProduct, el?: HTMLElement | null, qtyAdd = 1, unitName?: string) {
    pulseElement(el ?? null);
    const chosenUnit = unitName || product.base_unit_name;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.uuid === product.client_uuid && c.unit === chosenUnit);
      if (idx < 0) return [...prev, { uuid: product.client_uuid, unit: chosenUnit, qty: String(round3(qtyAdd)), price: null }];
      return prev.map((c, i) => (i === idx ? { ...c, qty: String(round3(parseNum(c.qty) + qtyAdd)) } : c));
    });
  }

  function addByCode(code: string): boolean {
    const product = findByCode(products, code);
    if (product && isWeighable(product)) {
      // Oddiy tarozi: og'irlikni kassir kiritadi, 1 kg deb o'zimiz qo'shmaymiz
      setWeightProduct(product);
      return true;
    }
    if (product) {
      addToCart(product);
      toast(`${product.name} savatga qo'shildi`);
      return true;
    }
    const scale = findByScaleCode(products, code);
    if (scale) {
      addToCart(scale.product, null, scale.weight);
      toast(`${scale.product.name} · ${scale.weight} ${scale.product.base_unit_name} savatga qo'shildi`);
      return true;
    }
    return false;
  }

  /** Qo'shilgan tovarlar va "bekor qilish" funksiyasini qaytaradi (telefonda hali yo'q tovar qo'shilmaydi). */
  function applyAIResult(res: AIParseSaleResult, goCheckout: boolean): { added: string[]; skipped: string[]; undo: () => void } {
    const byUuid = new Map(products.map((p) => [p.client_uuid, p]));
    const known = res.items.filter((it) => byUuid.has(it.product_uuid));
    const skipped = res.items.filter((it) => !byUuid.has(it.product_uuid)).map((it) => it.name);
    const before = { cart, customer };
    setCart((prev) => {
      const next = [...prev];
      for (const it of known) {
        const idx = next.findIndex((c) => c.uuid === it.product_uuid && c.unit === it.unit);
        if (idx < 0) {
          next.push({ uuid: it.product_uuid, unit: it.unit, qty: String(round3(it.quantity)), price: null });
        } else {
          next[idx] = { ...next[idx], qty: String(round3(parseNum(next[idx].qty) + it.quantity)) };
        }
      }
      return next;
    });
    if (res.customer) {
      const found = customers.find((c) => c.client_uuid === res.customer!.client_uuid) ?? null;
      if (found) setCustomer(found);
    }
    if (skipped.length) toast(`Telefonda hali yo'q, qo'shilmadi: ${skipped.join(", ")}. Sinxronlang`, true);
    if (goCheckout && known.length) {
      setShowAI(false);
      setAiCheckoutHint({ mode: res.payment_mode || undefined, dueDate: res.due_date });
      setCheckout(true);
    }
    return {
      added: known.map((it) => `${it.name} ${it.quantity} ${it.unit}`),
      skipped,
      undo: () => {
        setCart(before.cart);
        setCustomer(before.customer);
      },
    };
  }

  /** Ovozli yordamchi buyrug'i. Savdoni hech qachon o'zi yakunlamaydi: to'lov oynasini ochadi, kassir tasdiqlaydi. */
  async function runAICommand(command: AICommand): Promise<string> {
    const removed = (line: PricedLine) => {
      setCart((prev) => prev.filter((c) => !(c.uuid === line.uuid && c.unit === line.unit)));
      return `${line.product.name} savatdan olib tashlandi. Jami: ${formatUZS(round2(total - line.subtotal))}`;
    };
    const openCheckout = (hint: { mode?: PayMode; given?: number }) => {
      if (cartProblem || meta?.subscription_expired) return cartProblem || "Obuna muddati tugagan";
      setShowAI(false);
      setAiCheckoutHint(hint);
      setCheckout(true);
      return "To'lov oynasi ochildi";
    };
    if (command.action === "ANSWER") return command.answer || "";
    if (!lines.length) return "Savat bo'sh";
    switch (command.action) {
      case "TOTAL":
        return `Savatda ${lines.length} xil tovar. Jami: ${formatUZS(total)}`;
      case "REMOVE_LAST":
        return removed(lines[lines.length - 1]);
      case "REMOVE_ITEM": {
        const found = lines.filter((l) => command.product_uuids?.includes(l.uuid));
        if (!found.length) return `Savatda "${command.query}" yo'q`;
        if (found.length > 1) return `Qaysi biri? ${found.map((l) => l.product.name).join(", ")}. To'liq nomini ayting`;
        return removed(found[0]);
      }
      case "CLEAR":
        if (!(await confirmAsk("Savat tozalansinmi?", `${lines.length} xil tovar olib tashlanadi.`))) return "Savat o'zgarmadi";
        setCart([]);
        return "Savat tozalandi";
      case "PAY": {
        const amount = command.amount || 0;
        if (amount < total) return `${formatUZS(amount)} yetmaydi. Jami ${formatUZS(total)}, yana ${formatUZS(round2(total - amount))} kerak`;
        const message = openCheckout(command.mode === "CARD" ? { mode: "CARD" } : { mode: "CASH", given: amount });
        if (command.mode !== "CARD") toast(`Qaytim: ${formatUZS(round2(amount - total))}`);
        return message;
      }
      default:
        return openCheckout({});
    }
  }

  // USB / Bluetooth skaner: qidiruv maydoni tanlanmagan bo'lsa ham ishlaydi
  useHardwareScanner(
    (raw) => {
      const code = normalizeBarcode(raw);
      if (addByCode(code)) return;
      if (canManageProducts) setQuickAddCode(code);
      else toast(`${code}: omborda yo'q — do'kon egasiga ayting`, true);
    },
    !checkout && !scanning && !quickAddCode && !showAI && !weightProduct && !receipt && !showQuoteSheet && !savedQuote
  );

  const quickProducts = useMemo(() => products.filter((p) => p.is_quick_item).slice(0, 14), [products]);
  const shopType = meta?.shop_type || "BAZA";
  const aiEnabled = meta?.ai_enabled !== false;
  const onProductClick = (p: LocalProduct, el?: HTMLElement | null) => {
    if (isWeighable(p)) {
      setWeightProduct(p);
      return;
    }
    addToCart(p, el);
  };

  /** Kameradan kelgan bo'lsa, og'irlik kiritilgach skaner yana ochiladi */
  const closeWeight = () => {
    setWeightProduct(null);
    if (scanAfterWeight.current) {
      scanAfterWeight.current = false;
      setScanning(true);
    }
  };

  const patchLine = (index: number, patch: Partial<CartLine>) => setCart((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  const removeLine = (index: number) => setCart((prev) => prev.filter((_, i) => i !== index));

  const renderCartItems = (twoCol = false) => (
    <div className={twoCol ? "grid gap-2.5 md:grid-cols-2 items-start" : "space-y-1.5"}>
      {lines.length === 0 && (
        <div className="py-10 text-center text-sm text-slate-400 col-span-full">
          Savat bo&apos;sh. Mahsulotni bosing yoki shtrix-kodni skanerlang.
        </div>
      )}
      {lines.map((l) => {
        const key = `${l.uuid}-${l.unit}`;
        const index = cart.findIndex((c) => c.uuid === l.uuid && c.unit === l.unit);
        const short = needed[l.uuid] > l.product.stock_qty;
        const isOpen = expandedKey === key;
        const lineProfit = l.unitCost !== null ? (l.unitPrice - l.unitCost) * l.qtyNum : null;
        return (
          <div
            key={key}
            className={`rounded-2xl border transition min-w-0 ${
              isOpen
                ? "border-brand-400 bg-brand-50/30 p-3 shadow-sm space-y-2.5"
                : short
                  ? "border-rose-200 bg-rose-50/40 px-3 py-2"
                  : "border-slate-200/80 bg-slate-50/60 hover:bg-white px-3 py-2"
            }`}
          >
            {/* Ixcham 1-qator: Nomi + miqdor + summa + o'chirish */}
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setExpandedKey(isOpen ? null : key)}
                className="min-w-0 flex-1 text-left group"
              >
                <div className="text-[13px] font-semibold text-slate-900 truncate group-hover:text-brand-700 leading-tight">
                  {l.product.name}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 mt-0.5 leading-tight">
                  <span>
                    {l.qtyNum} {l.unit} × {l.unitPrice.toLocaleString("ru-RU")}
                  </span>
                  {short && <span className="text-rose-600 font-bold">· Qoldiq: {l.product.stock_qty}</span>}
                  {showProfit && lineProfit !== null && (
                    <span className={`font-semibold ${lineProfit < 0 ? "text-rose-600" : "text-emerald-700"}`}>
                      · {lineProfit >= 0 ? "+" : ""}{Math.round(lineProfit).toLocaleString("ru-RU")}
                    </span>
                  )}
                </div>
              </button>

              {/* Ixcham pill stepper */}
              <div className="flex items-center rounded-xl bg-white border border-slate-200 shrink-0 overflow-hidden">
                <button
                  type="button"
                  aria-label="Kamaytirish"
                  onClick={() => (l.qtyNum <= 1 ? removeLine(index) : patchLine(index, { qty: String(round3(l.qtyNum - 1)) }))}
                  className="w-7 h-7 flex items-center justify-center hover:bg-slate-100 text-slate-600"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedKey(isOpen ? null : key)}
                  className="min-w-7 px-1 text-center text-xs font-bold text-slate-900 tabular-nums"
                  title="Miqdor va narxni tahrirlash"
                >
                  {l.qtyNum}
                </button>
                <button
                  type="button"
                  aria-label="Ko'paytirish"
                  onClick={() => patchLine(index, { qty: String(round3(l.qtyNum + 1)) })}
                  className="w-7 h-7 flex items-center justify-center hover:bg-slate-100 text-slate-600"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <div className="text-right shrink-0">
                <div className="text-xs sm:text-[13px] font-bold text-slate-900 tabular-nums whitespace-nowrap">
                  {Math.round(l.subtotal).toLocaleString("ru-RU")}
                </div>
                <div className="flex items-center justify-end gap-1.5 mt-0.5">
                  <button
                    type="button"
                    aria-label="Tahrirlash"
                    onClick={() => setExpandedKey(isOpen ? null : key)}
                    className={`text-[10px] inline-flex items-center gap-0.5 font-semibold ${isOpen ? "text-brand-700" : "text-slate-400 hover:text-brand-700"}`}
                  >
                    {isOpen ? <ChevronDown className="w-3 h-3 rotate-180" /> : <Pencil className="w-2.5 h-2.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label="O'chirish"
                    onClick={() => removeLine(index)}
                    className="text-rose-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Bosilganda ochiladigan tahrirlash qismi (narx, birlik, aniq miqdor) */}
            {isOpen && (
              <div className="pt-2 border-t border-brand-200/60 space-y-2">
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
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] font-semibold text-slate-500">Miqdor ({l.unit})</span>
                    <NumInput
                      aria-label="Miqdor"
                      value={l.qty}
                      onChange={(e) => patchLine(index, { qty: e.target.value })}
                      className="!py-1.5 !px-2.5 mt-0.5 text-sm font-bold !bg-white"
                    />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold text-slate-500">1 {l.unit} narxi</span>
                    {canDiscount ? (
                      <NumInput
                        aria-label="Sotish narxi"
                        value={l.price ?? String(l.listPrice)}
                        onChange={(e) => patchLine(index, { price: e.target.value })}
                        className="!py-1.5 !px-2.5 mt-0.5 text-sm font-bold !bg-white"
                      />
                    ) : (
                      <div className="py-2 text-sm font-bold text-slate-800">{formatUZS(l.unitPrice)}</div>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className={short ? "text-rose-600 font-semibold" : ""}>
                    Qoldiq: {l.product.stock_qty} {l.product.base_unit_name}
                  </span>
                  <div className="flex items-center gap-2">
                    {showProfit && l.unitCost !== null && <span>Kelish: {formatUZS(l.unitCost)}</span>}
                    {l.unitPrice !== l.listPrice && (
                      <button type="button" onClick={() => patchLine(index, { price: null })} className="font-semibold text-brand-700 underline">
                        Asli {l.listPrice.toLocaleString("ru-RU")}
                      </button>
                    )}
                  </div>
                </div>
                {canCost && l.unitCost !== null && l.unitPrice < l.unitCost && (
                  <div className="text-xs font-semibold text-rose-600">
                    Kelish narxidan past, zarar{showProfit && `: ${formatUZS((l.unitCost - l.unitPrice) * l.qtyNum)}`}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
  const cartPanel = renderCartItems(false);

  const cartFooter = (
    <div className="space-y-2 pt-2.5 border-t border-slate-100">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500">{lines.length} xil tovar</span>
        <span className="text-lg sm:text-xl font-bold text-slate-900 tabular-nums">{formatUZS(total)}</span>
      </div>
      {canCost && lines.length > 0 && (
        <div className="flex items-center justify-between text-xs">
          <button type="button" onClick={toggleProfit} className="flex items-center gap-1 text-slate-500 hover:text-slate-700">
            {hideProfit ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />} {hideProfit ? "Foydani ko'rsatish" : "Sof foyda"}
          </button>
          {showProfit && <Profit value={cost === null ? null : total - cost} />}
        </div>
      )}
      {cartProblem && <div className="text-xs font-semibold text-rose-600">{cartProblem}</div>}
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Btn disabled={!lines.length || Boolean(cartProblem) || meta?.subscription_expired} onClick={() => { setWideCart(false); setCheckout(true); }}>
          To&apos;lovga o&apos;tish
        </Btn>
        {lines.length > 0 && !meta?.subscription_expired && (
          <Btn
            tone="gray"
            disabled={Boolean(cartProblem)}
            onClick={() => { setWideCart(false); setShowQuoteSheet(true); }}
            className="!w-auto !px-3.5"
            title="Smeta / Bron saqlash"
          >
            Smeta
          </Btn>
        )}
      </div>
      {lines.length > 0 && (
        <button
          type="button"
          onClick={async () => (await confirmAsk("Savat tozalansinmi?")) && setCart([])}
          className="w-full text-[11px] font-medium text-slate-400 hover:text-rose-600 py-0.5 transition"
        >
          Savatni tozalash
        </button>
      )}
    </div>
  );

  const activeTitle = activeTab.label || (customer ? customer.full_name.split(" ")[0] : `Savdo #${activeTab.num}`);

  const parallelTabsBar = (
    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      {workspace.tabs.map((tab) => {
        const isActive = tab.id === activeTab.id;
        const st = tabStats[tab.id] || { count: tab.items.length, total: 0 };
        const name = tab.label || (st.customerName ? st.customerName.split(" ")[0] : `Savdo #${tab.num}`);
        return (
          <div
            key={tab.id}
            className={`inline-flex items-center rounded-2xl border transition shrink-0 ${
              isActive
                ? "bg-brand-600 text-white border-brand-600 shadow-sm"
                : "bg-white text-slate-700 border-slate-200 hover:border-brand-300"
            }`}
          >
            <button
              type="button"
              onClick={() => switchTab(tab.id)}
              className="flex items-center gap-1.5 pl-3 pr-2 py-2 text-xs font-bold whitespace-nowrap"
            >
              <span>{name}</span>
              {st.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
                    isActive ? "bg-white/20 text-white" : "bg-brand-50 text-brand-700"
                  }`}
                >
                  {st.count}
                </span>
              )}
              {st.total > 0 && (
                <span className={`text-[11px] font-semibold tabular-nums hidden sm:inline ${isActive ? "text-brand-100" : "text-slate-400"}`}>
                  · {Math.round(st.total).toLocaleString("ru-RU")}
                </span>
              )}
            </button>
            {isActive && (
              <button
                type="button"
                aria-label="Savdo nomini o'zgartirish"
                title="Nom berish (masalan: Usta Anvar)"
                onClick={() => renameTab(tab)}
                className="p-1.5 text-brand-100 hover:text-white transition"
              >
                <Pencil className="w-3 h-3" />
              </button>
            )}
            {workspace.tabs.length > 1 && (
              <button
                type="button"
                aria-label="Savdoni yopish"
                title="Yopish"
                onClick={() => closeTab(tab)}
                className={`p-1.5 pr-2 transition ${isActive ? "text-brand-100 hover:text-white" : "text-slate-400 hover:text-rose-600"}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        onClick={openNewTab}
        className="inline-flex items-center gap-1 px-3 py-2 rounded-2xl border border-dashed border-brand-400 bg-brand-50/70 hover:bg-brand-100/80 text-brand-700 text-xs font-bold whitespace-nowrap shrink-0 transition"
        title="Boshqa mijoz uchun parallel savdo ochish"
      >
        <Plus className="w-3.5 h-3.5" /> {workspace.tabs.length === 1 ? "2-savdo" : "Yangi savdo"}
      </button>
      {lastSale && (
        <button
          type="button"
          onClick={() => setReceipt(lastSale)}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-2xl border border-slate-200 bg-white hover:border-brand-300 text-slate-700 text-xs font-bold whitespace-nowrap shrink-0 transition ml-auto"
          title="Oxirgi chekni ko'rish, qayta chop etish yoki Telegram/WhatsApp ga yuborish"
        >
          <Printer className="w-3.5 h-3.5 text-brand-600" /> Oxirgi chek
        </button>
      )}
    </div>
  );

  return (
    <div className="p-4 pb-52 lg:pb-6 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px] lg:gap-5 lg:items-start">
      <div className="min-w-0 space-y-3">
        {parallelTabsBar}
        <form
          className="flex gap-2 sticky top-[68px] z-10"
          onSubmit={(e) => {
            // USB/Bluetooth skaner kodni yozib, Enter yuboradi
            e.preventDefault();
            const trimmed = query.trim();
            if (addByCode(trimmed)) {
              setQuery("");
            } else if (filtered.length === 1) {
              onProductClick(filtered[0]);
              setQuery("");
            } else if (trimmed && filtered.length === 0 && /^[0-9]{6,}$/.test(trimmed)) {
              if (canManageProducts) {
                setQuickAddCode(trimmed);
                setQuery("");
              } else {
                toast(`${trimmed}: omborda yo'q — do'kon egasiga ayting`, true);
              }
            }
          }}
        >
          <SearchBox value={query} onChange={setQuery} placeholder={shopType === "MARKET" ? "Nomi yoki shtrix-kod / tarozi kodi..." : "Nomi, shtrix-kod yoki joyi (A-01)..."} />
          {aiEnabled && (
            <button
              type="button"
              aria-label="Ovoz bilan savdo"
              title="Ovoz yoki matn bilan savdo"
              onClick={() => setShowAI(true)}
              className="px-3.5 rounded-2xl bg-brand-600 hover:bg-brand-700 text-white shrink-0 inline-flex items-center gap-1.5 text-xs font-bold transition shadow-sm"
            >
              <Mic className="w-5 h-5" />
              <span className="hidden sm:inline">Ovoz</span>
            </button>
          )}
          <button type="button" aria-label="Kamera bilan skanerlash" onClick={() => setScanning(true)} className="px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white shrink-0 transition">
            <ScanLine className="w-5 h-5" />
          </button>
        </form>

        {/* Tez tugmalar (oziq-ovqat: Non, Sut, Paket va b. — 1 bosishda savatda) */}
        {quickProducts.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 shrink-0 pr-1">
              <Zap className="w-3.5 h-3.5 fill-amber-400 text-amber-600" /> Tez:
            </span>
            {quickProducts.map((p) => (
              <button
                key={p.client_uuid}
                type="button"
                onClick={(e) => onProductClick(p, e.currentTarget)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-amber-50 hover:bg-amber-100 border border-amber-200/80 text-amber-950 text-xs font-bold whitespace-nowrap shrink-0 active:scale-95 transition"
              >
                <span>{p.name}</span>
                <span className="text-[11px] font-semibold text-amber-700 tabular-nums">
                  {Math.round(p.sell_price).toLocaleString("ru-RU")}
                </span>
              </button>
            ))}
          </div>
        )}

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
        {filtered.length === 0 && (
          <div className="space-y-2.5">
            <Empty>Mahsulot topilmadi</Empty>
            {canManageProducts && query.trim().length >= 3 && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    setQuickAddCode(query.trim());
                    setQuery("");
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-sm transition"
                >
                  <Plus className="w-4 h-4" /> &laquo;{query.trim()}&raquo; ni 3 soniyada qo&apos;shish va sotish
                </button>
              </div>
            )}
          </div>
        )}
        <div className="grid gap-2.5 sm:grid-cols-2">
          {shown.map((p) => (
            <div
              key={p.client_uuid}
              onClick={(e) => onProductClick(p, e.currentTarget)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onProductClick(p)}
              className={`min-w-0 w-full text-left bg-white hover:bg-brand-50/30 rounded-2xl p-3 shadow-sm flex items-center gap-3 transition cursor-pointer ring-2 ${needed[p.client_uuid] ? "ring-brand-500 bg-brand-50/20" : "ring-transparent"}`}
            >
              <span className="relative shrink-0">
                {p.image_url ? (
                  <img
                    src={p.image_url}
                    alt={p.name}
                    loading="lazy"
                    className="w-11 h-11 rounded-2xl object-cover border border-slate-200/80 bg-slate-50"
                  />
                ) : (
                  <Avatar name={p.name} className="w-11 h-11" />
                )}
                {needed[p.client_uuid] > 0 && (
                  <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-brand-600 text-white text-xs font-bold flex items-center justify-center shadow-sm">
                    {needed[p.client_uuid]}
                  </span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-1.5">
                  <div className="text-sm font-semibold text-slate-900 leading-snug line-clamp-2 break-words">{p.name}</div>
                  {isWeighable(p) && (
                    <button
                      type="button"
                      title="Og'irlik / Summaga sotish"
                      onClick={(e) => {
                        e.stopPropagation();
                        setWeightProduct(p);
                      }}
                      className="p-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 shrink-0"
                    >
                      <Scale className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 mt-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    {p.warehouse_location && shopType !== "MARKET" && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 text-[11px] font-semibold shrink-0">
                        <MapPin className="w-3 h-3" /> {p.warehouse_location}
                      </span>
                    )}
                    {p.attributes_note && (
                      <span className="px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-700 text-[11px] font-semibold shrink-0">
                        {p.attributes_note}
                      </span>
                    )}
                    {p.expiry_date && p.expiry_date <= addDays(7) && (
                      <span
                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                          p.expiry_date < localDate() ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {p.expiry_date < localDate() ? "Muddati o'tgan" : `Srok: ${p.expiry_date.slice(5)}`}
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
            </div>
          ))}
        </div>
        {more}
      </div>

      {/* Kompyuter: ixcham savat paneli + 1 bosishda keng ekranli ko'rinish */}
      <aside className="hidden lg:flex flex-col sticky top-[76px] max-h-[calc(100dvh-96px)] bg-white rounded-3xl border border-slate-200/90 shadow-sm p-3.5 gap-2.5">
        <div className="flex items-center justify-between gap-2 shrink-0 px-0.5">
          <div className="text-sm font-bold text-slate-900 flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-xl bg-brand-600 text-white flex items-center justify-center shrink-0">
              <ShoppingCart className="w-3.5 h-3.5" />
            </span>
            <span className="truncate">{activeTitle}</span>
            {lines.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-xs font-bold shrink-0">{lines.length}</span>
            )}
          </div>
          {lines.length > 0 && (
            <button
              type="button"
              onClick={() => setWideCart(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-brand-50 hover:text-brand-700 text-[11px] font-semibold text-slate-600 transition"
              title="Savatni keng oynada ochish"
            >
              <Maximize2 className="w-3.5 h-3.5" /> Kengaytirish
            </button>
          )}
        </div>
        <div data-lenis-prevent className="flex-1 min-h-0 overflow-y-auto thin-scroll pr-0.5">
          {cartPanel}
        </div>
        <div className="shrink-0">{cartFooter}</div>
      </aside>

      {/* Keng ekranli Savat (katta buyurtmalar uchun 2 ustunli qulay oyna) */}
      {wideCart && !checkout && (
        <div className="fixed inset-0 z-50 bg-brand-950/55 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setWideCart(false)}>
          <div
            role="dialog"
            aria-modal="true"
            data-lenis-prevent
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[88dvh] bg-white rounded-[28px] shadow-lift flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-2xl bg-brand-600 text-white flex items-center justify-center">
                  <ShoppingCart className="w-4 h-4" />
                </span>
                <div>
                  <div className="text-base font-bold text-slate-900">{activeTitle} — {lines.length} xil tovar</div>
                  <div className="text-xs text-slate-500">Istalgan mahsulotni bosib narx, birlik va miqdorni tahrirlang</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWideCart(false)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700"
              >
                <Minimize2 className="w-4 h-4" /> Yopish
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto thin-scroll p-5">
              {renderCartItems(true)}
            </div>
            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 shrink-0">
              {cartFooter}
            </div>
          </div>
        </div>
      )}

      {/* Telefon: zamonaviy suzuvchi savat paneli + tezkor to'lov tugmasi */}
      {lines.length > 0 && (
        <div className="lg:hidden fixed bottom-[86px] left-1/2 -translate-x-1/2 w-[calc(100%-24px)] max-w-[540px] z-30 bg-brand-900/95 backdrop-blur-md text-white rounded-[22px] p-2 pl-3.5 shadow-lift flex items-center gap-2 border border-white/10">
          <button
            type="button"
            onClick={() => setShowCart(true)}
            className="flex-1 min-w-0 flex items-center gap-2.5 text-left py-1.5"
          >
            <span className="relative shrink-0 w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center">
              <ShoppingCart className="w-4 h-4" />
              <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-amber-400 text-brand-950 text-[11px] font-extrabold flex items-center justify-center">
                {lines.length}
              </span>
            </span>
            <span className="min-w-0">
              <span className="block text-[11px] text-brand-200 leading-none truncate">
                {activeTitle}{workspace.tabs.length > 1 ? ` (${workspace.tabs.length} ta ochiq)` : " · Savatni ko'rish"}
              </span>
              <span className="block text-base font-bold leading-tight truncate tabular-nums mt-0.5">{formatUZS(total)}</span>
            </span>
          </button>
          <button
            type="button"
            disabled={Boolean(cartProblem) || meta?.subscription_expired}
            onClick={() => setCheckout(true)}
            className="shrink-0 px-4 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-brand-950 text-xs font-extrabold transition disabled:opacity-40"
          >
            To&apos;lov →
          </button>
        </div>
      )}
      {showCart && !checkout && (
        <Sheet title={`${activeTitle} (${lines.length} xil)`} onClose={() => setShowCart(false)}>
          {workspace.tabs.length > 1 && <div className="pb-1">{parallelTabsBar}</div>}
          {cartPanel}
          {cartFooter}
        </Sheet>
      )}

      {scanning && (
        <Scanner
          continuous
          onClose={() => setScanning(false)}
          onContinuousCode={(code) => {
            const trimmed = code.trim();
            const exact = findByCode(products, trimmed);
            if (exact && isWeighable(exact)) {
              scanAfterWeight.current = true;
              setScanning(false);
              setWeightProduct(exact);
              return { ok: true, close: true, label: exact.name };
            }
            const matched = exact ?? findByScaleCode(products, trimmed)?.product;
            if (addByCode(trimmed)) {
              return { ok: true, label: matched ? `${matched.name} savatga qo'shildi` : `${trimmed} qo'shildi` };
            }
            if (canManageProducts) {
              setScanning(false);
              setQuickAddCode(trimmed);
              return { ok: false, close: true };
            }
            toast(`${trimmed}: omborda yo'q — do'kon egasiga ayting`, true);
            return { ok: false, label: `${trimmed} topilmadi` };
          }}
          onCode={(code) => {
            setScanning(false);
            const trimmed = code.trim();
            if (!addByCode(trimmed)) {
              if (canManageProducts) {
                setQuickAddCode(trimmed);
              } else {
                setQuery(trimmed);
                toast(`${trimmed}: omborda yo'q — do'kon egasiga ayting`, true);
              }
            }
          }}
        />
      )}
      {quickAddCode && (
        <QuickAddBarcodeSheet
          initialInput={quickAddCode}
          categories={categories}
          onClose={() => setQuickAddCode(null)}
          onSaved={(created) => {
            setQuickAddCode(null);
            setProducts((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
            onProductClick(created);
            toast(`${created.name} bazaga qo'shildi va savatga solindi!`);
            onDataChanged();
          }}
        />
      )}
      {showAI && <AISaleSheet onClose={() => setShowAI(false)} onApply={applyAIResult} onCommand={runAICommand} cartTotal={total} cartCount={lines.length} />}
      {weightProduct && (
        <WeightSaleSheet
          product={weightProduct}
          inCart={needed[weightProduct.client_uuid] || 0}
          allowNegative={Boolean(meta?.allow_negative_stock)}
          onClose={closeWeight}
          onAdd={(qty) => {
            addToCart(weightProduct, null, qty);
            toast(`${weightProduct.name} · ${qty} ${weightProduct.base_unit_name} savatga qo'shildi`);
            closeWeight();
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
          initialMode={aiCheckoutHint?.mode}
          initialDueDate={aiCheckoutHint?.dueDate ?? undefined}
          initialGiven={aiCheckoutHint?.given}
          onCustomer={setCustomer}
          onClose={() => {
            setCheckout(false);
            setAiCheckoutHint(null);
          }}
          onDone={(sale) => {
            setCheckout(false);
            setShowCart(false);
            finishActiveTab("yakunlandi");
            setLastSale(sale);
            onDataChanged();
            const pCfg = getPrinterConfig();
            if (pCfg.autoPrint) {
              // Avtomatik chek: qo'shimcha chek oynasini so'ramasdan darhol printerga yuboradi
              (async () => {
                try {
                  const debt = sale.debt_amount > 0 ? await db.debts.filter((d) => d.sale_uuid === sale.client_uuid).first() : null;
                  const mode = await printSaleReceipt(sale, debt ?? null);
                  toast(mode === "silent" ? "Chek darhol printerdan chiqarildi!" : "Chek chop etishga yuborildi");
                } catch (e) {
                  toast(e instanceof Error ? e.message : "Chek chiqarishda xato", true);
                  setReceipt(sale);
                }
              })();
            } else {
              setReceipt(sale);
            }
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
            finishActiveTab("smetaga saqlandi");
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
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Masalan: Buyurtma izohi" className={inputCls} />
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
  initialMode?: PayMode;
  initialDueDate?: string;
  initialGiven?: number;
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

function Checkout({ user, lines, total, cost, needed, customers, customer, initialMode, initialDueDate, initialGiven, onCustomer, onClose, onDone }: CheckoutProps) {
  const [mode, setMode] = useState<PayMode>(initialMode || "CASH");
  const [discount, setDiscount] = useState("");
  const [percent, setPercent] = useState(false);
  const [given, setGiven] = useState(initialGiven ? String(initialGiven) : "");
  const [cardPart, setCardPart] = useState("");
  const [downPayment, setDownPayment] = useState("");
  const [downMethod, setDownMethod] = useState<"CASH" | "CARD">("CASH");
  const [dueDate, setDueDate] = useState(initialDueDate || addDays(7));
  const [search, setSearch] = useState("");
  const [address, setAddress] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("+998");
  const { busy, run } = useBusy();
  const saved = useRef(false);

  const rawDiscount = percent ? (total * parseNum(discount)) / 100 : parseNum(discount);
  const discountSum = round2(Math.min(total, Math.max(0, rawDiscount)));
  const net = round2(total - discountSum);
  const down = mode === "NASIYA" ? Math.max(0, round2(parseNum(downPayment))) : 0;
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
    else if (down >= net) problem = "To'liq to'layotgan bo'lsa Naqd yoki Karta rejimini tanlang";
    else if (cash < 0 || card < 0 || debt <= 0) problem = "Hozir to'langan summa jamidan kichik bo'lsin";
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
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <NumInput value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
              <Chip active={!percent} onClick={() => setPercent(false)}>
                so&apos;m
              </Chip>
              <Chip active={percent} onClick={() => setPercent(true)}>
                %
              </Chip>
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {[5, 10, 15].map((pct) => (
                <Chip
                  key={pct}
                  active={percent && discount === String(pct)}
                  onClick={() => {
                    setPercent(true);
                    setDiscount(String(pct));
                  }}
                >
                  {pct}%
                </Chip>
              ))}
              {discount && (
                <Chip active={false} onClick={() => setDiscount("")}>
                  Tozalash
                </Chip>
              )}
            </div>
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
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3 items-end">
            <Field label="Mijoz berdi (ixtiyoriy)">
              <NumInput value={given} onChange={(e) => setGiven(e.target.value)} placeholder={String(net)} />
            </Field>
            <div className="pb-2 text-sm">
              Qaytim: <b className="text-emerald-700 text-base tabular-nums">{formatUZS(Math.max(0, change))}</b>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Chip active={!given || parseNum(given) === net} onClick={() => setGiven(String(net))}>
              Aniq
            </Chip>
            {[10000, 20000, 50000, 100000, 200000].filter((b) => b >= net).slice(0, 4).map((bill) => (
              <Chip key={bill} active={parseNum(given) === bill} onClick={() => setGiven(String(bill))}>
                {(bill / 1000).toLocaleString("ru-RU")} ming
              </Chip>
            ))}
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
        <div className="space-y-3.5">
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2.5">
            <Field label="Hozir bergan puli (bo'sh yoki 0 = hammasi nasiya)">
              <NumInput value={downPayment} onChange={(e) => setDownPayment(e.target.value)} placeholder="0" className="!text-lg !font-bold !bg-white" />
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                <Chip active={down === 0} onClick={() => setDownPayment("")}>0 (Hammasi nasiya)</Chip>
                {[25, 50].map((p) => (
                  <Chip key={p} active={down === Math.round((net * p) / 100)} onClick={() => setDownPayment(String(Math.round((net * p) / 100)))}>
                    {p}%
                  </Chip>
                ))}
              </div>
              {down > 0 && (
                <div className="flex gap-1.5">
                  <Chip active={downMethod === "CASH"} onClick={() => setDownMethod("CASH")}>Naqd</Chip>
                  <Chip active={downMethod === "CARD"} onClick={() => setDownMethod("CARD")}>Karta</Chip>
                </div>
              )}
            </div>
          </div>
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

function QuickAddBarcodeSheet({
  initialInput,
  categories,
  onClose,
  onSaved,
}: {
  initialInput: string;
  categories: LocalCategory[];
  onClose: () => void;
  onSaved: (product: LocalProduct) => void;
}) {
  const looksLikeBarcode = /^[0-9]{6,}$/.test(initialInput.trim());
  const [barcode, setBarcode] = useState(looksLikeBarcode ? initialInput.trim() : "");
  const [name, setName] = useState(looksLikeBarcode ? "" : initialInput.trim());
  const [sellPrice, setSellPrice] = useState("");
  const [costPrice, setCostPrice] = useState("");
  const [stockQty, setStockQty] = useState("10");
  const [unit, setUnit] = useState("dona");
  const [categoryId, setCategoryId] = useState<string>("");
  const [imageUrl, setImageUrl] = useState("");
  const [lookupStatus, setLookupStatus] = useState<"idle" | "loading" | "found" | "miss">(
    looksLikeBarcode ? "loading" : "idle"
  );
  const [lookupSource, setLookupSource] = useState("");
  const [webSearch, setWebSearch] = useState(false);
  const [aiHint, setAiHint] = useState<{ text: string; url?: string } | null>(null);
  const [scanningCode, setScanningCode] = useState(false);
  const photoRef = useRef<HTMLInputElement | null>(null);
  const aiEnabled = getShopMeta()?.ai_enabled !== false && navigator.onLine;
  const [units, setUnits] = useState<LocalUnit[]>([]);
  const { busy, run } = useBusy();
  const priceRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    db.units.toArray().then((u) => {
      setUnits(u);
      if (u.length && !u.some((x) => x.short_name === unit)) {
        setUnit(u[0].short_name);
      }
    });
  }, []);

  const runCatalogLookup = (rawCode: string) => {
    const clean = normalizeBarcode(rawCode);
    if (!clean) return;
    setBarcode(clean);
    setAiHint(null);
    setLookupStatus("loading");
    lookupCatalog(clean)
      .then((res) => {
        if (res.found && res.name) {
          setName(res.name);
          if (res.image_url) setImageUrl(res.image_url);
          if (res.unit_short) setUnit(res.unit_short);
          if (res.category_id) setCategoryId(String(res.category_id));
          setLookupSource(res.source || "");
          setLookupStatus("found");
          setTimeout(() => priceRef.current?.focus(), 100);
        } else {
          setLookupStatus("miss");
          setTimeout(() => nameRef.current?.focus(), 100);
        }
      })
      .catch(() => {
        setLookupStatus("miss");
        setTimeout(() => nameRef.current?.focus(), 100);
      });
  };

  useEffect(() => {
    if (!looksLikeBarcode) {
      setTimeout(() => (name ? priceRef.current?.focus() : nameRef.current?.focus()), 120);
      return;
    }
    let cancelled = false;
    setLookupStatus("loading");
    lookupCatalog(initialInput)
      .then((res) => {
        if (cancelled) return;
        if (res.found && res.name) {
          setName(res.name);
          if (res.image_url) setImageUrl(res.image_url);
          if (res.unit_short) setUnit(res.unit_short);
          if (res.category_id) setCategoryId(String(res.category_id));
          setLookupSource(res.source || "");
          setLookupStatus("found");
          setTimeout(() => priceRef.current?.focus(), 100);
        } else {
          setLookupStatus("miss");
          setTimeout(() => nameRef.current?.focus(), 100);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLookupStatus("miss");
        setTimeout(() => nameRef.current?.focus(), 100);
      });
    return () => {
      cancelled = true;
    };
  }, [initialInput, looksLikeBarcode]);

  useEffect(() => {
    if (!aiEnabled) return;
    api<{ enabled: boolean; web_search: boolean }>("/ai/status/")
      .then((s) => setWebSearch(Boolean(s.enabled && s.web_search)))
      .catch(() => undefined);
  }, [aiEnabled]);

  /** Qadoq yozuvidan nomini, birligini va (bo'lsa) shtrix-kodini AI bilan o'qiydi. */
  const readPackage = (file: File | undefined) => {
    if (!file) return;
    run(async () => {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api<{ name: string; category_id: number | null; unit_short: string; barcode?: string }>("/ai/identify-product/", "POST", fd);
      if (!res.name) throw new Error("Qadoqdagi yozuv o'qilmadi. Yaqinroqdan oling yoki nomini yozing");
      setName(res.name);
      if (!barcode.trim() && res.barcode) setBarcode(normalizeBarcode(res.barcode));
      if (res.category_id) setCategoryId(String(res.category_id));
      if (res.unit_short) setUnit(res.unit_short);
      setAiHint({ text: "AI qadoqdan o'qidi. Nomini tekshirib, sotish narxini yozing." });
      setTimeout(() => priceRef.current?.focus(), 100);
    });
  };

  const searchWeb = () => {
    const clean = normalizeBarcode(barcode);
    if (!clean) {
      toast("Avval shtrix-kodni skanerlang yoki kiriting", true);
      return;
    }
    run(async () => {
      const res = await api<{ found: boolean; name?: string; source_url?: string; source_title?: string }>("/ai/find-barcode/", "POST", { code: clean });
      if (!res.found || !res.name) {
        setAiHint({ text: "Internetda ham topilmadi. Qadoqni rasmga oling yoki nomini yozing." });
        return;
      }
      setName(res.name);
      setAiHint({ text: `AI internetdan topdi (${res.source_title || "manba"}). Qadoqdagi nom bilan solishtiring.`, url: res.source_url });
      setTimeout(() => priceRef.current?.focus(), 100);
    });
  };

  const save = (e?: React.FormEvent) => {
    e?.preventDefault();
    run(async () => {
      const cleanName = name.trim();
      const cleanBarcode = normalizeBarcode(barcode);
      const sell = round2(parseNum(sellPrice));
      const cost = costPrice.trim() ? round2(parseNum(costPrice)) : 0;
      const qty = Math.max(1, round3(parseNum(stockQty) || 1));
      if (!cleanName) throw new Error("Mahsulot nomini kiriting");
      if (sell <= 0) throw new Error("Sotish narxini kiriting");
      if (looksMisread(cleanBarcode) && !(await confirmAsk(...misreadWarning(cleanBarcode)))) return;
      if (cleanBarcode && findByCode(await db.products.toArray(), cleanBarcode)) {
        throw new Error("Bu shtrix-kodli mahsulot omborda allaqachon bor");
      }
      const matchedUnit = units.find((u) => u.short_name.toLowerCase() === unit.toLowerCase()) ?? units[0];
      const finalUnit = matchedUnit?.short_name || unit || "dona";
      const uuid = makeUuid();
      const row: LocalProduct = {
        client_uuid: uuid,
        name: cleanName,
        barcode: cleanBarcode,
        category_id: categoryId ? Number(categoryId) : null,
        base_unit_id: matchedUnit?.id,
        base_unit_name: finalUnit,
        price_currency: "UZS",
        cost_price: cost,
        sell_price: sell,
        wholesale_price: null,
        cost_price_usd: null,
        sell_price_usd: null,
        wholesale_price_usd: null,
        stock_qty: qty,
        min_stock: 0,
        warehouse_location: "",
        expiry_date: null,
        is_quick_item: false,
        attributes_note: "",
        image_url: imageUrl.trim(),
        conversions: [],
        updated_at: new Date().toISOString(),
      };
      await db.transaction("rw", [db.products, db.sync_queue], async () => {
        await db.products.add(row);
        await enqueueOp(uuid, "product_upsert", {
          name: row.name,
          barcode: row.barcode,
          category_id: row.category_id,
          base_unit_id: matchedUnit?.id,
          base_unit_uuid: matchedUnit?.client_uuid,
          price_currency: "UZS",
          cost_price: cost,
          sell_price: sell,
          wholesale_price: null,
          initial_stock_qty: qty,
          min_stock: 0,
          warehouse_location: "",
          image_url: row.image_url,
        });
      });
      onSaved(row);
    });
  };

  return (
    <Sheet title="Tezkor qo'shish va sotish" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {/* Doim ko'rinadigan Tezkor Skaner + AI Rasm/Internet paneli */}
        <input
          ref={photoRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            readPackage(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Btn small tone="gray" className="!bg-slate-900 !text-white hover:!bg-slate-800" disabled={busy} onClick={() => setScanningCode(true)}>
            <ScanLine className="w-3.5 h-3.5" /> Shtrix-kod skaner
          </Btn>
          {aiEnabled && (
            <Btn small tone="gray" className="!bg-brand-50 !text-brand-800 hover:!bg-brand-100 border border-brand-200" disabled={busy} onClick={() => photoRef.current?.click()}>
              <Camera className="w-3.5 h-3.5 text-brand-600" /> {busy ? "AI o'qiyapti..." : "AI qadoqdan o'qish"}
            </Btn>
          )}
          {aiEnabled && webSearch && barcode.trim().length >= 6 && (
            <Btn small tone="gray" disabled={busy} onClick={searchWeb}>
              <Globe className="w-3.5 h-3.5 text-blue-600" /> AI Internetdan topish
            </Btn>
          )}
        </div>

        {lookupStatus === "loading" && (
          <div className="p-3 rounded-2xl bg-brand-50 text-brand-800 text-xs font-semibold flex items-center gap-2">
            <Sparkles className="w-4 h-4 animate-pulse shrink-0" />
            Shtrix-kod (#{barcode}) 134 000+ bazadan qidirilmoqda...
          </div>
        )}
        {lookupStatus === "found" && (
          <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-3">
            {imageUrl ? (
              <img src={imageUrl} alt={name} className="w-12 h-12 rounded-xl object-cover border border-emerald-200 bg-white shrink-0" />
            ) : (
              <Avatar name={name || "T"} className="w-12 h-12" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-bold text-emerald-800">{sourceLabel(lookupSource)}</div>
              <div className="text-[11px] text-emerald-700 mt-0.5">Faqat sotish narxini yozib &laquo;Saqlash&raquo; ni bosing.</div>
            </div>
          </div>
        )}
        {lookupStatus === "miss" && (
          <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
            Bu shtrix-kod bazada yangi. Yuqoridagi <b>AI qadoqdan o&apos;qish</b> ni bosing yoki nomini yozing — keyingi safar 1 soniyada chiqadi!
          </div>
        )}
        {aiHint && (
          <div role="status" className="p-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-950">
            {aiHint.text}
            {aiHint.url && /^https?:/.test(aiHint.url) && (
              <a href={aiHint.url} target="_blank" rel="noreferrer" className="ml-1 underline">
                Manbani ochish
              </a>
            )}
          </div>
        )}

        <Field label="Mahsulot nomi">
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Masalan: Pepsi 1.5 L"
            className={inputCls}
          />
        </Field>

        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Sotish narxi (so'm) *">
            <input
              ref={priceRef}
              type="text"
              inputMode="decimal"
              value={sellPrice}
              onChange={(e) => setSellPrice(e.target.value)}
              placeholder="12 000"
              className={`${inputCls} !text-lg !font-extrabold !text-brand-800`}
            />
          </Field>
          <Field label="Kelish narxi (ixtiyoriy)">
            <NumInput value={costPrice} onChange={(e) => setCostPrice(e.target.value)} placeholder="9 500" />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Javondagi qoldiq">
            <NumInput value={stockQty} onChange={(e) => setStockQty(e.target.value)} placeholder="10" />
          </Field>
          <Field label="Birlik">
            <select value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
              {(units.length ? units : [{ client_uuid: "d", name: "Dona", short_name: "dona" } as LocalUnit]).map((u) => (
                <option key={u.client_uuid} value={u.short_name}>
                  {u.name} ({u.short_name})
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-500 mr-1">Qoldiq:</span>
          {["1", "5", "10", "20", "50"].map((q) => (
            <Chip key={q} active={stockQty === q} onClick={() => setStockQty(q)}>
              {q} {unit}
            </Chip>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <Field label="Shtrix-kod">
            <div className="flex gap-1">
              <input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="47800..." className={`${inputCls} font-mono text-xs`} />
              <button
                type="button"
                aria-label="Bazadan qidirish"
                title="Shtrix-kodni bazadan topish"
                disabled={busy || !barcode.trim()}
                onClick={() => runCatalogLookup(barcode)}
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
                  setBarcode(code);
                  toast(`Shtrix-kod yaratildi: ${code}`);
                }}
                className="px-2.5 rounded-xl bg-emerald-600 text-white"
              >
                <Sparkles className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Skanerlash"
                title="Kamera bilan shtrix-kod skanerlash"
                onClick={() => setScanningCode(true)}
                className="px-2.5 rounded-xl bg-slate-900 text-white"
              >
                <ScanLine className="w-4 h-4" />
              </button>
            </div>
          </Field>
          <Field label="Kategoriya">
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputCls}>
              <option value="">Tanlanmagan</option>
              {categories.map((c) => (
                <option key={c.client_uuid} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Btn type="submit" disabled={busy}>
          {busy ? "Saqlanmoqda..." : "Saqlash va savatga qo'shish →"}
        </Btn>
      </form>
      {scanningCode && (
        <Scanner
          onClose={() => setScanningCode(false)}
          onCode={(code) => {
            setScanningCode(false);
            runCatalogLookup(code);
          }}
        />
      )}
    </Sheet>
  );
}
