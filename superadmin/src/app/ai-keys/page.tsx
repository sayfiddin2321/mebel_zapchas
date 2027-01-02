"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch } from "@/lib/api";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Pencil,
  Play,
  Plus,
  Power,
  RotateCcw,
  Scale,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";

type ProviderId =
  | "OVOZAI"
  | "GEMINI"
  | "GROQ"
  | "OPENAI"
  | "ANTHROPIC"
  | "DEEPSEEK"
  | "XAI"
  | "MISTRAL"
  | "CEREBRAS"
  | "TOGETHER"
  | "OPENROUTER"
  | "CUSTOM";

interface AIKeyItem {
  id: number;
  name: string;
  provider: ProviderId;
  masked_key: string;
  capabilities: string[];
  model_name: string;
  base_url: string;
  priority: number;
  daily_limit: number;
  is_active: boolean;
  total_requests: number;
  effective_today_requests: number;
  error_count: number;
  last_used_at: string | null;
  last_error: string;
  is_in_cooldown: boolean;
  cooldown_seconds_left: number;
}

interface AISummary {
  total: number;
  active: number;
  healthy: number;
  equal_pool_count: number;
  in_cooldown: number;
  today_requests: number;
  total_requests: number;
  env_fallback_count: number;
}

const PROVIDERS: Record<
  ProviderId,
  { label: string; badge: string; hint: string; defaultModel: string; defaultBaseUrl?: string; keyPlaceholder: string }
> = {
  OVOZAI: {
    label: "OvozAI (O'zbekcha STT)",
    badge: "bg-sky-50 text-sky-700",
    hint: "O'zbek tilidagi ovozli savdo uchun eng aniq STT (ovozai.uz). Boshqa AI'lar bilan birgalikda avtomatik ishlaydi!",
    defaultModel: "ovozai-transcribe",
    keyPlaceholder: "ovz_...",
  },
  GEMINI: {
    label: "Google Gemini",
    badge: "bg-blue-50 text-blue-700",
    hint: "Ovoz, Faktura rasmi, Mahsulot rasmi, Matn va Google Shtrix-kod qidiruv — HAMMASI ishlaydi (aistudio.google.com)",
    defaultModel: "gemini-3.5-flash-lite",
    keyPlaceholder: "AIza... yoki AQ....",
  },
  GROQ: {
    label: "Groq (Tez / Bepul)",
    badge: "bg-emerald-50 text-emerald-700",
    hint: "O'ta tezkor (0.5s) matn + Whisper ovoz + Rasm vision (console.groq.com)",
    defaultModel: "llama-3.3-70b-versatile",
    keyPlaceholder: "gsk_...",
  },
  OPENAI: {
    label: "OpenAI (ChatGPT)",
    badge: "bg-slate-100 text-slate-800",
    hint: "Matn, Faktura/Mahsulot rasmi va Whisper ovozli savdo (platform.openai.com)",
    defaultModel: "gpt-4o-mini",
    keyPlaceholder: "sk-proj-... yoki sk-...",
  },
  ANTHROPIC: {
    label: "Anthropic Claude",
    badge: "bg-orange-50 text-orange-800",
    hint: "Yuqori aniqlikdagi Claude matn va faktura/rasm tahlili (console.anthropic.com)",
    defaultModel: "claude-haiku-4-5",
    keyPlaceholder: "sk-ant-...",
  },
  DEEPSEEK: {
    label: "DeepSeek",
    badge: "bg-indigo-50 text-indigo-700",
    hint: "Juda arzon va kuchli matn/hisobot tahlili (platform.deepseek.com)",
    defaultModel: "deepseek-chat",
    keyPlaceholder: "sk-...",
  },
  XAI: {
    label: "xAI Grok",
    badge: "bg-zinc-100 text-zinc-800",
    hint: "Grok tezkor matn va rasm tahlili (console.x.ai)",
    defaultModel: "grok-3-mini",
    keyPlaceholder: "xai-...",
  },
  MISTRAL: {
    label: "Mistral AI",
    badge: "bg-amber-50 text-amber-800",
    hint: "Bepul/arzon tezkor Yevropa AI — matn va Pixtral rasm (console.mistral.ai)",
    defaultModel: "mistral-small-latest",
    keyPlaceholder: "Mistral API key...",
  },
  CEREBRAS: {
    label: "Cerebras (Ultra-tez)",
    badge: "bg-cyan-50 text-cyan-800",
    hint: "Dunyodagi eng tezkor bepul limitli Llama serveri (cloud.cerebras.ai)",
    defaultModel: "llama-3.3-70b",
    keyPlaceholder: "csk-...",
  },
  TOGETHER: {
    label: "Together AI",
    badge: "bg-teal-50 text-teal-800",
    hint: "Ochiq kodli Llama/Qwen modellari yuqori tezlikda (api.together.xyz)",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    keyPlaceholder: "Together API key...",
  },
  OPENROUTER: {
    label: "OpenRouter (100+ AI)",
    badge: "bg-violet-50 text-violet-700",
    hint: "Bitta kalit bilan 100+ bepul va pullik model (openrouter.ai)",
    defaultModel: "google/gemini-2.5-flash",
    keyPlaceholder: "sk-or-...",
  },
  CUSTOM: {
    label: "Boshqa AI (Custom)",
    badge: "bg-fuchsia-50 text-fuchsia-800",
    hint: "Istalgan OpenAI-mos API: Ollama (lokal), Qwen/Alibaba, DeepInfra, Fireworks, Yandex, Azure, vLLM",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.deepinfra.com/v1/openai",
    keyPlaceholder: "API kalit (lokal Ollama bo'lsa 'ollama')",
  },
};

