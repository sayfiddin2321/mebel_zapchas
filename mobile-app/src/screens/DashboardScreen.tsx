import { useEffect, useState } from "react";
import { AlertTriangle, Banknote, BarChart3, CalendarClock, ChevronRight, Clock, CreditCard, FileText, HandCoins, PackagePlus, Plus, ShoppingCart, Sparkles, Users, Wallet } from "lucide-react";
import { api } from "../lib/api";
import { db, type LocalSale } from "../lib/db";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { addDays, formatUZS, localDate, localTime } from "../lib/util";
import { useGsapStagger } from "../lib/motion";
import { Avatar, Btn, cardCls, Empty, useBusy } from "../components/ui";
import { PAYMENT_LABELS } from "./SalesScreen";
import type { Page } from "../App";

interface Props {
  user: AuthUser;
  onOpen: (page: Page) => void;
  onTabChange: (tab: "dashboard" | "pos" | "inventory" | "nasiya" | "more") => void;
  refreshTick: number;
}

const WEEKDAYS = ["Ya", "Du", "Se", "Ch", "Pa", "Ju", "Sh"];
const net = (s: LocalSale) => s.total_amount - s.discount_amount - s.returned_amount;

export default function DashboardScreen({ user, onOpen, onTabChange, refreshTick }: Props) {
  const [data, setData] = useState({ today: 0, count: 0, cash: 0, card: 0, credit: 0, activeDebt: 0, dueDebts: 0, lowStock: 0, expiring: 0 });
  const [week, setWeek] = useState<Array<{ date: string; total: number }>>([]);
  const [recent, setRecent] = useState<LocalSale[]>([]);
  const [aiInsights, setAiInsights] = useState<{ bullets: string[]; engine: string } | null>(null);
  const { busy: aiBusy, run: runAi } = useBusy();
  const ref = useGsapStagger([]);

  useEffect(() => {
    (async () => {
      const today = localDate();
      const [sales, debts, products] = await Promise.all([
        db.sales.orderBy("sold_at").reverse().toArray(),
        db.debts.toArray(),
        db.products.toArray(),
      ]);
      const days = Array.from({ length: 7 }, (_, i) => addDays(i - 6));
      const totals = new Map(days.map((d) => [d, 0]));
      for (const s of sales) {
        const day = localDate(s.sold_at);
        if (totals.has(day)) totals.set(day, totals.get(day)! + net(s));
      }
      const mine = sales.filter((s) => localDate(s.sold_at) === today && !s.is_returned);
      const open = debts.filter((d) => ["OPEN", "PARTIAL", "OVERDUE"].includes(d.status));
      const sum = (rows: LocalSale[], pick: (s: LocalSale) => number) => rows.reduce((a, s) => a + pick(s), 0);
      setWeek(days.map((date) => ({ date, total: totals.get(date)! })));
      setRecent(sales.slice(0, 6));
      setData({
        today: totals.get(today)!,
        count: mine.length,
        cash: sum(mine, (s) => s.paid_cash),
        card: sum(mine, (s) => s.paid_card),
        credit: sum(mine, (s) => s.debt_amount),
        activeDebt: open.reduce((a, d) => a + d.remaining_amount, 0),
        dueDebts: open.filter((d) => d.due_date <= today).length,
        lowStock: products.filter((p) => p.stock_qty <= p.min_stock).length,
        expiring: products.filter((p) => p.expiry_date && p.expiry_date <= addDays(7) && p.stock_qty > 0).length,
      });
    })();
  }, [refreshTick]);

  const max = Math.max(1, ...week.map((d) => d.total));
  const seesDebts = can(user, "can_manage_nasiya");
  const meta = getShopMeta();
  const usdRate = Number(meta?.usd_rate || 0);
  const aiEnabled = meta?.ai_enabled !== false;
  const loadAiInsights = () =>
    runAi(async () => {
      const res = await api<{ bullets: string[]; engine: string }>("/ai/insights/");
      setAiInsights(res);
    });
  const actions = [
    { label: "Smeta / Bron", icon: FileText, tone: "bg-indigo-100 text-indigo-800", run: () => onOpen("quotes"), show: can(user, "can_sell") },
    { label: "Kirim", icon: PackagePlus, tone: "bg-sky-100 text-sky-800", run: () => onTabChange("inventory"), show: can(user, "can_stock_in") },
    { label: "Nasiya", icon: HandCoins, tone: "bg-amber-100 text-amber-800", run: () => onTabChange("nasiya"), show: seesDebts },
    { label: "Xarajat", icon: Banknote, tone: "bg-rose-100 text-rose-800", run: () => onOpen("cash"), show: can(user, "can_manage_expenses") },
    { label: "Xodimlar", icon: Users, tone: "bg-violet-100 text-violet-800", run: () => onOpen("staff"), show: user.role === "SHOP_OWNER" },
    { label: "Hisobot", icon: BarChart3, tone: "bg-teal-100 text-teal-800", run: () => onOpen("reports"), show: can(user, "can_view_reports") },
  ]
    .filter((a) => a.show)
    .slice(0, 4);

  const alert = (icon: typeof Wallet, tone: string, title: string, text: string, run: () => void) => {
    const Icon = icon;
    return (
      <button type="button" onClick={run} className={`gsap-item w-full text-left p-3.5 rounded-2xl flex items-center gap-3 ${tone}`}>
        <Icon className="w-6 h-6 shrink-0" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block text-xs opacity-80">{text}</span>
        </span>
        <ChevronRight className="w-5 h-5 opacity-60" />
      </button>
    );
  };

  return (
    <div ref={ref} className="p-4 pt-1 pb-32 lg:pb-8 grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px] items-start">
      <div className="space-y-4 min-w-0">
        <section className="gsap-item hero p-5 lg:p-7">
          <div className="flex justify-between items-center text-xs text-brand-100 gap-2">
            <span>{user.role === "EMPLOYEE" && !can(user, "can_view_reports") ? "Mening bugungi savdom" : "Bugungi savdo"}</span>
            <span className="flex items-center gap-2">
              {usdRate > 0 && meta?.shop_type !== "MARKET" && (
                <button
                  type="button"
                  onClick={() => user.role === "SHOP_OWNER" && onOpen("settings")}
                  className="px-2 py-0.5 rounded-full bg-white/15 text-white font-semibold"
                >
                  1$ = {Math.round(usdRate).toLocaleString("ru-RU")}
                </button>
              )}
              <span>{data.count} ta chek</span>
            </span>
          </div>
          <div className="text-[34px] leading-tight lg:text-5xl font-bold tracking-tight mt-1">{formatUZS(data.today)}</div>
          <div className="grid grid-cols-3 gap-2 mt-5">
            {([["Naqd", data.cash, Banknote], ["Karta", data.card, CreditCard], ["Nasiya", data.credit, HandCoins]] as const).map(([label, value, Icon]) => (
              <div key={label} className="rounded-2xl bg-white/10 p-3 min-w-0">
                <div className="flex items-center gap-1.5 text-xs text-brand-100">
                  <Icon className="w-4 h-4" /> {label}
                </div>
                <div className="text-sm font-bold mt-1 truncate">{Math.round(value).toLocaleString("ru-RU")}</div>
              </div>
            ))}
          </div>
        </section>

        {can(user, "can_sell") && (
          <Btn className="gsap-item !py-4 !text-base" onClick={() => onTabChange("pos")}>
            <Plus className="w-5 h-5" /> Yangi savdo
          </Btn>
        )}

        {actions.length > 0 && (
          <div className="gsap-item grid grid-flow-col auto-cols-fr gap-2">
            {actions.map(({ label, icon: Icon, tone, run }) => (
              <button key={label} type="button" onClick={run} className="bg-white rounded-2xl shadow-sm py-3.5 flex flex-col items-center gap-2 text-xs font-semibold active:scale-95 transition">
                <span className={`w-11 h-11 rounded-2xl flex items-center justify-center ${tone}`}>
                  <Icon className="w-5 h-5" />
                </span>
                {label}
              </button>
            ))}
          </div>
        )}

        {seesDebts && data.dueDebts > 0 && alert(CalendarClock, "bg-rose-50 text-rose-900", `${data.dueDebts} ta nasiya muddati keldi`, "Bugun yoki undan oldin qaytarilishi kerak edi", () => onTabChange("nasiya"))}
        {data.expiring > 0 && alert(Clock, "bg-orange-50 text-orange-950", `${data.expiring} ta tovar muddati yaqin`, "7 kun ichida yaroqlilik muddati tugaydi", () => onTabChange("inventory"))}
        {data.lowStock > 0 && alert(AlertTriangle, "bg-amber-50 text-amber-900", `${data.lowStock} xil tovar tugayapti`, "Minimal qoldiqqa tushgan", () => onTabChange("inventory"))}
        {seesDebts && data.activeDebt > 0 && alert(Wallet, "bg-white shadow-sm text-slate-900", formatUZS(data.activeDebt), "Mijozlardagi jami nasiya", () => onTabChange("nasiya"))}

        {aiEnabled && (
          <section className={`gsap-item ${cardCls} border border-brand-200/80 bg-gradient-to-br from-white to-brand-50/40 space-y-2.5`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-brand-600 text-white flex items-center justify-center">
                  <Sparkles className="w-4 h-4" />
                </span>
                <div>
                  <div className="text-sm font-bold text-slate-900">AI Biznes Maslahatchi</div>
                  <div className="text-[11px] text-slate-500">Bugungi aniq tahlil va tavsiyalar</div>
                </div>
              </div>
              <Btn small disabled={aiBusy} onClick={loadAiInsights}>
                {aiBusy ? "Tahlil..." : aiInsights ? "Yangilash" : "Tahlil olish"}
              </Btn>
            </div>
            {aiInsights && (
              <ul className="space-y-1.5 pt-1 text-xs text-slate-700 leading-relaxed">
                {aiInsights.bullets.map((b, i) => (
                  <li key={i} className="flex items-start gap-2 bg-white/90 rounded-xl px-3 py-2 border border-slate-100">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-600 mt-1.5 shrink-0" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section className={`gsap-item ${cardCls}`}>
          <h2 className="text-sm font-bold mb-4">Oxirgi 7 kun</h2>
          <div className="flex items-end gap-2 h-32" role="img" aria-label="Oxirgi 7 kunlik savdo">
            {week.map((d) => (
              <div key={d.date} title={`${d.date}: ${formatUZS(d.total)}`} className="flex-1 h-full flex flex-col items-center justify-end gap-2">
                <div
                  className={`w-full max-w-10 rounded-lg ${d.date === localDate() ? "bg-brand-600" : "bg-brand-200"}`}
                  style={{ height: `${Math.max(4, (Math.max(0, d.total) / max) * 100)}%` }}
                />
                <span className="text-xs text-slate-500">{WEEKDAYS[new Date(`${d.date}T12:00`).getDay()]}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="gsap-item min-w-0">
        <div className="flex items-center justify-between mb-2.5 px-1">
          <h2 className="text-base font-bold">Oxirgi savdolar</h2>
          <button type="button" onClick={() => onOpen("sales")} className="text-xs font-semibold text-brand-700">
            Hammasi
          </button>
        </div>
        {recent.length === 0 ? (
          <Empty>
            <ShoppingCart className="w-8 h-8 mx-auto mb-2 text-slate-300" />
            Bugun birinchi savdoni qiling
          </Empty>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm divide-y divide-slate-100">
            {recent.map((s) => (
              <button key={s.client_uuid} type="button" onClick={() => onOpen("sales")} className="w-full text-left p-3.5 flex items-center gap-3">
                <Avatar name={s.customer_phone ? s.customer_name : s.items[0]?.name ?? "?"} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold truncate">{s.customer_phone ? s.customer_name : s.items.map((i) => i.name).join(", ")}</span>
                  <span className="block text-xs text-slate-500">
                    {localDate(s.sold_at) === localDate() ? localTime(s.sold_at) : localDate(s.sold_at)} · {s.is_returned ? "Qaytarilgan" : PAYMENT_LABELS[s.payment_type]}
                  </span>
                </span>
                <span className="text-right shrink-0">
                  <b className={`block text-sm ${s.is_returned ? "line-through text-slate-400" : ""}`}>{formatUZS(s.total_amount - s.discount_amount)}</b>
                  {s.debt_amount > 0 && !s.is_returned && <span className="text-xs text-amber-700">qarz {formatUZS(s.debt_amount)}</span>}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
