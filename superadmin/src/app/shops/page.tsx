"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch, formatUZS } from "@/lib/api";
import { CalendarPlus, Eye, EyeOff, KeyRound, Pencil, Plus, Power, Search, X } from "lucide-react";

interface ShopItem {
  id: number;
  name: string;
  shop_type: "BAZA" | "MARKET" | "DOKON";
  ai_enabled: boolean;
  sms_enabled: boolean;
  phone: string;
  address: string;
  plan: number | null;
  plan_name: string | null;
  is_active: boolean;
  sms_balance: number;
  subscription_expires_at: string | null;
  owner_name: string;
  owner_phone: string;
  users_count: number;
}

const SHOP_TYPE_LABELS: Record<string, { label: string; cls: string }> = {
  MARKET: { label: "Oziq-ovqat", cls: "bg-emerald-50 text-emerald-700" },
  BAZA: { label: "Bozor / Baza", cls: "bg-blue-50 text-blue-700" },
  DOKON: { label: "Universal", cls: "bg-violet-50 text-violet-700" },
};

interface PlanItem {
  id: number;
  name: string;
  price_monthly: string;
  price_yearly: string;
  monthly_sms_limit: number;
}

function subBadge(expires: string | null): { text: string; cls: string } {
  if (!expires) return { text: "Cheklanmagan", cls: "bg-slate-100 text-slate-600" };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${expires}T00:00:00`);
  const days = Math.round((exp.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return { text: `${-days} kun o'tgan`, cls: "bg-rose-100 text-rose-800" };
  if (days <= 5) return { text: `${days} kun qoldi`, cls: "bg-amber-100 text-amber-800" };
  return { text: `${days} kun qoldi`, cls: "bg-emerald-50 text-emerald-700" };
}

