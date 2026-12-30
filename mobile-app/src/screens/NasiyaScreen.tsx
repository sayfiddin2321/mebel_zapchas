import { useEffect, useState } from "react";
import { CalendarClock, CheckCircle2, Clock, CloudDownload, MapPin, Phone } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalDebt } from "../lib/db";
import { api, type Page } from "../lib/api";
import { addDays, formatUZS, localDate, localDateTime, matchesSearch, parseNum, round2 } from "../lib/util";
import { useGsapStagger } from "../lib/motion";
import { ask, Avatar, Btn, Chip, Empty, Field, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";

const SMS_LABELS: Record<string, string> = { PENDING: "Kutilmoqda", SENDING: "Yuborilmoqda", SENT: "Yuborildi", FAILED: "Xato", CANCELLED: "Bekor" };
const MONTHS = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avg", "sen", "okt", "noy", "dek"];

type Filter = "ALL" | "OVERDUE" | "TODAY" | "PAID";

interface Props {
  onDataChanged: () => void;
  refreshTick: number;
}

const niceDate = (iso: string) => `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

function dueInfo(d: LocalDebt): { text: string; tone: string } {
  if (d.status === "PAID") return { text: "Yopilgan", tone: "bg-emerald-100 text-emerald-800" };
  const days = Math.round((Date.parse(d.due_date) - Date.parse(localDate())) / 86_400_000);
  if (days < 0) return { text: `${-days} kun o'tdi`, tone: "bg-rose-100 text-rose-800" };
  if (days === 0) return { text: "Bugun", tone: "bg-amber-200 text-amber-900" };
  return { text: `${days} kun qoldi`, tone: days <= 3 ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700" };
}

export default function NasiyaScreen({ onDataChanged, refreshTick }: Props) {
  const [debts, setDebts] = useState<LocalDebt[]>([]);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [query, setQuery] = useState("");
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [archiveRows, setArchiveRows] = useState<LocalDebt[] | null>(null);
  const { busy: loadingArchive, run: runArchive } = useBusy();
  const ref = useGsapStagger([]);

  useEffect(() => {
    db.debts.toArray().then((rows) => setDebts(rows.sort((a, b) => a.due_date.localeCompare(b.due_date))));
  }, [refreshTick]);

  const loadFullPaidArchive = () =>
    runArchive(async () => {
      const q = query.trim() ? `&search=${encodeURIComponent(query.trim())}` : "";
      const res = await api<Page<Record<string, unknown>>>(`/nasiya/debts/?status=PAID${q}`);
      const mapped: LocalDebt[] = (res.results || []).map((d) => ({
        client_uuid: String(d.client_uuid),
        id: Number(d.id),
        customer_name: String(d.customer_name || ""),
        customer_phone: String(d.customer_phone || ""),
        customer_address: String(d.customer_address || ""),
        sale_uuid: (d.sale_uuid as string | null) ?? null,
        items_summary: String(d.items_summary || ""),
        total_amount: Number(d.total_amount || 0),
        initial_payment: Number(d.initial_payment || 0),
        remaining_amount: Number(d.remaining_amount || 0),
        issued_date: String(d.issued_date || ""),
        due_date: String(d.due_date || ""),
        status: String(d.status || "PAID"),
        payments: (d.payments as LocalDebt["payments"]) || [],
        scheduled_sms: (d.scheduled_sms as LocalDebt["scheduled_sms"]) || [],
        synced: 1,
      }));
      setArchiveRows(mapped);
      toast(`Server arxividan ${mapped.length} ta yopilgan qarz yuklandi`);
    });

  const today = localDate();
  const active = debts.filter((d) => d.status !== "PAID" && d.status !== "CANCELLED");
  const groups: Record<Filter, LocalDebt[]> = {
    ALL: active,
    OVERDUE: active.filter((d) => d.due_date < today),
    TODAY: active.filter((d) => d.due_date === today),
    PAID: archiveRows ?? debts.filter((d) => d.status === "PAID"),
  };
  const sum = (rows: LocalDebt[]) => rows.reduce((a, d) => a + d.remaining_amount, 0);
  const found = groups[filter].filter((d) =>
    matchesSearch(`${d.customer_name} ${d.customer_phone} ${d.customer_address ?? ""} ${d.items_summary ?? ""}`, query)
  );
  const { shown, more } = useLimited(found, filter + query);
  const selected = (archiveRows ?? debts).find((d) => d.client_uuid === openUuid) ?? debts.find((d) => d.client_uuid === openUuid) ?? null;

  return (
    <div ref={ref} className="p-4 pt-1 pb-32 lg:pb-8 space-y-4">
      <section className="gsap-item hero p-5 lg:p-7">
        <div className="text-xs text-brand-100">Mijozlardagi jami nasiya</div>
        <div className="text-[34px] leading-tight font-bold tracking-tight mt-1">{formatUZS(sum(active))}</div>
        <div className="grid grid-cols-2 gap-2 mt-4 max-w-xl">
          <div className="rounded-2xl bg-white/10 p-3">
            <div className="text-xs text-brand-100">Muddati o&apos;tgan</div>
            <div className="text-sm font-bold mt-0.5">{formatUZS(sum(groups.OVERDUE))}</div>
          </div>
          <div className="rounded-2xl bg-white/10 p-3">
            <div className="text-xs text-brand-100">Bugungi muddat</div>
            <div className="text-sm font-bold mt-0.5">{formatUZS(sum(groups.TODAY))}</div>
          </div>
        </div>
      </section>

      <SearchBox value={query} onChange={setQuery} placeholder="Ism, telefon yoki manzil" />
      <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 lg:mx-0 lg:px-0">
        {([["ALL", "Faol"], ["OVERDUE", "Muddati o'tgan"], ["TODAY", "Bugun"], ["PAID", "Yopilgan"]] as Array<[Filter, string]>).map(([id, label]) => (
          <Chip key={id} active={filter === id} onClick={() => setFilter(id)}>
            {label} · {groups[id].length}
          </Chip>
        ))}
      </div>

      {filter === "PAID" && (
        <div className="flex items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-2xl p-3 text-xs text-emerald-900">
          <span>Barcha yopilgan qarzdorlar serverda abadiy saqlanadi.</span>
          <Btn small tone="green" disabled={loadingArchive} onClick={loadFullPaidArchive}>
            <CloudDownload className="w-3.5 h-3.5" /> {loadingArchive ? "Yuklanmoqda..." : "To'liq arxiv"}
          </Btn>
        </div>
      )}

      {shown.length === 0 ? (
        <Empty>Bu yerda nasiya yo&apos;q</Empty>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="overflow-x-auto thin-scroll">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-10">#</th>
                  <th className="py-3 px-3">Mijoz</th>
                  <th className="py-3 px-3">Manzil</th>
                  <th className="py-3 px-3 text-right">Jami qarz</th>
                  <th className="py-3 px-3 text-right">To&apos;langan</th>
                  <th className="py-3 px-3 text-right">Qolgan qarz</th>
                  <th className="py-3 px-3">Qaytarish sanasi</th>
                  <th className="py-3 pl-3 pr-4 text-right">Holat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {shown.map((d, idx) => {
                  const due = dueInfo(d);
                  const paid = Math.max(0, d.total_amount - d.remaining_amount);
                  const pct = d.total_amount ? Math.min(100, Math.round((paid / d.total_amount) * 100)) : 0;
                  return (
                    <tr
                      key={d.client_uuid}
                      onClick={() => setOpenUuid(d.client_uuid)}
                      className="hover:bg-brand-50/40 active:bg-brand-50/70 cursor-pointer transition"
                    >
                      <td className="py-3 pl-4 pr-2 text-xs font-semibold text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar name={d.customer_name} className="w-9 h-9 shrink-0 text-xs" />
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 leading-tight truncate">{d.customer_name}</div>
                            <div className="text-xs text-slate-500 tabular-nums">{d.customer_phone}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-600 max-w-[190px]">
                        {d.customer_address ? (
                          <span className="inline-flex items-center gap-1 line-clamp-2">
                            <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" /> {d.customer_address}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right text-xs font-semibold text-slate-600 tabular-nums whitespace-nowrap">
                        {formatUZS(d.total_amount)}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="text-xs font-semibold text-emerald-700 tabular-nums">{formatUZS(paid)}</div>
                        <div className="h-1.5 w-20 ml-auto mt-1 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full rounded-full bg-brand-500" style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatUZS(d.remaining_amount)}
                      </td>
                      <td className="py-3 px-3 text-xs font-semibold text-slate-700 whitespace-nowrap">
                        {niceDate(d.due_date)}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-bold ${due.tone}`}>{due.text}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {more}
      {selected && <DebtSheet debt={selected} onClose={() => setOpenUuid(null)} onDataChanged={onDataChanged} />}
    </div>
  );
}

function DebtSheet({ debt, onClose, onDataChanged }: { debt: LocalDebt; onClose: () => void; onDataChanged: () => void }) {
  const [pay, setPay] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const { busy, run } = useBusy();
  const amount = round2(parseNum(pay));
  const due = dueInfo(debt);
  const isOpen = debt.remaining_amount > 0 && debt.status !== "CANCELLED";

  const submit = () =>
    run(async () => {
      const uuid = debt.client_uuid;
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
      toast(`${formatUZS(amount)} qabul qilindi`);
      onClose();
      onDataChanged();
    });

  const reschedule = async () => {
    const date = await ask({ title: "Muddatni o'zgartirish", label: "Yangi qaytarish sanasi", type: "date", initial: addDays(7) });
    if (!date) return;
    run(async () => {
      await api(`/nasiya/debts/${debt.id}/reschedule/`, "POST", { due_date: date });
      toast("Muddat o'zgartirildi, SMS eslatmalar yangilandi");
      onDataChanged();
    });
  };

  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4 text-sm">
      <span className="text-slate-500 shrink-0">{label}</span>
      <span className="font-medium text-right">{value}</span>
    </div>
  );

  return (
    <Sheet title={debt.customer_name} onClose={onClose}>
      <div className="flex gap-2">
        <a href={`tel:${debt.customer_phone}`} className="flex-1 py-3 rounded-2xl bg-brand-50 text-brand-800 text-sm font-semibold flex items-center justify-center gap-2">
          <Phone className="w-4 h-4" /> Qo&apos;ng&apos;iroq
        </a>
        {isOpen && debt.id && (
          <button type="button" disabled={busy} onClick={reschedule} className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-700 text-sm font-semibold flex items-center justify-center gap-2">
            <CalendarClock className="w-4 h-4" /> Muddat
          </button>
        )}
      </div>

      <div className="space-y-2.5 rounded-2xl bg-slate-50 p-4">
        {row("Telefon", debt.customer_phone)}
        {row("Manzil", debt.customer_address || "Kiritilmagan")}
        {row("Berilgan sana", niceDate(debt.issued_date))}
        {row("Qaytarish sanasi", niceDate(debt.due_date))}
        {row("Holati", due.text)}
        {debt.items_summary && row("Tovarlar", debt.items_summary)}
        <div className="h-px bg-slate-200" />
        {row("Jami savdo", formatUZS(debt.total_amount))}
        {row("Boshida to'lagan", formatUZS(debt.initial_payment))}
        <div className="flex justify-between text-base font-bold">
          <span>Qolgan qarz</span>
          <span className={isOpen ? "text-rose-700" : "text-emerald-700"}>{formatUZS(debt.remaining_amount)}</span>
        </div>
      </div>

      {isOpen && (
        <div className="space-y-3">
          <Field label="To'lov summasi">
            <NumInput value={pay} onChange={(e) => setPay(e.target.value)} placeholder="0" className="!text-lg !font-bold" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Chip active={amount === debt.remaining_amount} onClick={() => setPay(String(debt.remaining_amount))}>
              To&apos;liq yopish
            </Chip>
            <Chip active={amount === round2(debt.remaining_amount / 2)} onClick={() => setPay(String(round2(debt.remaining_amount / 2)))}>
              Yarmi
            </Chip>
          </div>
          <div className="flex gap-2">
            <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>
              Naqd
            </Chip>
            <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>
              Karta
            </Chip>
          </div>
          {amount > debt.remaining_amount && <div className="text-xs font-semibold text-rose-600">To&apos;lov qarzdan katta</div>}
          <Btn disabled={busy || amount <= 0 || amount > debt.remaining_amount} onClick={submit}>
            To&apos;lovni qabul qilish
          </Btn>
        </div>
      )}

      {(debt.payments ?? []).length > 0 && (
        <section className="space-y-2">
          <h4 className="text-sm font-bold">To&apos;lovlar</h4>
          {debt.payments!.map((p) => (
            <div key={p.id} className="flex justify-between text-xs">
              <span className="text-slate-500">
                {localDateTime(p.paid_at)} · {p.payment_method === "CARD" ? "Karta" : "Naqd"} · {p.received_by_name}
              </span>
              <b className="text-emerald-700">+{formatUZS(p.amount)}</b>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h4 className="text-sm font-bold">SMS eslatmalar</h4>
        {(debt.scheduled_sms ?? []).length === 0 && <p className="text-xs text-slate-500">Internetga ulangach avtomatik rejalashtiriladi.</p>}
        {(debt.scheduled_sms ?? []).map((s) => (
          <div key={s.id ?? s.sms_type} className="flex items-center gap-2 text-xs">
            {s.status === "SENT" ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <Clock className="w-4 h-4 text-slate-400" />}
            <span className="flex-1">{s.sms_type_display || s.sms_type}</span>
            <span className={s.status === "FAILED" ? "text-rose-600 font-semibold" : "text-slate-500"}>{SMS_LABELS[s.status] ?? s.status}</span>
          </div>
        ))}
      </section>
    </Sheet>
  );
}
