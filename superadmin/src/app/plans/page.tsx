"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch, formatUZS } from "@/lib/api";
import { Plus, CreditCard } from "lucide-react";

interface PlanItem {
  id: number;
  name: string;
  description: string;
  price_monthly: string;
  price_yearly: string;
  max_employees: number;
  monthly_sms_limit: number;
  shops_count: number;
}

interface ShopOption {
  id: number;
  name: string;
}

interface PaymentItem {
  id: number;
  shop_name: string;
  plan_name: string;
  amount: string;
  billing_period: string;
  paid_at: string;
  valid_until: string;
  note: string;
}

export default function PlansPage() {
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [shops, setShops] = useState<ShopOption[]>([]);
  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);

  const [planForm, setPlanForm] = useState({
    name: "",
    description: "",
    price_monthly: "200000",
    price_yearly: "2000000",
    max_employees: 5,
    monthly_sms_limit: 500,
  });

  const defaultValidUntil = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const [payForm, setPayForm] = useState({
    shop: "",
    plan: "",
    amount: "300000",
    billing_period: "MONTHLY",
    valid_until: defaultValidUntil,
    note: "Oylik obuna to'lovi",
  });

  async function load() {
    const [pRes, payRes, sRes] = await Promise.all([
      apiFetch<{ results: PlanItem[] }>("/shops/plans/"),
      apiFetch<{ results: PaymentItem[] }>("/shops/payments/"),
      apiFetch<{ results: ShopOption[] }>("/shops/list/"),
    ]);
    setPlans(pRes.results || []);
    setPayments(payRes.results || []);
    setShops(sRes.results || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/shops/plans/", {
        method: "POST",
        body: JSON.stringify({
          ...planForm,
          max_employees: Number(planForm.max_employees),
          monthly_sms_limit: Number(planForm.monthly_sms_limit),
        }),
      });
      setShowPlanModal(false);
      setPlanForm({ name: "", description: "", price_monthly: "200000", price_yearly: "2000000", max_employees: 5, monthly_sms_limit: 500 });
      load();
    } catch (err) {
      alert((err as Error).message);
    }
  }

  async function handleCreatePayment(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/shops/payments/", {
        method: "POST",
        body: JSON.stringify({
          shop: Number(payForm.shop),
          plan: payForm.plan ? Number(payForm.plan) : null,
          amount: payForm.amount,
          billing_period: payForm.billing_period,
          valid_until: payForm.valid_until,
          note: payForm.note,
        }),
      });
      setShowPayModal(false);
      load();
    } catch (err) {
      alert((err as Error).message);
    }
  }

  return (
    <AdminShell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Tariflar va obuna to&apos;lovlari</h1>
          <p className="text-sm text-slate-500">SaaS tarif rejalari va barcha to&apos;lovlar tarixi</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowPlanModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-sm font-semibold text-slate-800"
          >
            <Plus className="w-4 h-4" /> Yangi tarif
          </button>
          <button
            onClick={() => setShowPayModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
          >
            <CreditCard className="w-4 h-4" /> Obuna to&apos;lovi qo&apos;shish
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
        {plans.map((p) => (
          <div key={p.id} className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-lg font-bold text-slate-900">{p.name}</h2>
              <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">
                {p.shops_count} do&apos;kon
              </span>
            </div>
            <p className="text-xs text-slate-500 mb-4">{p.description}</p>
            <div className="text-2xl font-bold text-blue-600">{formatUZS(p.price_monthly)}</div>
            <div className="text-xs text-slate-500 mb-4">oyiga · yillik: {formatUZS(p.price_yearly)}</div>
            <ul className="text-sm text-slate-600 space-y-1">
              <li>• Maksimal xodimlar: <b>{p.max_employees} ta</b></li>
              <li>• Oylik SMS limiti: <b>{p.monthly_sms_limit} ta</b></li>
            </ul>
          </div>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 font-semibold text-slate-800">
          Obuna to&apos;lovlari tarixi
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Do&apos;kon</th>
                <th className="px-5 py-3">Tarif</th>
                <th className="px-5 py-3">Summa</th>
                <th className="px-5 py-3">Davr</th>
                <th className="px-5 py-3">Amal qilish muddati</th>
                <th className="px-5 py-3">Izoh</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((pay) => (
                <tr key={pay.id}>
                  <td className="px-5 py-3 font-medium">{pay.shop_name}</td>
                  <td className="px-5 py-3">{pay.plan_name}</td>
                  <td className="px-5 py-3 font-semibold text-emerald-700">{formatUZS(pay.amount)}</td>
                  <td className="px-5 py-3">{pay.billing_period === "YEARLY" ? "Yillik" : "Oylik"}</td>
                  <td className="px-5 py-3">{pay.valid_until}</td>
                  <td className="px-5 py-3 text-slate-500">{pay.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showPlanModal && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl">
            <h2 className="text-lg font-bold mb-4">Yangi tarif yaratish</h2>
            <form onSubmit={handleCreatePlan} className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-600">Tarif nomi</label>
                <input required value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="Masalan: VIP" />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Tavsif</label>
                <input value={planForm.description} onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Oylik narx (so&apos;m)</label>
                  <input required type="number" value={planForm.price_monthly} onChange={(e) => setPlanForm({ ...planForm, price_monthly: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Yillik narx (so&apos;m)</label>
                  <input required type="number" value={planForm.price_yearly} onChange={(e) => setPlanForm({ ...planForm, price_yearly: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Max xodimlar</label>
                  <input required type="number" value={planForm.max_employees} onChange={(e) => setPlanForm({ ...planForm, max_employees: Number(e.target.value) })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Oylik SMS limiti</label>
                  <input required type="number" value={planForm.monthly_sms_limit} onChange={(e) => setPlanForm({ ...planForm, monthly_sms_limit: Number(e.target.value) })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setShowPlanModal(false)} className="px-4 py-2 rounded-lg border text-sm">Bekor</button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold">Saqlash</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showPayModal && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl">
            <h2 className="text-lg font-bold mb-4">Obuna to&apos;lovini qayd etish</h2>
            <form onSubmit={handleCreatePayment} className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-600">Do&apos;kon</label>
                <select required value={payForm.shop} onChange={(e) => setPayForm({ ...payForm, shop: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                  <option value="">Do&apos;konni tanlang</option>
                  {shops.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Tarif</label>
                <select required value={payForm.plan} onChange={(e) => setPayForm({ ...payForm, plan: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                  <option value="">Tarifni tanlang</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({formatUZS(p.price_monthly)})</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Summa (so&apos;m)</label>
                  <input required type="number" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Davr</label>
                  <select value={payForm.billing_period} onChange={(e) => setPayForm({ ...payForm, billing_period: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    <option value="MONTHLY">Oylik</option>
                    <option value="YEARLY">Yillik</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Amal qilish muddati</label>
                <input required type="date" value={payForm.valid_until} onChange={(e) => setPayForm({ ...payForm, valid_until: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Izoh</label>
                <input value={payForm.note} onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setShowPayModal(false)} className="px-4 py-2 rounded-lg border text-sm">Bekor</button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold">Saqlash</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