export default function ShopsPage() {
  const [shops, setShops] = useState<ShopItem[]>([]);
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  // 1) Yangi do'kon ochish modali
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    shop_name: "",
    shop_type: "MARKET" as "BAZA" | "MARKET" | "DOKON",
    ai_enabled: true,
    shop_phone: "+998",
    address: "",
    plan_id: "",
    owner_full_name: "",
    owner_phone: "+998",
    owner_password: "",
    subscription_days: 30,
  });

  // 2) Do'konni tahrirlash modali
  const [editingShop, setEditingShop] = useState<ShopItem | null>(null);
  const [editForm, setEditForm] = useState({
    name: "",
    shop_type: "MARKET" as "BAZA" | "MARKET" | "DOKON",
    phone: "",
    address: "",
    plan: "",
    sms_balance: 0,
    sms_enabled: true,
    ai_enabled: true,
    subscription_expires_at: "",
  });

  // 3) Egasi parolini / telefonini o'zgartirish modali
  const [passShop, setPassShop] = useState<ShopItem | null>(null);
  const [passForm, setPassForm] = useState({ owner_full_name: "", owner_phone: "", new_password: "" });
  const [showPwd, setShowPwd] = useState(false);

  // 4) Obunani uzaytirish modali
  const [extendShop, setExtendShop] = useState<ShopItem | null>(null);
  const [extendForm, setExtendForm] = useState({
    mode: "DAYS" as "DAYS" | "DATE",
    days: 30,
    valid_until: "",
    plan_id: "",
    add_sms: 0,
    record_payment: true,
    amount: "",
    note: "Obuna uzaytirildi",
  });

  async function load() {
    setLoading(true);
    try {
      const [sRes, pRes] = await Promise.all([
        apiFetch<{ results: ShopItem[] }>("/shops/list/?page_size=200"),
        apiFetch<{ results: PlanItem[] }>("/shops/plans/?page_size=100"),
      ]);
      setShops(sRes.results || []);
      setPlans(pRes.results || []);
    } catch (err) {
      setNotice(`Server bilan ulanishda xatolik: ${(err as Error).message}. Sahifani qayta yuklang.`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/shops/list/create-with-owner/", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          plan_id: form.plan_id ? Number(form.plan_id) : null,
          subscription_days: Number(form.subscription_days),
        }),
      });
      setShowCreate(false);
      setForm({
        shop_name: "",
        shop_type: "MARKET",
        ai_enabled: true,
        shop_phone: "+998",
        address: "",
        plan_id: "",
        owner_full_name: "",
        owner_phone: "+998",
        owner_password: "",
        subscription_days: 30,
      });
      setNotice("Yangi do'kon muvaffaqiyatli yaratildi.");
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openEdit(s: ShopItem) {
    setEditingShop(s);
    setEditForm({
      name: s.name,
      shop_type: s.shop_type || "BAZA",
      phone: s.phone || "",
      address: s.address || "",
      plan: s.plan ? String(s.plan) : "",
      sms_balance: s.sms_balance ?? 0,
      sms_enabled: s.sms_enabled ?? true,
      ai_enabled: s.ai_enabled ?? true,
      subscription_expires_at: s.subscription_expires_at || "",
    });
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editingShop) return;
    setBusy(true);
    try {
      await apiFetch(`/shops/list/${editingShop.id}/`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editForm.name.trim(),
          shop_type: editForm.shop_type,
          phone: editForm.phone.trim(),
          address: editForm.address.trim(),
          plan: editForm.plan ? Number(editForm.plan) : null,
          sms_balance: Number(editForm.sms_balance),
          sms_enabled: editForm.sms_enabled,
          ai_enabled: editForm.ai_enabled,
          subscription_expires_at: editForm.subscription_expires_at || null,
        }),
      });
      setEditingShop(null);
      setNotice(`"${editForm.name}" ma'lumotlari yangilandi.`);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openPassword(s: ShopItem) {
    setPassShop(s);
    setPassForm({
      owner_full_name: s.owner_name || "",
      owner_phone: s.owner_phone || "",
      new_password: "",
    });
    setShowPwd(false);
  }

  async function handlePasswordSave(e: React.FormEvent) {
    e.preventDefault();
    if (!passShop) return;
    setBusy(true);
    try {
      await apiFetch(`/shops/list/${passShop.id}/reset-owner-password/`, {
        method: "POST",
        body: JSON.stringify(passForm),
      });
      setPassShop(null);
      setNotice(`"${passShop.name}" egasining kirish ma'lumotlari / paroli yangilandi.`);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openExtend(s: ShopItem) {
    const curPlan = plans.find((p) => p.id === s.plan) || plans[0];
    const defaultUntil = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    setExtendShop(s);
    setExtendForm({
      mode: "DAYS",
      days: 30,
      valid_until: s.subscription_expires_at || defaultUntil,
      plan_id: s.plan ? String(s.plan) : curPlan ? String(curPlan.id) : "",
      add_sms: curPlan?.monthly_sms_limit ?? 0,
      record_payment: true,
      amount: curPlan ? String(Math.round(Number(curPlan.price_monthly || 0))) : "",
      note: "Oylik obuna uzaytirildi",
    });
  }

  function applyExtendPreset(days: number) {
    const selectedPlan = plans.find((p) => String(p.id) === extendForm.plan_id);
    const months = Math.max(1, Math.round(days / 30));
    const amt = selectedPlan
      ? days >= 360
        ? Math.round(Number(selectedPlan.price_yearly || 0))
        : Math.round(Number(selectedPlan.price_monthly || 0) * months)
      : Number(extendForm.amount || 0);
    const sms = selectedPlan ? selectedPlan.monthly_sms_limit * (days >= 360 ? 12 : months) : extendForm.add_sms;
    setExtendForm((f) => ({
      ...f,
      mode: "DAYS",
      days,
      add_sms: sms,
      amount: amt > 0 ? String(amt) : f.amount,
      note: days >= 360 ? "Yillik obuna uzaytirildi" : `${days} kunlik obuna uzaytirildi`,
    }));
  }

  async function handleExtendSave(e: React.FormEvent) {
    e.preventDefault();
    if (!extendShop) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        plan_id: extendForm.plan_id ? Number(extendForm.plan_id) : null,
        add_sms: Number(extendForm.add_sms || 0),
        record_payment: extendForm.record_payment,
        amount: extendForm.amount ? Number(extendForm.amount) : 0,
        note: extendForm.note,
      };
      if (extendForm.mode === "DATE" && extendForm.valid_until) {
        payload.valid_until = extendForm.valid_until;
      } else {
        payload.days = Number(extendForm.days);
      }
      const updated = await apiFetch<ShopItem>(`/shops/list/${extendShop.id}/extend/`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setExtendShop(null);
      setNotice(`"${updated.name}" obunasi ${updated.subscription_expires_at} gacha uzaytirildi!`);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(id: number) {
    await apiFetch(`/shops/list/${id}/toggle-active/`, { method: "POST" });
    load();
  }

  const filtered = shops.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${s.name} ${s.phone} ${s.owner_name} ${s.owner_phone} ${s.address}`.toLowerCase().includes(q);
  });

  return (
    <AdminShell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Do&apos;konlar</h1>
          <p className="text-sm text-slate-500">Yangi do&apos;kon ochish, tahrirlash, parol almashtirish va obunani uzaytirish</p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          Yangi do&apos;kon ochish
        </button>
      </div>

      {notice && (
        <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button onClick={() => setNotice("")} className="text-emerald-700 hover:text-emerald-950">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="relative mb-4 max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Do'kon nomi, egasi yoki telefon raqami..."
          className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">Do&apos;kon nomi</th>
                <th className="px-4 py-3">Egasi</th>
                <th className="px-4 py-3">Tarif va muddat</th>
                <th className="px-4 py-3">Xodim / SMS</th>
                <th className="px-4 py-3">Holat</th>
                <th className="px-4 py-3 text-right">Amallar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                    Yuklanmoqda...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                    Do&apos;kon topilmadi
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const sub = subBadge(s.subscription_expires_at);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-slate-900">{s.name}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${(SHOP_TYPE_LABELS[s.shop_type] || SHOP_TYPE_LABELS.BAZA).cls}`}>
                            {(SHOP_TYPE_LABELS[s.shop_type] || SHOP_TYPE_LABELS.BAZA).label}
                          </span>
                          {s.ai_enabled && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800">AI</span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">{s.address || s.phone}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{s.owner_name || "—"}</div>
                        <div className="text-xs text-slate-500">{s.owner_phone}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{s.plan_name || "Tarifsiz"}</div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-xs text-slate-500">{s.subscription_expires_at || "—"}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${sub.cls}`}>{sub.text}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{s.users_count} xodim</div>
                        <div className="font-semibold text-slate-800">{s.sms_balance} ta SMS</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            s.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          {s.is_active ? "Faol" : "Bloklangan"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => openExtend(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200"
                            title="Obunani uzaytirish"
                          >
                            <CalendarPlus className="w-3.5 h-3.5" /> Uzaytirish
                          </button>
                          <button
                            onClick={() => openEdit(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200"
                            title="Do'konni tahrirlash"
                          >
                            <Pencil className="w-3.5 h-3.5" /> Tahrirlash
                          </button>
                          <button
                            onClick={() => openPassword(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200"
                            title="Parolni o'zgartirish"
                          >
                            <KeyRound className="w-3.5 h-3.5" /> Parol
                          </button>
                          <button
                            onClick={() => toggleActive(s.id)}
                            className={`p-1.5 rounded-lg border ${
                              s.is_active
                                ? "border-rose-200 text-rose-700 hover:bg-rose-50"
                                : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                            }`}
                            title={s.is_active ? "Bloklash" : "Faollashtirish"}
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 1. Yangi do'kon ochish */}
      {showCreate && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-xl my-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">Yangi do&apos;kon va do&apos;kon egasini yaratish</h2>
              <button onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleCreate} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon nomi</label>
                  <input required value={form.shop_name} onChange={(e) => setForm({ ...form, shop_name: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="Masalan: Baraka Savdo" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon telefoni</label>
                  <input required value={form.shop_phone} onChange={(e) => setForm({ ...form, shop_phone: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon turi (Rejim)</label>
                  <select value={form.shop_type} onChange={(e) => setForm({ ...form, shop_type: e.target.value as "BAZA" | "MARKET" | "DOKON" })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    <option value="MARKET">Oziq-ovqat / Minimarket</option>
                    <option value="BAZA">Qurilish / Santexnika / Mebel / Optom</option>
                    <option value="DOKON">Kiyim / Texnika / Universal</option>
                  </select>
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={form.ai_enabled} onChange={(e) => setForm({ ...form, ai_enabled: e.target.checked })} className="w-4 h-4" />
                    AI Yordamchi yoqilgan
                  </label>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Manzil</label>
                <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Tarif</label>
                  <select value={form.plan_id} onChange={(e) => setForm({ ...form, plan_id: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    <option value="">Tarifsiz</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({formatUZS(p.price_monthly)})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Obuna muddati (kun)</label>
                  <input type="number" min={1} value={form.subscription_days} onChange={(e) => setForm({ ...form, subscription_days: Number(e.target.value) })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div className="border-t pt-3">
                <div className="text-xs font-semibold text-slate-500 uppercase mb-2">Do&apos;kon egasi akkaunti</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-slate-600">Ism-familiya</label>
                    <input required value={form.owner_full_name} onChange={(e) => setForm({ ...form, owner_full_name: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-slate-600">Telefon (Login)</label>
                    <input required value={form.owner_phone} onChange={(e) => setForm({ ...form, owner_phone: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                  </div>
                </div>
                <div className="mt-3">
                  <label className="text-xs font-medium text-slate-600">Parol (kamida 6 belgi)</label>
                  <input required minLength={6} type="text" value={form.owner_password} onChange={(e) => setForm({ ...form, owner_password: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="Masalan: 123456" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-lg border text-sm">Bekor qilish</button>
                <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50">
                  {busy ? "Saqlanmoqda..." : "Yaratish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Do'konni tahrirlash */}
      {editingShop && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-xl my-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">Do&apos;konni tahrirlash: {editingShop.name}</h2>
              <button onClick={() => setEditingShop(null)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleEditSave} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon nomi *</label>
                  <input required value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Telefon</label>
                  <input value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Manzil</label>
                <input value={editForm.address} onChange={(e) => setEditForm({ ...editForm, address: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Do&apos;kon turi (Rejim)</label>
                  <select value={editForm.shop_type} onChange={(e) => setEditForm({ ...editForm, shop_type: e.target.value as "BAZA" | "MARKET" | "DOKON" })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    <option value="MARKET">Oziq-ovqat / Minimarket</option>
                    <option value="BAZA">Qurilish / Santexnika / Mebel / Optom</option>
                    <option value="DOKON">Kiyim / Texnika / Universal</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Tarif</label>
                  <select value={editForm.plan} onChange={(e) => setEditForm({ ...editForm, plan: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    <option value="">Tarifsiz</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({formatUZS(p.price_monthly)})</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">SMS balansi (dona)</label>
                  <input type="number" min={0} value={editForm.sms_balance} onChange={(e) => setEditForm({ ...editForm, sms_balance: Number(e.target.value) })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Obuna tugash sanasi</label>
                  <input type="date" value={editForm.subscription_expires_at} onChange={(e) => setEditForm({ ...editForm, subscription_expires_at: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
                </div>
              </div>
              <div className="flex flex-wrap gap-5 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={editForm.ai_enabled} onChange={(e) => setEditForm({ ...editForm, ai_enabled: e.target.checked })} className="w-4 h-4" />
                  AI Yordamchi yoqilgan
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={editForm.sms_enabled} onChange={(e) => setEditForm({ ...editForm, sms_enabled: e.target.checked })} className="w-4 h-4" />
                  Nasiya SMS yoqilgan
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setEditingShop(null)} className="px-4 py-2 rounded-lg border text-sm">Bekor qilish</button>
                <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50">
                  {busy ? "Saqlanmoqda..." : "Saqlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 3. Do'kon egasi paroli va loginini o'zgartirish */}
      {passShop && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">Egasi kirishi va paroli: {passShop.name}</h2>
              <button onClick={() => setPassShop(null)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handlePasswordSave} className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-600">Egasi ismi</label>
                <input value={passForm.owner_full_name} onChange={(e) => setPassForm({ ...passForm, owner_full_name: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Telefon raqami (Login)</label>
                <input value={passForm.owner_phone} onChange={(e) => setPassForm({ ...passForm, owner_phone: e.target.value })} className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono" />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Yangi parol (o&apos;zgartirmaslik uchun bo&apos;sh qoldiring)</label>
                <div className="relative mt-1">
                  <input
                    type={showPwd ? "text" : "password"}
                    minLength={6}
                    value={passForm.new_password}
                    onChange={(e) => setPassForm({ ...passForm, new_password: e.target.value })}
                    placeholder="Kamida 6 ta belgi..."
                    className="w-full px-3 py-2 pr-10 border rounded-lg text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setPassShop(null)} className="px-4 py-2 rounded-lg border text-sm">Bekor qilish</button>
                <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold disabled:opacity-50">
                  {busy ? "Saqlanmoqda..." : "Parolni yangilash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Obunani uzaytirish */}
      {extendShop && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl my-auto">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="text-lg font-bold">Obunani uzaytirish</h2>
                <p className="text-xs text-slate-500">
                  {extendShop.name} · Hozirgi muddat: <b>{extendShop.subscription_expires_at || "Belgilanmagan"}</b>
                </p>
              </div>
              <button onClick={() => setExtendShop(null)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleExtendSave} className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-600">Tez uzaytirish</label>
                <div className="grid grid-cols-4 gap-1.5 mt-1">
                  {[
                    { d: 30, label: "+1 oy" },
                    { d: 90, label: "+3 oy" },
                    { d: 180, label: "+6 oy" },
                    { d: 365, label: "+1 yil" },
                  ].map((p) => (
                    <button
                      key={p.d}
                      type="button"
                      onClick={() => applyExtendPreset(p.d)}
                      className={`py-2 rounded-lg text-xs font-bold border transition ${
                        extendForm.mode === "DAYS" && extendForm.days === p.d
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Yoki kun soni</label>
                  <input
                    type="number"
                    min={1}
                    max={1825}
                    value={extendForm.days}
                    onChange={(e) => setExtendForm({ ...extendForm, mode: "DAYS", days: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Yoki aniq sana</label>
                  <input
                    type="date"
                    value={extendForm.valid_until}
                    onChange={(e) => setExtendForm({ ...extendForm, mode: "DATE", valid_until: e.target.value })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Tarif</label>
                  <select
                    value={extendForm.plan_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const p = plans.find((x) => String(x.id) === pid);
                      setExtendForm({
                        ...extendForm,
                        plan_id: pid,
                        add_sms: p?.monthly_sms_limit ?? extendForm.add_sms,
                        amount: p ? String(Math.round(Number(p.price_monthly || 0))) : extendForm.amount,
                      });
                    }}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  >
                    <option value="">O&apos;zgarishsiz</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({formatUZS(p.price_monthly)})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Qo&apos;shiladigan SMS</label>
                  <input
                    type="number"
                    min={0}
                    value={extendForm.add_sms}
                    onChange={(e) => setExtendForm({ ...extendForm, add_sms: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={extendForm.record_payment}
                  onChange={(e) => setExtendForm({ ...extendForm, record_payment: e.target.checked })}
                  className="w-4 h-4"
                />
                Obuna to&apos;lovlari tarixiga ham yozish
              </label>

              {extendForm.record_payment && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-slate-600">To&apos;lov summasi (so&apos;m)</label>
                    <input
                      type="number"
                      min={0}
                      value={extendForm.amount}
                      onChange={(e) => setExtendForm({ ...extendForm, amount: e.target.value })}
                      className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-slate-600">Izoh</label>
                    <input
                      value={extendForm.note}
                      onChange={(e) => setExtendForm({ ...extendForm, note: e.target.value })}
                      className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setExtendShop(null)} className="px-4 py-2 rounded-lg border text-sm">Bekor qilish</button>
                <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-50">
                  {busy ? "Saqlanmoqda..." : "Obunani uzaytirish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
