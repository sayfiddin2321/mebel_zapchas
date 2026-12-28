import { useEffect, useState } from "react";
import {
  TrendingUp,
  Wallet,
  AlertTriangle,
  Banknote,
  ShoppingCart,
  PackagePlus,
  ReceiptText,
  Clock,
  MessageSquare,
} from "lucide-react";
import { db, type LocalSale } from "../lib/db";
import { can, getShopMeta, type AuthUser } from "../lib/sync";
import { formatUZS, localDate } from "../lib/util";
import { useGsapStagger } from "../lib/motion";
import { PAYMENT_LABELS } from "./SalesScreen";

interface Props {
  user: AuthUser;
  onOpenSales: () => void;
  onTabChange: (tab: "dashboard" | "pos" | "inventory" | "nasiya" | "more") => void;
  refreshTick: number;
}

export default function DashboardScreen({ user, onOpenSales, onTabChange, refreshTick }: Props) {
  const [stats, setStats] = useState({
    todaySales: 0,
    todayCash: 0,
    activeDebt: 0,
    lowStock: 0,
    smsBalance: 0,
  });
  const [recentSales, setRecentSales] = useState<LocalSale[]>([]);
  const containerRef = useGsapStagger([]);

  useEffect(() => {
    async function load() {
      const today = localDate();
      const [sales, debts, products] = await Promise.all([
        db.sales.toArray(),
        db.debts.toArray(),
        db.products.toArray(),
      ]);

      const todaySalesList = sales.filter((s) => localDate(s.sold_at) === today);
      const todaySales = todaySalesList.reduce((a, s) => a + s.total_amount - s.discount_amount - s.returned_amount, 0);
      const todayCash = todaySalesList.reduce((a, s) => a + s.paid_amount, 0);
      const activeDebt = debts
        .filter((d) => ["OPEN", "PARTIAL", "OVERDUE"].includes(d.status))
        .reduce((a, d) => a + d.remaining_amount, 0);
      const lowStock = products.filter((p) => p.stock_qty <= p.min_stock).length;

      const smsBalance = getShopMeta()?.sms_balance ?? 0;

      setStats({ todaySales, todayCash, activeDebt, lowStock, smsBalance });
      setRecentSales(
        [...sales]
          .sort((a, b) => (b.sold_at || "").localeCompare(a.sold_at || ""))
          .slice(0, 5)
      );
    }
    load();
  }, [refreshTick]);

  return (
    <div ref={containerRef} className="p-4 space-y-5 pb-28">
      {/* Hero Summary Card */}
      <div className="gsap-item rounded-3xl bg-slate-950 text-white p-5 shadow-lg relative overflow-hidden">
        <div className="absolute -right-8 -top-8 w-36 h-36 rounded-full bg-blue-600/20 blur-2xl pointer-events-none" />
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Bugungi umumiy savdo</span>
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/10 text-slate-200">
            <MessageSquare className="w-3 h-3 text-emerald-400" /> SMS: {stats.smsBalance}
          </span>
        </div>
        <div className="text-3xl font-bold tracking-tight mt-2">{formatUZS(stats.todaySales)}</div>
        <div className="grid grid-cols-2 gap-3 mt-4 pt-4 border-t border-white/10">
          <div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Banknote className="w-3.5 h-3.5 text-emerald-400" /> Naqd / Karta tushum
            </div>
            <div className="text-sm font-semibold mt-0.5 text-emerald-300">{formatUZS(stats.todayCash)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Wallet className="w-3.5 h-3.5 text-amber-400" /> Jami faol nasiya
            </div>
            <div className="text-sm font-semibold mt-0.5 text-amber-300">{formatUZS(stats.activeDebt)}</div>
          </div>
        </div>
      </div>

      {/* Low Stock Alert */}
      {stats.lowStock > 0 && (
        <button
          onClick={() => onTabChange("inventory")}
          className="gsap-item w-full text-left p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-amber-950">Kam qolgan mahsulotlar</div>
              <div className="text-xs text-amber-700">{stats.lowStock} xil tovar minimal qoldiqdan past</div>
            </div>
          </div>
          <span className="text-xs font-semibold text-amber-800">Ko&apos;rish →</span>
        </button>
      )}

      {/* Quick Actions */}
      <div className="gsap-item">
        <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2.5 px-1">
          Tezkor amallar
        </h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            disabled={!can(user, "can_sell")}
            onClick={() => onTabChange("pos")}
            className="p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm active:scale-95 disabled:opacity-40 transition flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div className="text-left">
              <div className="text-sm font-bold text-slate-900">Yangi savdo</div>
              <div className="text-[11px] text-slate-500">Naqd / Nasiya</div>
            </div>
          </button>

          <button
            onClick={() => onTabChange("inventory")}
            className="p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm active:scale-95 disabled:opacity-40 transition flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <PackagePlus className="w-5 h-5" />
            </div>
            <div className="text-left">
              <div className="text-sm font-bold text-slate-900">Ombor / Kirim</div>
              <div className="text-[11px] text-slate-500">Qoldiq va joyi</div>
            </div>
          </button>

          <button
            disabled={!can(user, "can_manage_nasiya")}
            onClick={() => onTabChange("nasiya")}
            className="p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm active:scale-95 disabled:opacity-40 transition flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <ReceiptText className="w-5 h-5" />
            </div>
            <div className="text-left">
              <div className="text-sm font-bold text-slate-900">Nasiyalar</div>
              <div className="text-[11px] text-slate-500">5-SMS eslatma</div>
            </div>
          </button>

          <button
            onClick={() => onTabChange("more")}
            className="p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm active:scale-95 disabled:opacity-40 transition flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="text-left">
              <div className="text-sm font-bold text-slate-900">Keldi-Ketdi</div>
              <div className="text-[11px] text-slate-500">Davomat &amp; Oylik</div>
            </div>
          </button>
        </div>
      </div>

      {/* Recent Sales */}
      <div className="gsap-item">
        <div className="flex items-center justify-between mb-2.5 px-1">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Oxirgi savdolar</h2>
          <button type="button" onClick={onOpenSales} className="text-xs font-semibold text-blue-600 inline-flex items-center gap-1">
            <TrendingUp className="w-4 h-4" /> Hammasi
          </button>
        </div>
        {recentSales.length === 0 ? (
          <div className="bg-white rounded-2xl p-6 text-center text-sm text-slate-400 border border-slate-200/70">
            Hali savdo amalga oshirilmagan
          </div>
        ) : (
          <div className="space-y-2">
            {recentSales.map((s) => (
              <div
                key={s.client_uuid}
                className="bg-white rounded-2xl p-3.5 border border-slate-200/70 flex items-center justify-between"
              >
                <div className="min-w-0 pr-3">
                  <div className="text-sm font-semibold text-slate-900 truncate">{s.customer_name}</div>
                  <div className="text-[11px] text-slate-500 truncate">{s.items.map((i) => i.name).join(", ")}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-bold text-slate-900">{formatUZS(s.total_amount - s.discount_amount)}</div>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                      s.debt_amount > 0
                        ? "bg-amber-50 text-amber-700"
                        : "bg-emerald-50 text-emerald-700"
                    }`}
                  >
                    {s.is_returned ? "Qaytarilgan" : PAYMENT_LABELS[s.payment_type]}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
