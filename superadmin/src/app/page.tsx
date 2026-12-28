"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch, formatUZS } from "@/lib/api";
import { Store, Users, TrendingUp, MessageSquare, RefreshCw } from "lucide-react";

interface OverviewData {
  total_shops: number;
  active_shops: number;
  blocked_shops: number;
  total_users: number;
  total_sales_amount: number;
  total_subscription_revenue: number;
  sms_stats: { sent: number; pending: number; failed: number };
  shops: Array<{
    id: number;
    name: string;
    phone: string;
    plan_name: string;
    is_active: boolean;
    sales_total: number;
    sales_count: number;
    sms_balance: number;
    last_synced_at: string | null;
    subscription_expires_at: string | null;
  }>;
}

export default function DashboardPage() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch<OverviewData>("/shops/overview/");
      setData(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <AdminShell>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Umumiy ko&apos;rinish</h1>
          <p className="text-sm text-slate-500">
            Barcha do&apos;konlar, savdo aylanmasi va SMS holati
          </p>
        </div>
        <button
          onClick={load}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-sm font-medium text-slate-700"
        >
          <RefreshCw className="w-4 h-4" />
          Yangilash
        </button>
      </div>

      {error && (
        <div className="mb-4 p-4 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 text-sm">
          {error}
        </div>
      )}

      {loading || !data ? (
        <div className="text-slate-500 py-12 text-center">Ma&apos;lumotlar yuklanmoqda...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
            <div className="bg-white p-5 rounded-xl border border-slate-200">
              <div className="flex items-center justify-between text-slate-500 text-sm mb-2">
                <span>Do&apos;konlar</span>
                <Store className="w-4 h-4 text-blue-600" />
              </div>
              <div className="text-2xl font-bold">{data.total_shops} ta</div>
              <div className="text-xs text-slate-500 mt-1">
                Faol: <span className="text-emerald-600 font-semibold">{data.active_shops}</span> · Bloklangan:{" "}
                <span className="text-rose-600 font-semibold">{data.blocked_shops}</span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-xl border border-slate-200">
              <div className="flex items-center justify-between text-slate-500 text-sm mb-2">
                <span>Foydalanuvchilar</span>
                <Users className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="text-2xl font-bold">{data.total_users} nafar</div>
              <div className="text-xs text-slate-500 mt-1">Do&apos;kon egalari va ishchilar</div>
            </div>

            <div className="bg-white p-5 rounded-xl border border-slate-200">
              <div className="flex items-center justify-between text-slate-500 text-sm mb-2">
                <span>Obuna tushumi</span>
                <TrendingUp className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-bold">{formatUZS(data.total_subscription_revenue)}</div>
              <div className="text-xs text-slate-500 mt-1">
                Platforma savdosi: {formatUZS(data.total_sales_amount)}
              </div>
            </div>

            <div className="bg-white p-5 rounded-xl border border-slate-200">
              <div className="flex items-center justify-between text-slate-500 text-sm mb-2">
                <span>SMS statistikasi</span>
                <MessageSquare className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-bold">{data.sms_stats.sent} yuborilgan</div>
              <div className="text-xs text-slate-500 mt-1">
                Navbatda: <span className="text-amber-600 font-semibold">{data.sms_stats.pending}</span> · Xato:{" "}
                <span className="text-rose-600 font-semibold">{data.sms_stats.failed}</span>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 font-semibold text-slate-800">
              Do&apos;konlar holati va sinxronlash
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Do&apos;kon</th>
                    <th className="px-5 py-3">Tarif</th>
                    <th className="px-5 py-3">Savdo</th>
                    <th className="px-5 py-3">SMS balans</th>
                    <th className="px-5 py-3">Obuna muddati</th>
                    <th className="px-5 py-3">Oxirgi sinxronlash</th>
                    <th className="px-5 py-3">Holat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.shops.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <div className="font-semibold text-slate-900">{s.name}</div>
                        <div className="text-xs text-slate-500">{s.phone}</div>
                      </td>
                      <td className="px-5 py-3">{s.plan_name}</td>
                      <td className="px-5 py-3">
                        <div className="font-medium">{formatUZS(s.sales_total)}</div>
                        <div className="text-xs text-slate-500">{s.sales_count} ta chek</div>
                      </td>
                      <td className="px-5 py-3 font-medium">{s.sms_balance} ta</td>
                      <td className="px-5 py-3">{s.subscription_expires_at || "—"}</td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {s.last_synced_at ? new Date(s.last_synced_at).toLocaleString("uz-UZ") : "Hali yo'q"}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            s.is_active
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          {s.is_active ? "Faol" : "Bloklangan"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </AdminShell>
  );
}
