"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch } from "@/lib/api";
import {
  Bell,
  CheckCircle2,
  DatabaseBackup,
  ExternalLink,
  Play,
  Send,
  ShieldCheck,
  Store,
  X,
} from "lucide-react";

interface TgConfig {
  masked_token: string;
  has_token: boolean;
  bot_username: string;
  admin_chat_ids: string;
  admin_link_url: string;
  is_enabled: boolean;
  admin_morning_hour: number;
  send_daily_backup: boolean;
  linked_shops_count: number;
  last_admin_summary_date: string | null;
  last_backup_date: string | null;
}

export default function TelegramBotPage() {
  const [cfg, setCfg] = useState<TgConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({
    bot_token: "",
    admin_chat_ids: "",
    is_enabled: true,
    admin_morning_hour: 9,
    send_daily_backup: true,
  });

  async function load() {
    setLoading(true);
    try {
      const data = await apiFetch<TgConfig>("/telegram/admin-config/");
      setCfg(data);
      setForm({
        bot_token: "",
        admin_chat_ids: data.admin_chat_ids || "",
        is_enabled: data.is_enabled,
        admin_morning_hour: data.admin_morning_hour ?? 9,
        send_daily_backup: data.send_daily_backup ?? true,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : "Yuklab bo'lmadi." });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        admin_chat_ids: form.admin_chat_ids.trim(),
        is_enabled: form.is_enabled,
        admin_morning_hour: Number(form.admin_morning_hour),
        send_daily_backup: form.send_daily_backup,
      };
      if (form.bot_token.trim()) payload.bot_token = form.bot_token.trim();
      const updated = await apiFetch<TgConfig>("/telegram/admin-config/", {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setCfg(updated);
      setForm((f) => ({ ...f, bot_token: "", admin_chat_ids: updated.admin_chat_ids || "" }));
      setNotice({ ok: true, text: "Telegram bot sozlamalari saqlandi!" });
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function callAction(path: string, body?: object) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok?: boolean; message?: string; stats?: Record<string, number> }>(path, {
        method: "POST",
        body: body ? JSON.stringify(body) : undefined,
      });
      setNotice({
        ok: res.ok !== false,
        text: res.message || `Bajarildi: ${JSON.stringify(res.stats || {})}`,
      });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminShell>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Send className="w-6 h-6 text-sky-600" />
            SavdoPOS Telegram Bot (Cho&apos;ntak Nazoratchi + Biznes Boshqaruv)
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Bitta Telegram bot orqali barcha do&apos;kon egalari kechki hisobot, o&apos;g&apos;irlik/vozvrat signali va AI suhbatdan foydalanadi, siz esa obuna eslatmalari va kunlik baza zaxirasini olasiz.
          </p>
        </div>
      </div>

      {notice && (
        <div
          className={`mb-4 px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-2 ${
            notice.ok
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Statistika */}
      {cfg && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Bot holati</div>
            <div className="mt-1 flex items-center gap-1.5 font-bold text-slate-900">
              {cfg.has_token && cfg.is_enabled ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>{cfg.bot_username ? `@${cfg.bot_username}` : "Ulangan"}</span>
                </>
              ) : (
                <span className="text-amber-600">Token kiritilmagan</span>
              )}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Ulangan do&apos;konlar</div>
            <div className="text-2xl font-bold text-blue-600 mt-1 flex items-center gap-1.5">
              <Store className="w-5 h-5" /> {cfg.linked_shops_count}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Oxirgi admin xulosa</div>
            <div className="text-sm font-bold text-slate-800 mt-1.5">{cfg.last_admin_summary_date || "Hali yo'q"}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Oxirgi baza zaxirasi</div>
            <div className="text-sm font-bold text-slate-800 mt-1.5">{cfg.last_backup_date || "Hali yo'q"}</div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Chap: Bot sozlamalari */}
        <form onSubmit={handleSave} className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-blue-600" /> BotFather va Super Admin sozlamalari
          </div>

          {loading ? (
            <div className="py-8 text-center text-slate-400 text-sm">Yuklanmoqda...</div>
          ) : (
            <>
              <div>
                <label className="text-xs font-semibold text-slate-600">
                  Telegram Bot Token (@BotFather dan olingan) {cfg?.has_token ? "(almashtirish uchun kiriting)" : "*"}
                </label>
                <input
                  type="password"
                  value={form.bot_token}
                  onChange={(e) => setForm({ ...form, bot_token: e.target.value })}
                  placeholder={cfg?.masked_token || "1234567890:AAF..."}
                  className="w-full mt-1 px-3 py-2.5 border rounded-xl text-sm font-mono"
                />
                <div className="text-[11px] text-slate-400 mt-1">
                  Telegramda <b>@BotFather</b> ga <code>/newbot</code> yozib token oling va shu yerga tashlang.
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600">Super Admin Telegram Chat ID(lari)</label>
                  <input
                    value={form.admin_chat_ids}
                    onChange={(e) => setForm({ ...form, admin_chat_ids: e.target.value })}
                    placeholder="Masalan: 123456789 (yoki pastdagi tugma orqali)"
                    className="w-full mt-1 px-3 py-2.5 border rounded-xl text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">Ertalabki xulosa soati (0–23)</label>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={form.admin_morning_hour}
                    onChange={(e) => setForm({ ...form, admin_morning_hour: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2.5 border rounded-xl text-sm"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-5 pt-1">
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_enabled}
                    onChange={(e) => setForm({ ...form, is_enabled: e.target.checked })}
                    className="w-4 h-4"
                  />
                  Telegram bot faol
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.send_daily_backup}
                    onChange={(e) => setForm({ ...form, send_daily_backup: e.target.checked })}
                    className="w-4 h-4"
                  />
                  Har kuni baza zaxirasini (.sql.gz) Telegramga yuborish
                </label>
              </div>

              <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {busy ? "Saqlanmoqda..." : "Saqlash"}
                </button>
                <button
                  type="button"
                  disabled={busy || !cfg?.has_token}
                  onClick={() => callAction("/telegram/admin-config/test/")}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-sm font-semibold disabled:opacity-50"
                >
                  <Play className="w-4 h-4" /> Botni tekshirish
                </button>
                {cfg?.admin_link_url && (
                  <a
                    href={cfg.admin_link_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-sm font-semibold"
                  >
                    <ExternalLink className="w-4 h-4" /> 1 bosishda Super Admin ulash
                  </a>
                )}
              </div>
            </>
          )}
        </form>

        {/* O'ng: Tezkor amallar va imkoniyatlar */}
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5">
            <div className="font-bold text-slate-900 flex items-center gap-2">
              <Bell className="w-4 h-4 text-amber-600" /> Tezkor yuborish
            </div>
            <button
              type="button"
              disabled={busy || !cfg?.has_token}
              onClick={() => callAction("/telegram/admin-config/send-summary/")}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold disabled:opacity-50"
            >
              <Send className="w-4 h-4" /> Biznes xulosani hozir yuborish
            </button>
            <button
              type="button"
              disabled={busy || !cfg?.has_token}
              onClick={() => callAction("/telegram/admin-config/send-backup/")}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-sm font-semibold disabled:opacity-50"
            >
              <DatabaseBackup className="w-4 h-4" /> Baza zaxirasini Telegramga yuborish
            </button>
          </div>

          <div className="bg-sky-50/70 rounded-2xl border border-sky-200 p-4 text-xs text-sky-950 space-y-1.5">
            <div className="font-bold">Bot nimalarni avtomatik bajaradi?</div>
            <div>• <b>Do&apos;kon egalari:</b> har kecha 22:00 hisobot, vozvrat/chegirma/kassa/hisobdan chiqarish signallari, kam qolgan + 3 kunlik muddat signali, hamda Telegramda <b>matn + ovozli AI suhbat</b>!</div>
            <div>• <b>Siz (Super Admin):</b> har kuni 09:00 da 3 kunda obunasi tugaydigan do&apos;konlar, yangi do&apos;konlar, to&apos;lovlar, AI kalitlar holati va <b>kunlik baza zaxirasi (.sql.gz)</b>!</div>
          </div>
        </div>
      </div>
    </AdminShell>
  );
}
