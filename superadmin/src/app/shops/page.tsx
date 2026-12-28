"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch } from "@/lib/api";
import { Plus, Power } from "lucide-react";

interface ShopItem {
  id: number;
  name: string;
  phone: string;
  address: string;
  plan_name: string | null;
  is_active: boolean;
  sms_balance: number;
  subscription_expires_at: string | null;
  owner_name: string;
  owner_phone: string;
  users_count: number;
}

interface PlanItem {
  id: number;
  name: string;
}

export default function ShopsPage() {
  const [shops, setShops] = useState<ShopItem[]>([]);
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({
    shop_name: "",
    shop_phone: "+998",
    address: "",
    plan_id: "",
    owner_full_name: "",
    owner_phone: "+998",
    owner_password: "",
    subscription_days: 30,
  });

  async function load() {
    setLoading(true);
    try {
      const [sRes, pRes] = await Promise.all([
        apiFetch<{ results: ShopItem[] }>("/shops/list/"),
        apiFetch<{ results: PlanItem[] }>("/shops/plans/"),
      ]);
      setShops(sRes.results || []);
      setPlans(pRes.results || []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/shops/list/create-with-owner/", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          plan_id: form.plan_id ? Number(form.plan_id) : null,
          subscription_days: Number(form.subscription_days),
        }),
      });
      setShowModal(false);
      setForm({
        shop_name: "",
        shop_phone: "+998",
        address: "",
        plan_id: "",
        owner_full_name: "",
        owner_phone: "+998",
        owner_password: "",
        subscription_days: 30,
      });
      load();
    } catch (err) {
      alert((err as Error).message);
    }
  }

  async function toggleActive(id: number) {
    await apiFetch(`/shops/list/${id}/toggle-active/`, { method: "POST" });
    load();
  }

  return (
    <AdminShell>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Do&apos;konlar</h1>
          <p className="text-sm text-slate-500">Yangi do&apos;kon ochish, egasini yaratish va bloklash</p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          Yangi do&apos;kon ochish
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Do&apos;kon nomi</th>
                <th className="px-5 py-3">Egasi</th>
                <th className="px-5 py-3">Tarif</th>
                <th className="px-5 py-3">Xodimlar</th>
                <th className="px-5 py-3">SMS balans</th>
                <th className="px-5 py-3">Holat</th>
                <th className="px-5 py-3 text-right">Amal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-400">
                    Yuklanmoqda...
                  </td>
                </tr>
              ) : (
                shops.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <div className="font-semibold text-slate-900">{s.name}</div>
                      <div className="text-xs text-slate-500">{s.address || s.phone}</div>
                    </td>
                    <td className="px-5 py-3">
                      <div>{s.owner_name || "—"}</div>
                      <div className="text-xs text-slate-500">{s.owner_phone}</div>
                    </td>
                    <td className="px-5 py-3">{s.plan_name || "Tarifsiz"}</td>
                    <td className="px-5 py-3">{s.users_count}</td>
                    <td className="px-5 py-3 font-medium">{s.sms_balance} ta</td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          s.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {s.is_active ? "Faol" : "Bloklangan"}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        onClick={() => toggleActive(s.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border ${
                          s.is_active
                            ? "border-rose-200 text-rose-700 hover:bg-rose-50"
                            : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        {s.is_active ? "Bloklash" : "Faollashtirish"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-xl">
            <h2 className="text-lg font-bold mb-4">Yangi do&apos;kon va do&apos;kon egasini yaratish</h2>
            <form onSubmit={handleCreate} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon nomi</label>
                  <input
                    required
                    value={form.shop_name}
                    onChange={(e) => setForm({ ...form, shop_name: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                    placeholder="Masalan: Buxoro Furnitura"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon telefoni</label>
                  <input
                    required
                    value={form.shop_phone}
                    onChange={(e) => setForm({ ...form, shop_phone: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Manzil</label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Tarif</label>
                  <select
                    value={form.plan_id}
                    onChange={(e) => setForm({ ...form, plan_id: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  >
                    <option value="">Tanlang</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Obuna muddati (kun)</label>
                  <input
                    type="number"
                    value={form.subscription_days}
                    onChange={(e) => setForm({ ...form, subscription_days: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>
              <hr className="my-2" />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Egasi ism-familiyasi</label>
                  <input
                    required
                    value={form.owner_full_name}
                    onChange={(e) => setForm({ ...form, owner_full_name: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Egasi login telefoni</label>
                  <input
                    required
                    value={form.owner_phone}
                    onChange={(e) => setForm({ ...form, owner_phone: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Parol (kamida 6 belgi)</label>
                <input
                  required
                  minLength={6}
                  type="password"
                  value={form.owner_password}
                  onChange={(e) => setForm({ ...form, owner_password: e.target.value })}
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border text-sm"
                >
                  Bekor qilish
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold"
                >
                  Saqlash
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
