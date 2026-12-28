import { useEffect, useState } from "react";
import { Calendar, MessageSquare, Phone } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalDebt } from "../lib/db";
import { api } from "../lib/api";
import { addDays, formatUZS, localDate, parseNum, round2 } from "../lib/util";
import { useGsapStagger } from "../lib/motion";
import { Btn, Chip, Field, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";

const SMS_LABELS: Record<string, string> = { PENDING: "Kutilmoqda", SENDING: "Yuborilmoqda", SENT: "Yuborildi", FAILED: "Xato", CANCELLED: "Bekor" };

interface Props {
  onDataChanged: () => void;
  refreshTick: number;
}

export default function NasiyaScreen({ onDataChanged, refreshTick }: Props) {
  const [debts, setDebts] = useState<LocalDebt[]>([]);
  const [filter, setFilter] = useState<"ACTIVE" | "PAID">("ACTIVE");
  const [payingDebt, setPayingDebt] = useState<LocalDebt | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [query, setQuery] = useState("");
  const { busy, run } = useBusy();
  const [expandedSms, setExpandedSms] = useState<string | null>(null);

  const ref = useGsapStagger([filter]);

  useEffect(() => {
    db.debts.toArray().then((rows) => {
      rows.sort((a, b) => a.due_date.localeCompare(b.due_date));
      setDebts(rows);
    });
  }, [refreshTick]);

  const active = debts.filter((d) => d.status !== "PAID" && d.status !== "CANCELLED");
  const all = (filter === "PAID" ? debts.filter((d) => d.status === "PAID") : active).filter((d) =>
    `${d.customer_name} ${d.customer_phone}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  const { shown: list, more } = useLimited(all, filter + query);
  const totalActive = active.reduce((sum, d) => sum + d.remaining_amount, 0);

  const amount = round2(parseNum(payAmount));

  const handlePay = () =>
    run(async () => {
      if (!payingDebt) return;
      const uuid = payingDebt.client_uuid;
      const now = new Date().toISOString();
      await db.transaction("rw", [db.debts, db.sync_queue], async () => {
        // Eng so'nggi qoldiqdan hisoblaymiz: oyna ochiq turganda sinxron o'zgartirgan bo'lishi mumkin
        const current = await db.debts.get(uuid);
        if (!current || amount <= 0 || amount > current.remaining_amount) throw new Error("To'lov 0 dan katta va qarzdan oshmasligi kerak");
        const left = round2(current.remaining_amount - amount);
        await db.debts.update(uuid, { remaining_amount: left, status: left === 0 ? "PAID" : "PARTIAL" });
        await enqueueOp(
          makeUuid(),
          "debt_payment_create",
          { debt_id: current.id, debt_uuid: uuid, amount, payment_method: method, paid_at: now, note: left === 0 ? "To'liq yopildi" : "Qisman to'lov" },
          { debt_delta: { [uuid]: -amount } }
        );
      });
      toast("To'lov qabul qilindi");
      setPayingDebt(null);
      setPayAmount("");
      onDataChanged();
    });

  const reschedule = (debt: LocalDebt) => {
    const date = window.prompt("Yangi qaytarish sanasi (YYYY-MM-DD)", addDays(7));
    if (!date) return;
    run(async () => {
      await api(`/nasiya/debts/${debt.id}/reschedule/`, "POST", { due_date: date });
      toast("Muddat o'zgartirildi, SMS eslatmalar yangilandi");
      onDataChanged();
    });
  };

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

      <SearchBox value={query} onChange={setQuery} placeholder="Mijoz ismi yoki telefoni..." />
      {filter === "ACTIVE" && (
        <div className="text-sm text-slate-600 px-1">
          Jami qarzdorlik: <b className="text-rose-600">{formatUZS(totalActive)}</b>
        </div>
      )}

      {list.length === 0 ? (
        <div className="bg-white rounded-2xl p-8 text-center text-sm text-slate-400 border border-slate-200/70">
          Ushbu bo&apos;limda nasiya yo&apos;q
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3 items-start">
          {list.map((d) => {
            const isOverdue = d.status === "OVERDUE" || (d.status !== "PAID" && d.due_date < localDate());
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

                {(d.payments || []).length > 0 && (
                  <div className="space-y-1 text-[11px] text-slate-500">
                    {d.payments!.map((p) => (
                      <div key={p.id} className="flex justify-between">
                        <span>
                          {localDate(p.paid_at)} · {p.payment_method === "CARD" ? "Karta" : "Naqd"} · {p.received_by_name}
                        </span>
                        <b className="text-emerald-700">+{formatUZS(p.amount)}</b>
                      </div>
                    ))}
                  </div>
                )}
                {d.id && d.status !== "PAID" && (
                  <button type="button" onClick={() => reschedule(d)} className="text-xs font-semibold text-blue-600">
                    Muddatni o&apos;zgartirish
                  </button>
                )}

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
                            {SMS_LABELS[s.status] ?? s.status}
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

      {more}

      {payingDebt && (
        <Sheet title={payingDebt.customer_name} onClose={() => setPayingDebt(null)}>
          <div className="text-sm">
            Qolgan qarz: <b className="text-rose-600">{formatUZS(payingDebt.remaining_amount)}</b>
          </div>
          <Field label="To'lov summasi (bo'lib to'lash mumkin)">
            <NumInput value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="!text-base font-bold" />
          </Field>
          <div className="flex gap-2">
            <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>
              Naqd
            </Chip>
            <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>
              Karta
            </Chip>
          </div>
          {amount > payingDebt.remaining_amount && <div className="text-xs font-semibold text-rose-600">To&apos;lov qarzdan katta</div>}
          <Btn disabled={busy || amount <= 0 || amount > payingDebt.remaining_amount} onClick={handlePay}>
            To&apos;lovni tasdiqlash
          </Btn>
        </Sheet>
      )}
    </div>
  );
}
