"use client";

import { useEffect, useState } from "react";
import AdminShell from "@/components/AdminShell";
import { apiFetch } from "@/lib/api";
import { Send, RotateCcw } from "lucide-react";

interface SMSItem {
  id: number;
  shop_name: string;
  customer_name: string;
  sms_type_display: string;
  phone: string;
  message: string;
  scheduled_for: string;
  status: string;
  retry_count: number;
  last_error: string;
  sent_at: string | null;
}

export default function SMSPage() {
  const [items, setItems] = useState<SMSItem[]>([]);
  const [dispatching, setDispatching] = useState(false);

  async function load() {
    const res = await apiFetch<{ results: SMSItem[] }>("/nasiya/sms/");
    setItems(res.results || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleDispatchNow() {
    setDispatching(true);
    try {
      const res = await apiFetch<{ sent: number; failed: number }>("/nasiya/sms/dispatch-due/", {
        method: "POST",
      });
      alert(`Yuborildi: ${res.sent}, Xatolik: ${res.failed}`);
      load();
    } finally {
      setDispatching(false);
    }
  }

  async function handleRetry(id: number) {
    await apiFetch(`/nasiya/sms/${id}/retry/`, { method: "POST" });
    load();
  }

  const badge = (status: string) => {
    if (status === "SENT") return "bg-emerald-50 text-emerald-700";
    if (status === "PENDING") return "bg-amber-50 text-amber-700";
    if (status === "FAILED") return "bg-rose-50 text-rose-700";
    return "bg-slate-100 text-slate-600";
  };

  return (
    <AdminShell>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Nasiya SMS Monitoringi</h1>
          <p className="text-sm text-slate-500">5 bosqichli avtomatik nasiya eslatmalari va yuborilish tarixi</p>
        </div>
        <button
          onClick={handleDispatchNow}
          disabled={dispatching}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
        >
          <Send className="w-4 h-4" />
          {dispatching ? "Yuborilmoqda..." : "Navbatdagi SMSlarni yuborish"}
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Do&apos;kon / Mijoz</th>
                <th className="px-4 py-3">Turi</th>
                <th className="px-4 py-3">Matn</th>
                <th className="px-4 py-3">Rejalangan vaqt</th>
                <th className="px-4 py-3">Holat</th>
                <th className="px-4 py-3 text-right">Amal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((sms) => (
                <tr key={sms.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{sms.shop_name}</div>
                    <div className="text-xs text-slate-500">
                      {sms.customer_name} · {sms.phone}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">{sms.sms_type_display}</td>
                  <td className="px-4 py-3 max-w-md text-xs text-slate-600">{sms.message}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {new Date(sms.scheduled_for).toLocaleString("uz-UZ")}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${badge(sms.status)}`}>
                      {sms.status}
                    </span>
                    {sms.last_error && (
                      <div className="text-xs text-rose-600 mt-1">{sms.last_error}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {sms.status === "FAILED" && (
                      <button
                        onClick={() => handleRetry(sms.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-100 text-xs"
                      >
                        <RotateCcw className="w-3 h-3" /> Qayta
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  );
}
