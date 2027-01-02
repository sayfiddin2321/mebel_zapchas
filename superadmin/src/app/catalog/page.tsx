"use client";

import { useEffect, useRef, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch, getApiBase, getToken } from "@/lib/api";
import {
  Barcode,
  ChevronLeft,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";

interface CatalogItem {
  id: number;
  barcode: string;
  name: string;
  category_name: string;
  unit_short: string;
  image_url: string;
  source: "SOLIQ" | "SHOP" | "OPENFOODFACTS" | "AI" | "ADMIN";
  usage_count: number;
  updated_at: string;
}

interface CatalogStats {
  total: number;
  by_source: {
    SOLIQ: number;
    SHOP: number;
    OPENFOODFACTS: number;
    AI: number;
    ADMIN: number;
  };
}

const SOURCE_LABELS: Record<string, { label: string; cls: string }> = {
  SOLIQ: { label: "Soliq bazasi", cls: "bg-teal-50 text-teal-700" },
  ADMIN: { label: "Admin / Excel", cls: "bg-blue-50 text-blue-700" },
  SHOP: { label: "Do'kon kiritgan", cls: "bg-emerald-50 text-emerald-700" },
  OPENFOODFACTS: { label: "OpenFoodFacts", cls: "bg-amber-50 text-amber-800" },
  AI: { label: "Gemini AI", cls: "bg-violet-50 text-violet-700" },
};

export default function CatalogPage() {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [stats, setStats] = useState<CatalogStats | null>(null);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [jumpInput, setJumpInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const [editing, setEditing] = useState<CatalogItem | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    barcode: "",
    name: "",
    category_name: "",
    unit_short: "dona",
    image_url: "",
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function load(q = search, src = sourceFilter, pg = page, ps = pageSize) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("page", String(pg));
      params.set("page_size", String(ps));
      if (q.trim()) params.set("search", q.trim());
      if (src) params.set("source", src);
      const qs = `?${params.toString()}`;
      const [listRes, statsRes] = await Promise.all([
        apiFetch<{ count?: number; results?: CatalogItem[] } | CatalogItem[]>(
          `/inventory/global-catalog/${qs}`
        ),
        apiFetch<CatalogStats>("/inventory/global-catalog/stats/"),
      ]);
      if (Array.isArray(listRes)) {
        setItems(listRes);
        setTotalCount(listRes.length);
      } else {
        setItems(listRes.results || []);
        setTotalCount(listRes.count ?? (listRes.results || []).length);
      }
      setStats(statsRes);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => {
      load(search, sourceFilter, page, pageSize);
    }, 200);
    return () => clearTimeout(t);
  }, [search, sourceFilter, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rangeStart = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(totalCount, page * pageSize);

  function goToPage(next: number) {
    const clamped = Math.max(1, Math.min(totalPages, next));
    if (clamped === page) return;
    setPage(clamped);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openNew() {
    setEditing(null);
    setForm({ barcode: "", name: "", category_name: "", unit_short: "dona", image_url: "" });
    setShowModal(true);
  }

  function openEdit(item: CatalogItem) {
    setEditing(item);
    setForm({
      barcode: item.barcode,
      name: item.name,
      category_name: item.category_name || "",
      unit_short: item.unit_short || "dona",
      image_url: item.image_url || "",
    });
    setShowModal(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (editing) {
        await apiFetch(`/inventory/global-catalog/${editing.id}/`, {
          method: "PATCH",
          body: JSON.stringify(form),
        });
        setMessage("Mahsulot yangilandi.");
      } else {
        await apiFetch("/inventory/global-catalog/", {
          method: "POST",
          body: JSON.stringify({ ...form, source: "ADMIN" }),
        });
        setMessage("Yangi shtrix-kod bazaga qo'shildi.");
      }
      setShowModal(false);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: CatalogItem) {
    if (!confirm(`"${item.name}" (${item.barcode}) umumiy bazadan o'chirilsinmi?`)) return;
    try {
      await apiFetch(`/inventory/global-catalog/${item.id}/`, { method: "DELETE" });
      setMessage(`"${item.name}" o'chirildi.`);
      await load();
    } catch (err) {
      alert((err as Error).message);
    }
  }

  async function handleSeedUzbekistan() {
    setBusy(true);
    try {
      const res = await apiFetch<{ created: number; existing: number; total: number }>(
        "/inventory/global-catalog/seed-uzbekistan/",
        { method: "POST" }
      );
      setMessage(
        `O'zbekiston boshlang'ich bazasi yuklandi: ${res.created} ta yangi qo'shildi, ${res.existing} ta oldin bor edi (Jami: ${res.total} ta).`
      );
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleImportSoliq() {
    const text = prompt("Brend yoki tovar nomini yozing (masalan: pepsi, makfa, samorez):")?.trim();
    if (!text) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ found: number; created: number; total: number }>("/inventory/global-catalog/import-soliq/", {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      setMessage(`"${text}": soliq bazasida ${res.found} ta topildi, ${res.created} tasi yangi qo'shildi (Jami: ${res.total} ta).`);
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadTemplate() {
    try {
      const token = getToken();
      const res = await fetch(`${getApiBase()}/inventory/global-catalog/template-excel/`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Shablon yuklab olinmadi");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "savdopos_shtrix_kod_shablon.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert((err as Error).message);
    }
  }

  async function handleExcelUpload(file?: File) {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiFetch<{
        created: number;
        updated: number;
        skipped: number;
        total: number;
        errors?: string[];
      }>("/inventory/global-catalog/import-excel/", {
        method: "POST",
        body: fd,
      });
      setMessage(
        `Excel yuklandi: ${res.created} ta yangi, ${res.updated} ta yangilandi, ${res.skipped} ta o'tkazib yuborildi (Jami baza: ${res.total} ta).`
      );
      await load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminShell>
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.csv"
        className="hidden"
        onChange={(e) => {
          handleExcelUpload(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Barcode className="w-6 h-6 text-blue-600" />
            Umumiy Shtrix-kod Bazasi
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Bu yerdagi barcha mahsulotlar hamma do&apos;konlarda shtrix-kod skanerlanganda 1 soniyada nomi va rasmi bilan avtomatik chiqadi.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleSeedUzbekistan}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" /> O&apos;zbekiston bazasini yuklash
          </button>
          <button
            onClick={handleImportSoliq}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Search className="w-4 h-4" /> Soliq bazasidan qo&apos;shish
          </button>
          <button
            onClick={handleDownloadTemplate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            <Download className="w-4 h-4" /> Excel shablon
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800 disabled:opacity-50"
          >
            <Upload className="w-4 h-4 text-blue-600" /> Excel / CSV yuklash
          </button>
          <button
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            <Plus className="w-4 h-4" /> Yangi shtrix-kod
          </button>
        </div>
      </div>

      {message && (
        <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm flex items-center justify-between gap-2">
          <span>{message}</span>
          <button onClick={() => setMessage("")} className="text-emerald-700 hover:text-emerald-950">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Statistika */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-5">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Jami shtrix-kodlar</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{stats.total}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Soliq bazasi</div>
            <div className="text-2xl font-bold text-teal-600 mt-1">{stats.by_source.SOLIQ}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Admin / Excel</div>
            <div className="text-2xl font-bold text-blue-600 mt-1">{stats.by_source.ADMIN}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Do&apos;konlardan yig&apos;ilgan</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1">{stats.by_source.SHOP}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">OpenFoodFacts</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">{stats.by_source.OPENFOODFACTS}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Gemini AI</div>
            <div className="text-2xl font-bold text-violet-600 mt-1">{stats.by_source.AI}</div>
          </div>
        </div>
      )}

      {/* Qidiruv va filtr */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Shtrix-kod, mahsulot nomi yoki kategoriya bo'yicha qidirish..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: "", label: "Hammasi" },
            { id: "SOLIQ", label: "Soliq bazasi" },
            { id: "ADMIN", label: "Admin / Excel" },
            { id: "SHOP", label: "Do'konlar" },
            { id: "OPENFOODFACTS", label: "OpenFoodFacts" },
            { id: "AI", label: "AI" },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => {
                setSourceFilter(f.id);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                sourceFilter === f.id
                  ? "bg-slate-900 text-white"
                  : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Jadval */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            Ko&apos;rsatilmoqda: <b>{rangeStart.toLocaleString("ru-RU")}–{rangeEnd.toLocaleString("ru-RU")}</b> / jami{" "}
            <b>{totalCount.toLocaleString("ru-RU")}</b> ta mahsulot
          </span>
          <div className="flex items-center gap-2">
            <span>Sahifada:</span>
            {[50, 100, 200].map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => {
                  setPageSize(sz);
                  setPage(1);
                }}
                className={`px-2 py-1 rounded-md font-semibold transition ${
                  pageSize === sz ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3">Mahsulot</th>
                <th className="px-4 py-3">Shtrix-kod</th>
                <th className="px-4 py-3">Kategoriya</th>
                <th className="px-4 py-3">Birlik</th>
                <th className="px-4 py-3">Manba</th>
                <th className="px-4 py-3 text-right">Do&apos;konlarda</th>
                <th className="px-4 py-3 text-right">Amal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    Yuklanmoqda...
                  </td>
                </tr>
              )}
              {!loading && items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    Shtrix-kodlar topilmadi. Yuqoridagi &laquo;O&apos;zbekiston bazasi&raquo; yoki &laquo;Excel yuklash&raquo; tugmasini bosing.
                  </td>
                </tr>
              )}
              {!loading &&
                items.map((item) => {
                  const badge = SOURCE_LABELS[item.source] || { label: item.source, cls: "bg-slate-100 text-slate-700" };
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          {item.image_url ? (
                            <img
                              src={item.image_url}
                              alt={item.name}
                              className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-slate-50 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center text-xs font-bold shrink-0">
                              {item.name.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <span className="font-semibold text-slate-900">{item.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{item.barcode}</td>
                      <td className="px-4 py-2.5 text-slate-600">{item.category_name || "—"}</td>
                      <td className="px-4 py-2.5 text-slate-600">{item.unit_short}</td>
                      <td className="px-4 py-2.5">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-slate-700">{item.usage_count}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          onClick={() => openEdit(item)}
                          className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 mr-1"
                          title="Tahrirlash"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(item)}
                          className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600"
                          title="O'chirish"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {/* Sahifalash (Pagination) */}
        {totalCount > 0 && (
          <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="text-slate-600">
              <b>{page.toLocaleString("ru-RU")}</b> / <b>{totalPages.toLocaleString("ru-RU")}</b>-sahifa ·{" "}
              {rangeStart.toLocaleString("ru-RU")}–{rangeEnd.toLocaleString("ru-RU")} ({totalCount.toLocaleString("ru-RU")} tadan)
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => goToPage(1)}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                « Boshiga
              </button>
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => goToPage(page - 1)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Oldingi
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => goToPage(page + 1)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40"
              >
                Keyingi <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => goToPage(totalPages)}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Oxiriga »
              </button>
              <form
                className="inline-flex items-center gap-1 ml-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(jumpInput);
                  if (num >= 1) {
                    goToPage(num);
                    setJumpInput("");
                  }
                }}
              >
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={jumpInput}
                  onChange={(e) => setJumpInput(e.target.value)}
                  placeholder="Sahifa #"
                  className="w-20 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-white font-semibold hover:bg-slate-900"
                >
                  O&apos;tish
                </button>
              </form>
            </div>
          </div>
        )}
      </div>

      {/* Qo'shish / Tahrirlash modali */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">
                {editing ? "Mahsulotni tahrirlash" : "Yangi shtrix-kod qo'shish"}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Shtrix-kod *</label>
                <input
                  required
                  value={form.barcode}
                  onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                  placeholder="4780015050030"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Mahsulot nomi *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Pepsi 1.5 L"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Kategoriya</label>
                  <input
                    value={form.category_name}
                    onChange={(e) => setForm({ ...form, category_name: e.target.value })}
                    placeholder="Ichimliklar"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Birlik</label>
                  <input
                    value={form.unit_short}
                    onChange={(e) => setForm({ ...form, unit_short: e.target.value })}
                    placeholder="dona"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Rasm havolasi (ixtiyoriy)</label>
                <input
                  value={form.image_url}
                  onChange={(e) => setForm({ ...form, image_url: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700"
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
    </AdminShell>
  );
}
