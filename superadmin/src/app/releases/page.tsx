"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch } from "@/lib/api";
import { Download, Plus } from "lucide-react";

interface ReleaseItem {
  id: number;
  version_name: string;
  version_code: number;
  changelog: string;
  resolved_download_url: string;
  force_update: boolean;
  published_at: string;
}

export default function ReleasesPage() {
  const [releases, setReleases] = useState<ReleaseItem[]>([]);
  const [form, setForm] = useState({
    version_name: "",
    version_code: 2,
    changelog: "",
    download_url: "",
    force_update: false,
  });

  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    const res = await apiFetch<{ results: ReleaseItem[] }>("/shops/releases/");
    setReleases(res.results || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    if (!file && !form.download_url) return alert("APK faylni tanlang.");
    setSaving(true);
    try {
      const body = new FormData();
      Object.entries(form).forEach(([key, value]) => body.append(key, String(value)));
      body.append("is_active", "true"); // forma orqali yuborilganda jim qolsa server "false" deb oladi
      if (file) body.append("apk_file", file);
      await apiFetch("/shops/releases/", { method: "POST", body });
      setFile(null);
      (e.target as HTMLFormElement).reset();
      setForm({ version_name: "", version_code: form.version_code + 1, changelog: "", download_url: "", force_update: false });
      load();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminShell>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">Android APK Tarqatish</h1>
        <p className="text-sm text-slate-500">
          Google Play Market&apos;siz ilova tarqatish va avtomatik yangilanishlarni boshqarish
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <h2 className="font-semibold text-slate-900 mb-4 flex items-center gap-2">
            <Plus className="w-4 h-4 text-blue-600" /> Yangi APK versiya e&apos;lon qilish
          </h2>
          <form onSubmit={handlePublish} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-slate-600">Versiya nomi</label>
                <input
                  required
                  value={form.version_name}
                  onChange={(e) => setForm({ ...form, version_name: e.target.value })}
                  placeholder="1.1.0"
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-600">Versiya kodi</label>
                <input
                  required
                  type="number"
                  value={form.version_code}
                  onChange={(e) => setForm({ ...form, version_code: Number(e.target.value) })}
                  className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600">APK fayl</label>
              <input
                type="file"
                accept=".apk"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="w-full mt-1 text-sm"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600">yoki tashqi havola</label>
              <input
                value={form.download_url}
                onChange={(e) => setForm({ ...form, download_url: e.target.value })}
                placeholder="https://..."
                className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600">O&apos;zgarishlar (Changelog)</label>
              <textarea
                rows={3}
                value={form.changelog}
                onChange={(e) => setForm({ ...form, changelog: e.target.value })}
                className="w-full mt-1 px-3 py-2 border rounded-lg text-sm"
                placeholder="Yangi imkoniyatlar va tuzatishlar..."
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={form.force_update}
                onChange={(e) => setForm({ ...form, force_update: e.target.checked })}
              />
              Majburiy yangilanish (Force Update)
            </label>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
            >
              {saving ? "Yuklanmoqda..." : <>Versiyani e&apos;lon qilish</>}
            </button>
          </form>
        </div>

        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 font-semibold text-slate-800">
            Mavjud APK versiyalar
          </div>
          <div className="divide-y divide-slate-100">
            {releases.map((r) => (
              <div key={r.id} className="p-5 flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900">v{r.version_name}</span>
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                      code: {r.version_code}
                    </span>
                    {r.force_update && (
                      <span className="text-xs px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-medium">
                        Majburiy
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600 mt-1">{r.changelog || "Izohsiz"}</p>
                  <div className="text-xs text-slate-400 mt-1">
                    {new Date(r.published_at).toLocaleString("uz-UZ")}
                  </div>
                </div>
                {r.resolved_download_url && (
                  <a
                    href={r.resolved_download_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" /> APK yuklash
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </AdminShell>
  );
}
