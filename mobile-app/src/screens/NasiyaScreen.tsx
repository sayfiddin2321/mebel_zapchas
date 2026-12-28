import { useEffect, useState } from "react";
import { Calendar, MessageSquare, Phone, CheckCircle2, X } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalDebt } from "../lib/db";
import { formatUZS } from "../lib/sync";
import { useGsapStagger } from "../lib/motion";

interface Props {
  onDataChanged: () => void;
  refreshTick: number;
}

export default function NasiyaScreen({ onDataChanged, refreshTick }: Props) {
  const [debts, setDebts] = useState<LocalDebt[]>([]);
  const [filter, setFilter] = useState<"ACTIVE" | "PAID">("ACTIVE");
  const [payingDebt, setPayingDebt] = useState<LocalDebt | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [expandedSms, setExpandedSms] = useState<string | null>(null);

  const ref = useGsapStagger([refreshTick, filter]);

  useEffect(() => {
    db.debts.toArray().then((rows) => {
      rows.sort((a, b) => a.due_date.localeCompare(b.due_date));
      setDebts(rows);
    });
  }, [refreshTick]);

  const list = debts.filter((d) => (filter === "PAID" ? d.status === "PAID" : d.status !== "PAID" && d.status !== "CANCELLED"));

  async function handlePay(e: React.FormEvent) {
    e.preventDefault();
    if (!payingDebt) return;
    const amt = Number(payAmount) || 0;
    if (amt <= 0) return;

    const newRem = Math.max(0, payingDebt.remaining_amount - amt);
    const newStatus = newRem === 0 ? "PAID" : "PARTIAL";

    await db.debts.update(payingDebt.client_uuid, {
      remaining_amount: newRem,
      status: newStatus,
    });
    await enqueueOp(makeUuid(), "debt_payment_create", {
      debt_id: payingDebt.id,
      debt_uuid: payingDebt.client_uuid,
      amount: amt,
      payment_method: "CASH",
      note: newRem === 0 ? "To'liq yopildi" : "Qisman to'lov",
    });

    setPayingDebt(null);
    setPayAmount("");
    onDataChanged();
  }

  return (
    <div ref={ref} className="p-4 pb-28 space-y-3">
      <div className="grid grid-cols-2 gap-2 bg-slate-200/70 p-1 rounded-2xl">
        <button
          onClick={() => setFilter("ACTIVE")}
          className={`py-2 rounded-xl text-xs font-bold transition ${
            filter === "ACTIVE" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
          }`}
        >
          Faol nasiyalar ({debts.filter((d) => d.status !== "PAID" && d.status !== "CANCELLED").length})
        </button>
        <button
          onClick={() => setFilter("PAID")}
          className={`py-2 rounded-xl text-xs font-bold transition ${
            filter === "PAID" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
          }`}
        >
          Yopilgan ({debts.filter((d) => d.status === "PAID").length})
        </button>
      </div>

      {list.length === 0 ? (
        <div className="bg-white rounded-2xl p-8 text-center text-sm text-slate-400 border border-slate-200/70">
          Ushbu bo&apos;limda nasiya yo&apos;q
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((d) => {
            const isOverdue = d.status === "OVERDUE" || (d.status !== "PAID" && d.due_date < new Date().toISOString().slice(0, 10));
            const smsList = d.scheduled_sms || [];
            const isOpen = expandedSms === d.client_uuid;

            return (
              <div key={d.client_uuid} className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-base font-bold text-slate-900">{d.customer_name}</div>
                    <a href={`tel:${d.customer_phone}`} className="inline-flex items-center gap-1 text-xs text-blue-600 font-medium mt-0.5">
                      <Phone className="w-3 h-3" /> {d.customer_phone}
                    </a>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold ${
                      d.status === "PAID"
                        ? "bg-emerald-50 text-emerald-700"
                        : isOverdue
                        ? "bg-rose-50 text-rose-700"
                        : "bg-amber-50 text-amber-800"
                    }`}
                  >
                    <Calendar className="w-3 h-3" />
                    {d.status === "PAID" ? "Yopilgan" : d.due_date}
                  </span>
                </div>

                {d.items_summary && <div className="text-xs text-slate-500">{d.items_summary}</div>}

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <div>
                    <div className="text-[11px] text-slate-400">Qolgan qarz (Jami: {formatUZS(d.total_amount)})</div>
                    <div className={`text-lg font-bold ${d.status === "PAID" ? "text-emerald-600" : "text-rose-600"}`}>
                      {formatUZS(d.remaining_amount)}
                    </div>
                  </div>
                  {d.status !== "PAID" && (
                    <button
                      onClick={() => {
                        setPayingDebt(d);
                        setPayAmount(String(d.remaining_amount));
                      }}
                      className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold"
                    >
                      To&apos;lov qabul
                    </button>
                  )}
                </div>

                {/* 5-SMS Tracker */}
                <button
                  onClick={() => setExpandedSms(isOpen ? null : d.client_uuid)}
                  className="w-full text-left flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 text-xs font-semibold text-slate-600"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-blue-600" />
                    5-SMS eslatma jadvali ({smsList.filter((s) => s.status === "SENT").length}/{smsList.length || 5} yuborilgan)
                  </span>
                  <span>{isOpen ? "▲" : "▼"}</span>
                </button>

                {isOpen && (
                  <div className="space-y-1.5 px-1">
                    {smsList.length === 0 ? (
                      <div className="text-[11px] text-slate-500">
                        Offline yaratilgan — sinxronlangach 5 ta SMS avtomatik faollashadi.
                      </div>
                    ) : (
                      smsList.map((s, idx) => (
                        <div key={idx} className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-700">{s.sms_type_display || s.sms_type}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold ${
                              s.status === "SENT"
                                ? "bg-emerald-50 text-emerald-700"
                                : s.status === "CANCELLED"
                                ? "bg-slate-100 text-slate-500"
                                : "bg-amber-50 text-amber-700"
                            }`}
                          >
                            {s.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Payment Modal */}
      {payingDebt && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end justify-center">
          <form onSubmit={handlePay} className="w-full max-w-[480px] bg-white rounded-t-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500">{payingDebt.customer_name}</div>
                <div className="text-lg font-bold">Qarz: {formatUZS(payingDebt.remaining_amount)}</div>
              </div>
              <button type="button" onClick={() => setPayingDebt(null)} className="p-2 rounded-full bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-500">To&apos;lov summasi (bo&apos;lib to&apos;lash mumkin)</label>
              <input
                type="number"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full mt-1.5 px-3.5 py-3 rounded-xl border text-base font-bold"
              />
            </div>
            <div className="text-[11px] text-emerald-700 bg-emerald-50 p-2.5 rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              To&apos;liq yopilsa qolgan eslatma SMSlar avtomatik bekor qilinadi.
            </div>
            <button type="submit" className="w-full py-3.5 rounded-2xl bg-blue-600 text-white font-bold text-sm">
              To&apos;lovni tasdiqlash
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
