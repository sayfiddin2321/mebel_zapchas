"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch, formatUZS } from "@/lib/api";
import { CreditCard, Pencil, Plus, Sparkles, X } from "lucide-react";

interface PlanItem {
  id: number;
  name: string;
  description: string;
  price_monthly: string;
  price_yearly: string;
  max_employees: number;
  monthly_sms_limit: number;
  ai_enabled: boolean;
  is_active: boolean;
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
  const [editingPlan, setEditingPlan] = useState<PlanItem | null>(null);
  const [showPayModal, setShowPayModal] = useState(false);
  const [notice, setNotice] = useState("");

  const [planForm, setPlanForm] = useState({
    name: "",
    description: "",
    price_monthly: "200000",
    price_yearly: "2000000",
    max_employees: 5,
    monthly_sms_limit: 500,
    ai_enabled: true,
    is_active: true,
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
    try {
      const [pRes, payRes, sRes] = await Promise.all([
        apiFetch<{ results: PlanItem[] }>("/shops/plans/"),
        apiFetch<{ results: PaymentItem[] }>("/shops/payments/"),
        apiFetch<{ results: ShopOption[] }>("/shops/list/"),
      ]);
      setPlans(pRes.results || []);
      setPayments(payRes.results || []);
      setShops(sRes.results || []);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Server bilan ulanib bo'lmadi.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openNewPlan() {
    setEditingPlan(null);
    setPlanForm({
      name: "",
      description: "",
      price_monthly: "200000",
      price_yearly: "2000000",
      max_employees: 5,
      monthly_sms_limit: 500,
      ai_enabled: true,
      is_active: true,
    });
    setShowPlanModal(true);
  }

  function openEditPlan(p: PlanItem) {
    setEditingPlan(p);
    setPlanForm({
      name: p.name,
      description: p.description || "",
      price_monthly: String(Math.round(Number(p.price_monthly || 0))),
      price_yearly: String(Math.round(Number(p.price_yearly || 0))),
      max_employees: p.max_employees,
      monthly_sms_limit: p.monthly_sms_limit,
      ai_enabled: p.ai_enabled ?? true,
      is_active: p.is_active ?? true,
    });
    setShowPlanModal(true);
  }

  async function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        ...planForm,
        max_employees: Number(planForm.max_employees),
        monthly_sms_limit: Number(planForm.monthly_sms_limit),
      };
      if (editingPlan) {
        await apiFetch(`/shops/plans/${editingPlan.id}/`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice(`"${planForm.name}" tarifi yangilandi.`);
      } else {
        await apiFetch("/shops/plans/", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setNotice(`"${planForm.name}" tarifi yaratildi.`);
      }
      setShowPlanModal(false);
      await load();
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
      setNotice("Obuna to'lovi saqlandi va do'kon muddati yangilandi.");
      await load();
    } catch (err) {
      alert((err as Error).message);
    }
  }

  return (
    <AdminShell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Tariflar va obuna to&apos;lovlari</h1>
          <p className="text-sm text-slate-500">SaaS tarif rejalari, tahrirlash va barcha to&apos;lovlar tarixi</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={openNewPlan}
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

      {notice && (
        <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button onClick={() => setNotice("")} className="text-emerald-700 hover:text-emerald-950">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
        {plans.map((p) => (
          <div key={p.id} className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col">
            <div className="flex items-start justify-between gap-2 mb-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-lg font-bold text-slate-900">{p.name}</h2>
                {p.ai_enabled && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 font-bold">
                    <Sparkles className="w-3 h-3" /> AI
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">
                  {p.shops_count} do&apos;kon
                </span>
                <button
                  onClick={() => openEditPlan(p)}
                  className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                  title="Tarifni tahrirlash"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-4">{p.description || "—"}</p>
            <div className="text-2xl font-bold text-blue-600">{formatUZS(p.price_monthly)}</div>
            <div className="text-xs text-slate-500 mb-4">oyiga · yillik: {formatUZS(p.price_yearly)}</div>
            <ul className="text-sm text-slate-600 space-y-1 mt-auto">
              <li>• Maksimal xodimlar: <b>{p.max_employees} ta</b></li>
              <li>• Oylik SMS limiti: <b>{p.monthly_sms_limit} ta</b></li>
              <li>• AI Yordamchi: <b>{p.ai_enabled ? "Yoqilgan" : "O'chirilgan"}</b></li>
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
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">{editingPlan ? "Tarifni tahrirlash" : "Yangi tarif yaratish"}</h2>
              <button onClick={() => setShowPlanModal(false)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleSavePlan} className="space-y-3">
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
              <div className="flex items-center gap-5 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={planForm.ai_enabled} onChange={(e) => setPlanForm({ ...planForm, ai_enabled: e.target.checked })} className="w-4 h-4" />
                  AI Yordamchi kiritilgan
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={planForm.is_active} onChange={(e) => setPlanForm({ ...planForm, is_active: e.target.checked })} className="w-4 h-4" />
                  Faol tarif
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setShowPlanModal(false)} className="px-4 py-2 rounded-lg border text-sm">Bekor</button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">Saqlash</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showPayModal && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">Obuna to&apos;lovini qayd etish</h2>
              <button onClick={() => setShowPayModal(false)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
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
                <button type="submit" className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">Saqlash</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