const CAP_LABELS: Record<string, { text: string; cls: string }> = {
  json: { text: "Matn", cls: "bg-slate-100 text-slate-700" },
  audio: { text: "Ovoz", cls: "bg-emerald-50 text-emerald-700" },
  vision: { text: "Rasm", cls: "bg-violet-50 text-violet-700" },
  web_search: { text: "Google", cls: "bg-blue-50 text-blue-700" },
};

function detectProviderFromKey(rawKey: string): ProviderId | null {
  const k = rawKey.trim();
  if (k.startsWith("ovz_")) return "OVOZAI";
  if (k.startsWith("AIza") || k.startsWith("AQ.")) return "GEMINI";
  if (k.startsWith("gsk_")) return "GROQ";
  if (k.startsWith("sk-ant-")) return "ANTHROPIC";
  if (k.startsWith("sk-or-")) return "OPENROUTER";
  if (k.startsWith("xai-")) return "XAI";
  if (k.startsWith("csk-")) return "CEREBRAS";
  if (k.startsWith("sk-proj-") || k.startsWith("sk-svcacct-")) return "OPENAI";
  return null;
}

export default function AIKeysPage() {
  const [keys, setKeys] = useState<AIKeyItem[]>([]);
  const [summary, setSummary] = useState<AISummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [latencies, setLatencies] = useState<Record<number, { ok: boolean; ms: number }>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [editing, setEditing] = useState<AIKeyItem | null>(null);
  const [autoDetectedNote, setAutoDetectedNote] = useState("");

  const [form, setForm] = useState({
    name: "",
    provider: "GEMINI" as ProviderId,
    api_key: "",
    model_name: "",
    base_url: "",
    priority: 1,
    daily_limit: 0,
    is_active: true,
  });

  const [bulkForm, setBulkForm] = useState({
    provider: "AUTO" as "AUTO" | ProviderId,
    keys_text: "",
    priority: 1,
    daily_limit: 0,
    model_name: "",
    base_url: "",
  });

  async function load() {
    setLoading(true);
    try {
      const [kRes, sRes] = await Promise.all([
        apiFetch<{ results?: AIKeyItem[] } | AIKeyItem[]>("/ai/keys/"),
        apiFetch<AISummary>("/ai/keys/summary/"),
      ]);
      setKeys(Array.isArray(kRes) ? kRes : kRes.results || []);
      setSummary(sRes);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : "AI kalitlarni yuklab bo'lmadi." });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openNew() {
    setEditing(null);
    setAutoDetectedNote("");
    setForm({
      name: "",
      provider: "GEMINI",
      api_key: "",
      model_name: "",
      base_url: "",
      priority: 1,
      daily_limit: 0,
      is_active: true,
    });
    setShowModal(true);
  }

  function openEdit(item: AIKeyItem) {
    setEditing(item);
    setAutoDetectedNote("");
    setForm({
      name: item.name,
      provider: item.provider,
      api_key: "",
      model_name: item.model_name || "",
      base_url: item.base_url || "",
      priority: item.priority,
      daily_limit: item.daily_limit,
      is_active: item.is_active,
    });
    setShowModal(true);
  }

  function handleApiKeyChange(val: string) {
    const detected = !editing ? detectProviderFromKey(val) : null;
    if (detected && detected !== form.provider) {
      setForm({
        ...form,
        api_key: val,
        provider: detected,
        name: form.name || `${PROVIDERS[detected].label} #${keys.length + 1}`,
      });
      setAutoDetectedNote(`Provayder avtomatik aniqlandi: ${PROVIDERS[detected].label}`);
    } else {
      setForm({ ...form, api_key: val });
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        model_name: form.model_name.trim(),
        base_url: form.base_url.trim(),
        priority: Number(form.priority) || 1,
        daily_limit: Number(form.daily_limit) || 0,
        is_active: form.is_active,
      };
      if (form.api_key.trim()) payload.api_key = form.api_key.trim();

      if (editing) {
        await apiFetch(`/ai/keys/${editing.id}/`, { method: "PATCH", body: JSON.stringify(payload) });
        setNotice({ ok: true, text: `"${form.name}" kaliti yangilandi.` });
      } else {
        await apiFetch("/ai/keys/", { method: "POST", body: JSON.stringify(payload) });
        setNotice({
          ok: true,
          text: `"${form.name}" AI kaliti ulandi! Endi barcha do'konlar o'rtasida teng taqsimlanib ishlaydi.`,
        });
      }
      setShowModal(false);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch<{ created: number; skipped_duplicates: number }>("/ai/keys/bulk-add/", {
        method: "POST",
        body: JSON.stringify({
          provider: bulkForm.provider,
          keys_text: bulkForm.keys_text,
          priority: Number(bulkForm.priority) || 1,
          daily_limit: Number(bulkForm.daily_limit) || 0,
          model_name: bulkForm.model_name.trim(),
          base_url: bulkForm.base_url.trim(),
        }),
      });
      setShowBulkModal(false);
      setBulkForm({ provider: "AUTO", keys_text: "", priority: 1, daily_limit: 0, model_name: "", base_url: "" });
      setNotice({
        ok: true,
        text: `${res.created} ta yangi AI kalit qo'shildi${res.skipped_duplicates ? ` (${res.skipped_duplicates} ta takroriy o'tkazib yuborildi)` : ""}! Barchasi teng taqsimlashga qo'shildi.`,
      });
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleEqualize() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ updated: number; message: string }>("/ai/keys/equalize/", { method: "POST" });
      setNotice({ ok: true, text: res.message });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleTestAll() {
    setTestingAll(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        total: number;
        ok_count: number;
        fail_count: number;
        results: Array<{ id: number; ok: boolean; latency_ms: number }>;
      }>("/ai/keys/test-all/", { method: "POST" });
      const nextLat: Record<number, { ok: boolean; ms: number }> = { ...latencies };
      for (const r of res.results || []) {
        nextLat[r.id] = { ok: r.ok, ms: r.latency_ms };
      }
      setLatencies(nextLat);
      setNotice({
        ok: res.fail_count === 0,
        text: `Tekshiruv tugadi: ${res.ok_count} / ${res.total} ta AI kalit ishlayapti${res.fail_count > 0 ? ` (${res.fail_count} ta xato)` : "!"}`,
      });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setTestingAll(false);
    }
  }

  async function handleTest(item: AIKeyItem) {
    setTestingId(item.id);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; latency_ms: number; message: string }>(`/ai/keys/${item.id}/test/`, {
        method: "POST",
      });
      setLatencies((prev) => ({ ...prev, [item.id]: { ok: res.ok, ms: res.latency_ms } }));
      setNotice({ ok: res.ok, text: `${item.name}: ${res.message}` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setTestingId(null);
    }
  }

  async function handleToggle(item: AIKeyItem) {
    await apiFetch(`/ai/keys/${item.id}/`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !item.is_active }),
    });
    await load();
  }

  async function handleResetCooldown(item: AIKeyItem) {
    await apiFetch(`/ai/keys/${item.id}/reset-cooldown/`, { method: "POST" });
    setNotice({ ok: true, text: `"${item.name}" tanaffusdan chiqarildi.` });
    await load();
  }

  async function handleDelete(item: AIKeyItem) {
    if (!confirm(`"${item.name}" AI kalitini o'chirasizmi?`)) return;
    await apiFetch(`/ai/keys/${item.id}/`, { method: "DELETE" });
    setNotice({ ok: true, text: `"${item.name}" o'chirildi.` });
    await load();
  }

  // Har bir priority guruhidagi sog'lom kalitlar soni (teng ulush % hisoblash uchun)
  const healthyByPriority: Record<number, number> = {};
  for (const k of keys) {
    const limitReached = k.daily_limit > 0 && k.effective_today_requests >= k.daily_limit;
    if (k.is_active && !k.is_in_cooldown && !limitReached) {
      healthyByPriority[k.priority] = (healthyByPriority[k.priority] || 0) + 1;
    }
  }
  const topPriority = keys.length > 0 ? Math.min(...keys.filter((k) => k.is_active).map((k) => k.priority), 99) : 1;
  const hasUnequalPriorities = keys.filter((k) => k.is_active).some((k) => k.priority !== 1);

  return (
    <AdminShell>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-blue-600" />
            Universal AI Kalitlar Havzasi (Cheksiz &amp; Teng Taqsimlash)
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Istalgan AI provayderini (Gemini, Groq, OpenAI, Claude, DeepSeek, Grok, Mistral, Cerebras, Together, OpenRouter yoki Custom AI) cheksiz miqdorda ulang — barcha kalitlar o&apos;rtasida yuklama qat&apos;iy teng bo&apos;linadi!
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {keys.length > 0 && (
            <button
              onClick={handleTestAll}
              disabled={testingAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-sm font-semibold disabled:opacity-50"
            >
              <Zap className="w-4 h-4" /> {testingAll ? "Tekshirilmoqda..." : "Hammasini tekshirish"}
            </button>
          )}
          {hasUnequalPriorities && (
            <button
              onClick={handleEqualize}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-sm font-semibold disabled:opacity-50"
              title="Barcha faol kalitlarni #1 ustuvorlikka qo'yib teng bo'lishishga o'tkazadi"
            >
              <Scale className="w-4 h-4" /> Hammasini tenglashtirish
            </button>
          )}
          <button
            onClick={() => setShowBulkModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold"
          >
            <Layers className="w-4 h-4" /> Ko&apos;plab qo&apos;shish
          </button>
          <button
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
          >
            <Plus className="w-4 h-4" /> Yangi AI kalit
          </button>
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
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-5">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Jami ulangan</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{summary.total}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Sog&apos;lom (Tayyor)</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1">{summary.healthy}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Teng ishlovchi (#1)</div>
            <div className="text-2xl font-bold text-indigo-600 mt-1">
              {summary.equal_pool_count}
              {summary.equal_pool_count > 0 && (
                <span className="text-xs font-medium text-slate-400 ml-1">
                  ({Math.round(100 / summary.equal_pool_count)}%)
                </span>
              )}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Tanaffusda (429)</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">{summary.in_cooldown}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Bugungi so&apos;rovlar</div>
            <div className="text-2xl font-bold text-blue-600 mt-1">{summary.today_requests}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Jami bajarilgan</div>
            <div className="text-2xl font-bold text-slate-800 mt-1">{summary.total_requests}</div>
          </div>
        </div>
      )}

      {/* Qanday ishlashi haqida qisqa yo'riqnoma */}
      <div className="mb-5 p-4 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs text-blue-950 space-y-1">
        <div className="font-bold flex items-center gap-1.5">
          <Activity className="w-4 h-4 text-blue-600" /> Qat&apos;iy teng taqsimlash (Atomic Round-Robin) qoidasi:
        </div>
        <div>
          • Qancha ko&apos;p kalit ulasangiz (2 ta, 10 ta yoki 100 ta) — barcha <b>#1 ustuvorlikdagi</b> faol kalitlar so&apos;rovlarni <b>1 → 2 → 3 → ... → N → 1</b> tartibida <b>100% teng</b> bo&apos;lishib oladi (hatto bir soniyada 50 ta do&apos;kon so&apos;rov yuborsa ham bitta kalitga yuk yig&apos;ilmaydi).
          • Bitta kalit limitga yetsa (429/503), tizim uni <b>60 soniya dam olishga</b> qo&apos;yib, so&apos;rovni <b>darhol keyingi kalit</b> orqali bajaradi.
          • <b>Istalgan AI:</b> Gemini, Groq, OpenAI, Claude, DeepSeek, Grok, Mistral, Cerebras, Together, OpenRouter hamda o&apos;zingizning <b>Custom AI</b> (Ollama, Qwen, DeepInfra, Yandex va h.k.).
          {summary && summary.env_fallback_count > 0 && (
            <span className="block mt-1 text-blue-800">
              • Server `.env` faylida ham <b>{summary.env_fallback_count} ta</b> favqulodda zaxira kalit faol.
            </span>
          )}
        </div>
      </div>

      {/* Kalitlar jadvali */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Nomi, Provayder va Imkoniyatlar</th>
                <th className="px-4 py-3">Kalit</th>
                <th className="px-4 py-3">Ustuvorlik &amp; Ulush</th>
                <th className="px-4 py-3">Bugun / Jami</th>
                <th className="px-4 py-3">Holat</th>
                <th className="px-4 py-3 text-right">Amallar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    Yuklanmoqda...
                  </td>
                </tr>
              )}
              {!loading && keys.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    Hali AI kalit qo&apos;shilmagan. &laquo;Yangi AI kalit&raquo; yoki &laquo;Ko&apos;plab qo&apos;shish&raquo; tugmasini bosing.
                  </td>
                </tr>
              )}
              {!loading &&
                keys.map((k) => {
                  const pinfo = PROVIDERS[k.provider] || PROVIDERS.CUSTOM;
                  const limitReached = k.daily_limit > 0 && k.effective_today_requests >= k.daily_limit;
                  const isHealthy = k.is_active && !k.is_in_cooldown && !limitReached;
                  const groupCount = healthyByPriority[k.priority] || 0;
                  const sharePct = isHealthy && k.priority === topPriority && groupCount > 0 ? Math.round(100 / groupCount) : 0;
                  const lat = latencies[k.id];
                  return (
                    <tr key={k.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-slate-900">{k.name}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${pinfo.badge}`}>
                            {pinfo.label}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>
                            Model: <b>{k.model_name || `Avto (${pinfo.defaultModel})`}</b>
                          </span>
                          {(k.capabilities || []).map((c) => {
                            const cl = CAP_LABELS[c];
                            if (!cl) return null;
                            return (
                              <span key={c} className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${cl.cls}`}>
                                {cl.text}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">{k.masked_key}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold">
                            #{k.priority}
                          </span>
                          {sharePct > 0 ? (
                            <span className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-bold">
                              {sharePct}% ulush
                            </span>
                          ) : isHealthy ? (
                            <span className="text-[11px] text-slate-400">Zaxira</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-semibold text-slate-800">
                          {k.effective_today_requests}
                          {k.daily_limit > 0 ? ` / ${k.daily_limit}` : ""} bugun
                        </div>
                        <div className="text-slate-500">Jami: {k.total_requests} · Xato: {k.error_count}</div>
                      </td>
                      <td className="px-4 py-3">
                        {!k.is_active ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600">
                            O&apos;chirilgan
                          </span>
                        ) : k.is_in_cooldown ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                              <Clock className="w-3.5 h-3.5" /> Dam olmoqda ({k.cooldown_seconds_left}s)
                            </span>
                            {k.last_error && (
                              <div className="text-[11px] text-rose-600 max-w-[220px] truncate" title={k.last_error}>
                                {k.last_error}
                              </div>
                            )}
                          </div>
                        ) : limitReached ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                            <AlertTriangle className="w-3.5 h-3.5" /> Kunlik limit to&apos;ldi
                          </span>
                        ) : (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Tayyor
                            </span>
                            {lat && (
                              <span
                                className={`text-[11px] font-mono ${lat.ok ? "text-emerald-700" : "text-rose-600"}`}
                              >
                                {lat.ms} ms
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleTest(k)}
                            disabled={testingId === k.id || testingAll}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50"
                            title="Jonli ulanishni tekshirish"
                          >
                            <Play className="w-3.5 h-3.5" /> {testingId === k.id ? "..." : "Tekshirish"}
                          </button>
                          {k.is_in_cooldown && (
                            <button
                              onClick={() => handleResetCooldown(k)}
                              className="p-1.5 rounded-lg bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200"
                              title="Tanaffusni bekor qilish"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => openEdit(k)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 border border-slate-200"
                            title="Tahrirlash"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleToggle(k)}
                            className={`p-1.5 rounded-lg border ${
                              k.is_active
                                ? "border-amber-200 text-amber-700 hover:bg-amber-50"
                                : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                            }`}
                            title={k.is_active ? "Vaqtincha o'chirish" : "Yoqish"}
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDelete(k)}
                            className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600 border border-rose-200"
                            title="O'chirish"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bitta kalit qo'shish / tahrirlash modali */}
      {showModal && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-xl my-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">
                {editing ? "AI kalitni tahrirlash" : "Yangi AI API kalit ulash"}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-600">
                  API Kalit {editing ? "(o'zgartirmaslik uchun bo'sh qoldiring)" : "* (yopishtiring — provayder avtomatik aniqlanadi)"}
                </label>
                <input
                  required={!editing}
                  type="password"
                  value={form.api_key}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  placeholder={editing ? editing.masked_key : PROVIDERS[form.provider]?.keyPlaceholder}
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono"
                />
                {autoDetectedNote && (
                  <div className="text-[11px] text-emerald-700 font-semibold mt-1">{autoDetectedNote}</div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600">Kalit nomi *</label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Masalan: Gemini #2 yoki DeepSeek #1"
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">AI Provayder *</label>
                  <select
                    value={form.provider}
                    onChange={(e) => setForm({ ...form, provider: e.target.value as ProviderId })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  >
                    <option value="OVOZAI">OvozAI (O&apos;zbekcha ovoz — eng aniq STT)</option>
                    <option value="GEMINI">Google Gemini (Hamma funksiyalar)</option>
                    <option value="GROQ">Groq (O&apos;ta tez / Bepul)</option>
                    <option value="OPENAI">OpenAI / ChatGPT</option>
                    <option value="ANTHROPIC">Anthropic Claude</option>
                    <option value="DEEPSEEK">DeepSeek (Arzon va kuchli)</option>
                    <option value="XAI">xAI Grok</option>
                    <option value="MISTRAL">Mistral AI</option>
                    <option value="CEREBRAS">Cerebras (Ultra-tez / Bepul)</option>
                    <option value="TOGETHER">Together AI</option>
                    <option value="OPENROUTER">OpenRouter (100+ model)</option>
                    <option value="CUSTOM">Boshqa AI (Custom OpenAI-mos / Ollama / Qwen)</option>
                  </select>
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-slate-50 text-[11px] text-slate-600">
                {PROVIDERS[form.provider]?.hint}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600">Ustuvorlik (1 = hammasi teng)</label>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                  <div className="text-[10px] text-slate-400 mt-0.5">1 qoldirsangiz barcha kalitlar teng ishlaydi</div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">Kunlik limit (0 = cheksiz)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.daily_limit}
                    onChange={(e) => setForm({ ...form, daily_limit: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600">
                    Model nomi {form.provider === "CUSTOM" ? "*" : "(bo'sh = Avto)"}
                  </label>
                  <input
                    required={form.provider === "CUSTOM"}
                    value={form.model_name}
                    onChange={(e) => setForm({ ...form, model_name: e.target.value })}
                    placeholder={
                      form.provider === "CUSTOM"
                        ? "Masalan: Qwen/Qwen2.5-72B-Instruct"
                        : `Bo'sh qoldiring (${PROVIDERS[form.provider]?.defaultModel})`
                    }
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono"
                  />
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {form.provider === "CUSTOM"
                      ? "Custom AI serveridagi aniq model ID"
                      : "Bo'sh qoldirsangiz eng tezkor model avtomatik tanlanadi"}
                  </div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">
                    Base URL {form.provider === "CUSTOM" ? "*" : "(ixtiyoriy)"}
                  </label>
                  <input
                    required={form.provider === "CUSTOM"}
                    value={form.base_url}
                    onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                    placeholder={
                      form.provider === "CUSTOM"
                        ? "https://api.deepinfra.com/v1/openai"
                        : "Bo'sh qoldiring"
                    }
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                  className="w-4 h-4"
                />
                Kalit faol (do&apos;konlar darhol teng taqsimlashda foydalanadi)
              </label>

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
                  disabled={busy}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {busy ? "Saqlanmoqda..." : "Saqlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Ko'plab kalit (Bulk Add) modali */}
      {showBulkModal && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-xl p-6 shadow-xl my-auto">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-5 h-5 text-blue-600" /> Bir vaqtda ko&apos;plab AI kalit qo&apos;shish
              </h2>
              <button onClick={() => setShowBulkModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-3">
              Har bir qatorga 1 ta API kalit tashlang (10, 50 yoki 100 ta bo&apos;lsa ham). Xohlasangiz{" "}
              <code className="bg-slate-100 px-1 rounded">Nom | kalit</code> ko&apos;rinishida yozing.{" "}
              <b>Avto-aniqlash</b> rejimida Gemini (<code className="bg-slate-100 px-1 rounded">AIza</code>), Groq (
              <code className="bg-slate-100 px-1 rounded">gsk_</code>), Claude (
              <code className="bg-slate-100 px-1 rounded">sk-ant-</code>), OpenRouter (
              <code className="bg-slate-100 px-1 rounded">sk-or-</code>), xAI (
              <code className="bg-slate-100 px-1 rounded">xai-</code>) va Cerebras (
              <code className="bg-slate-100 px-1 rounded">csk-</code>) avtomatik ajratiladi!
            </p>
            <form onSubmit={handleBulkSave} className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600">Provayder</label>
                  <select
                    value={bulkForm.provider}
                    onChange={(e) => setBulkForm({ ...bulkForm, provider: e.target.value as "AUTO" | ProviderId })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  >
                    <option value="AUTO">Avto-aniqlash (Aralash)</option>
                    <option value="OVOZAI">OvozAI (O&apos;zbekcha STT)</option>
                    <option value="GEMINI">Google Gemini</option>
                    <option value="GROQ">Groq</option>
                    <option value="OPENAI">OpenAI</option>
                    <option value="ANTHROPIC">Anthropic Claude</option>
                    <option value="DEEPSEEK">DeepSeek</option>
                    <option value="XAI">xAI Grok</option>
                    <option value="MISTRAL">Mistral AI</option>
                    <option value="CEREBRAS">Cerebras</option>
                    <option value="TOGETHER">Together AI</option>
                    <option value="OPENROUTER">OpenRouter</option>
                    <option value="CUSTOM">Boshqa AI (Custom)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">Ustuvorlik</label>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={bulkForm.priority}
                    onChange={(e) => setBulkForm({ ...bulkForm, priority: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600">Kunlik limit (0 = cheksiz)</label>
                  <input
                    type="number"
                    min={0}
                    value={bulkForm.daily_limit}
                    onChange={(e) => setBulkForm({ ...bulkForm, daily_limit: Number(e.target.value) })}
                    className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                  />
                </div>
              </div>

              {bulkForm.provider === "CUSTOM" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Base URL *</label>
                    <input
                      required
                      value={bulkForm.base_url}
                      onChange={(e) => setBulkForm({ ...bulkForm, base_url: e.target.value })}
                      placeholder="https://api.deepinfra.com/v1/openai"
                      className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Model nomi *</label>
                    <input
                      required
                      value={bulkForm.model_name}
                      onChange={(e) => setBulkForm({ ...bulkForm, model_name: e.target.value })}
                      placeholder="Qwen/Qwen2.5-72B-Instruct"
                      className="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-mono"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-semibold text-slate-600">API kalitlar ro&apos;yxati (har qatorda 1 ta) *</label>
                <textarea
                  required
                  rows={7}
                  value={bulkForm.keys_text}
                  onChange={(e) => setBulkForm({ ...bulkForm, keys_text: e.target.value })}
                  placeholder={`AIzaSy...\ngsk_...\nClaude Asosiy | sk-ant-...\nDeepSeek #1 | sk-...`}
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-xs font-mono"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowBulkModal(false)}
                  className="px-4 py-2 rounded-lg border text-sm"
                >
                  Bekor qilish
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {busy ? "Qo'shilmoqda..." : "Hammasini ulash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
