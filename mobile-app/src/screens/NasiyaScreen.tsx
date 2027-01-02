import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Building2, CalendarClock, CheckCircle2, Clock, CloudDownload, MapPin, Phone, Truck } from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalDebt } from "../lib/db";
import { api, type Page } from "../lib/api";
import { addDays, formatUZS, localDate, localDateTime, matchesSearch, parseNum, round2 } from "../lib/util";
import { useGsapStagger } from "../lib/motion";
import { ask, Avatar, Btn, Chip, Empty, Field, NumInput, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";

const SMS_LABELS: Record<string, string> = { PENDING: "Kutilmoqda", SENDING: "Yuborilmoqda", SENT: "Yuborildi", FAILED: "Xato", CANCELLED: "Bekor" };
const MONTHS = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avg", "sen", "okt", "noy", "dek"];

type Filter = "ALL" | "OVERDUE" | "TODAY" | "PAID";
type DebtTab = "GIVEN" | "TAKEN";
type SupFilter = "DEBT" | "ALL" | "PAID";

interface SupplierRow {
  id: number;
  name: string;
  phone: string;
  company: string;
  balance: string;
  note?: string;
}

interface SupplierHistory {
  supplier: SupplierRow;
  stock_ins: Array<{ id: number; occurred_at: string; total_cost: string; paid_amount: string; debt_amount: string; note: string }>;
  payments: Array<{ id: number; paid_at: string; amount: string; payment_method: string; note: string; created_by_name: string }>;
}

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
  const [tab, setTab] = useState<DebtTab>("GIVEN");
  const [debts, setDebts] = useState<LocalDebt[]>([]);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [supFilter, setSupFilter] = useState<SupFilter>("DEBT");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [openSup, setOpenSup] = useState<SupplierRow | null>(null);
  const [query, setQuery] = useState("");
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [archiveRows, setArchiveRows] = useState<LocalDebt[] | null>(null);
  const { busy: loadingArchive, run: runArchive } = useBusy();
  const ref = useGsapStagger([]);

  const loadSuppliers = () => {
    api<Page<SupplierRow>>("/inventory/suppliers/?page_size=200")
      .then((res) => setSuppliers(res.results || []))
      .catch(() => undefined);
  };

  useEffect(() => {
    db.debts.toArray().then((rows) => setDebts(rows.sort((a, b) => a.due_date.localeCompare(b.due_date))));
    loadSuppliers();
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
  const customerTotal = sum(active);
  const supplierTotal = suppliers.reduce((a, s) => a + Math.max(0, Number(s.balance || 0)), 0);
  const netBalance = customerTotal - supplierTotal;

  const supGroups: Record<SupFilter, SupplierRow[]> = {
    DEBT: suppliers.filter((s) => Number(s.balance || 0) > 0).sort((a, b) => Number(b.balance) - Number(a.balance)),
    ALL: [...suppliers].sort((a, b) => Number(b.balance) - Number(a.balance)),
    PAID: suppliers.filter((s) => Number(s.balance || 0) <= 0),
  };
  const foundSuppliers = supGroups[supFilter].filter((s) => matchesSearch(`${s.name} ${s.phone} ${s.company}`, query));

  const found = groups[filter].filter((d) =>
    matchesSearch(`${d.customer_name} ${d.customer_phone} ${d.customer_address ?? ""} ${d.items_summary ?? ""}`, query)
  );
  const { shown, more } = useLimited(found, filter + query);
  const selected = (archiveRows ?? debts).find((d) => d.client_uuid === openUuid) ?? debts.find((d) => d.client_uuid === openUuid) ?? null;

  return (
    <div ref={ref} className="p-4 pt-1 pb-32 lg:pb-8 space-y-4">
      <section className="gsap-item hero p-5 lg:p-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-xs text-brand-100">
              {tab === "GIVEN" ? "Mijozlardan olinadigan (Do'kon bergan)" : "Ta'minotchilarga beriladigan (Do'kon olgan)"}
            </div>
            <div className="text-[32px] leading-tight font-bold tracking-tight mt-1 tabular-nums">
              {formatUZS(tab === "GIVEN" ? customerTotal : supplierTotal)}
            </div>
          </div>
          <div className="rounded-2xl bg-white/10 px-3.5 py-2 text-xs">
            <div className="text-brand-100">Sof qarz balansi</div>
            <div className="text-sm font-extrabold tabular-nums mt-0.5">
              {netBalance >= 0 ? "+" : ""}
              {formatUZS(netBalance)}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-4 max-w-2xl">
          <div className="rounded-2xl bg-white/10 p-3">
            <div className="text-xs text-brand-100">Biz bergan (mijozlar)</div>
            <div className="text-sm font-bold mt-0.5 tabular-nums">{formatUZS(customerTotal)}</div>
          </div>
          <div className="rounded-2xl bg-white/10 p-3">
            <div className="text-xs text-brand-100">Biz olgan (ta&apos;minotchi)</div>
            <div className="text-sm font-bold mt-0.5 tabular-nums">{formatUZS(supplierTotal)}</div>
          </div>
          <div className="rounded-2xl bg-white/10 p-3 col-span-2 sm:col-span-1">
            <div className="text-xs text-brand-100">Muddati o&apos;tgan / Bugun</div>
            <div className="text-sm font-bold mt-0.5 tabular-nums">
              {groups.OVERDUE.length} ta / {groups.TODAY.length} ta
            </div>
          </div>
        </div>
      </section>

      {/* 2 ta asosiy qarz bo'limi: Do'kon bergan vs Do'kon olgan */}
      <div className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-white border border-slate-200/80 shadow-sm">
        <button
          type="button"
          onClick={() => setTab("GIVEN")}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold transition ${
            tab === "GIVEN" ? "bg-brand-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"
          }`}
        >
          <ArrowUpRight className="w-4 h-4 shrink-0" />
          <span className="truncate">Do&apos;kon bergan ({active.length})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("TAKEN");
            loadSuppliers();
          }}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold transition ${
            tab === "TAKEN" ? "bg-slate-900 text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"
          }`}
        >
          <ArrowDownLeft className="w-4 h-4 shrink-0" />
          <span className="truncate">Do&apos;kon olgan ({supGroups.DEBT.length})</span>
        </button>
      </div>

      <SearchBox
        value={query}
        onChange={setQuery}
        placeholder={tab === "GIVEN" ? "Mijoz ismi, telefon yoki manzil..." : "Ta'minotchi nomi, firma yoki telefon..."}
      />

      {tab === "TAKEN" ? (
        <>
          <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 lg:mx-0 lg:px-0">
            {([["DEBT", "Qarzimiz bor"], ["ALL", "Barcha ta'minotchilar"], ["PAID", "Qarzsiz"]] as Array<[SupFilter, string]>).map(([id, label]) => (
              <Chip key={id} active={supFilter === id} onClick={() => setSupFilter(id)}>
                {label} · {supGroups[id].length}
              </Chip>
            ))}
          </div>
          {foundSuppliers.length === 0 ? (
            <Empty>Ta&apos;minotchilarga qarz topilmadi</Empty>
          ) : (
            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
              <div className="overflow-x-auto thin-scroll">
                <table className="w-full text-left border-collapse min-w-[600px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-3 pl-4 pr-2 w-10">#</th>
                      <th className="py-3 px-3">Ta&apos;minotchi / Baza</th>
                      <th className="py-3 px-3">Telefon</th>
                      <th className="py-3 px-3 text-right">Bizning qarzimiz</th>
                      <th className="py-3 pl-3 pr-4 text-right">Amal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {foundSuppliers.map((s, idx) => {
                      const bal = Number(s.balance || 0);
                      return (
                        <tr
                          key={s.id}
                          onClick={() => setOpenSup(s)}
                          className="hover:bg-brand-50/40 cursor-pointer transition"
                        >
                          <td className="py-3 pl-4 pr-2 text-xs font-semibold text-slate-400 tabular-nums">{idx + 1}</td>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2.5">
                              <span className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                                <Truck className="w-4 h-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 truncate">{s.name}</div>
                                {s.company && (
                                  <div className="text-xs text-slate-500 flex items-center gap-1 truncate">
                                    <Building2 className="w-3 h-3 shrink-0" /> {s.company}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{s.phone || "—"}</td>
                          <td className="py-3 px-3 text-right font-extrabold tabular-nums whitespace-nowrap">
                            <span className={bal > 0 ? "text-rose-700" : "text-emerald-700"}>{formatUZS(bal)}</span>
                          </td>
                          <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                            <span
                              className={`inline-block px-3 py-1 rounded-full text-xs font-bold ${
                                bal > 0 ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {bal > 0 ? "To'lash / Tarix" : "Yopilgan"}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {openSup && (
            <SupplierDebtSheet
              supplier={openSup}
              onClose={() => setOpenSup(null)}
              onDone={() => {
                setOpenSup(null);
                loadSuppliers();
                onDataChanged();
              }}
            />
          )}
        </>
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}

function SupplierDebtSheet({ supplier, onClose, onDone }: { supplier: SupplierRow; onClose: () => void; onDone: () => void }) {
  const [history, setHistory] = useState<SupplierHistory | null>(null);
  const [pay, setPay] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();
  const bal = Number(history?.supplier.balance ?? supplier.balance ?? 0);
  const amount = round2(parseNum(pay));

  useEffect(() => {
    api<SupplierHistory>(`/inventory/suppliers/${supplier.id}/history/`)
      .then(setHistory)
      .catch(() => undefined);
  }, [supplier.id]);

  const submitPay = () =>
    run(async () => {
      if (amount <= 0) throw new Error("To'lov summasini kiriting");
      await api(`/inventory/suppliers/${supplier.id}/pay/`, "POST", {
        amount,
        payment_method: method,
        note: note.trim() || "Ta'minotchi qarziga to'lov",
      });
      toast(`${formatUZS(amount)} ta'minotchiga to'landi`);
      onDone();
    });

  return (
    <Sheet title={`${supplier.name} (Do'kon qarzi)`} onClose={onClose}>
      {supplier.phone && (
        <a href={`tel:${supplier.phone}`} className="w-full py-3 rounded-2xl bg-brand-50 text-brand-800 text-sm font-semibold flex items-center justify-center gap-2">
          <Phone className="w-4 h-4" /> Qo&apos;ng&apos;iroq: {supplier.phone}
        </a>
      )}
      <div className="rounded-2xl bg-slate-50 p-4 flex items-center justify-between">
        <div>
          <div className="text-xs text-slate-500">Ta&apos;minotchiga qolgan qarzimiz</div>
          {supplier.company && <div className="text-xs font-semibold text-slate-600 mt-0.5">{supplier.company}</div>}
        </div>
        <div className={`text-xl font-extrabold tabular-nums ${bal > 0 ? "text-rose-700" : "text-emerald-700"}`}>{formatUZS(bal)}</div>
      </div>

      {bal > 0 && (
        <div className="space-y-2.5 p-3.5 rounded-2xl border border-slate-200 bg-white">
          <Field label="To'lov summasi (kassadan chiqadi)">
            <NumInput value={pay} onChange={(e) => setPay(e.target.value)} placeholder="0" className="!text-lg !font-bold" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Chip active={amount === bal} onClick={() => setPay(String(bal))}>
              To&apos;liq yopish
            </Chip>
            <Chip active={amount === round2(bal / 2)} onClick={() => setPay(String(round2(bal / 2)))}>
              Yarmi
            </Chip>
          </div>
          <div className="flex gap-2">
            <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>
              Naqd kassadan
            </Chip>
            <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>
              Karta hisobidan
            </Chip>
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Izoh (ixtiyoriy)"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
          />
          <Btn disabled={busy || amount <= 0} onClick={submitPay}>
            {busy ? "Saqlanmoqda..." : "Qarz to'lash"}
          </Btn>
        </div>
      )}

      {(history?.stock_ins ?? []).length > 0 && (
        <section className="space-y-2">
          <h4 className="text-sm font-bold">Oxirgi kirimlar (tovar olish)</h4>
          {history!.stock_ins.slice(0, 10).map((st) => (
            <div key={st.id} className="p-2.5 rounded-xl bg-slate-50 text-xs flex justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-800">{localDateTime(st.occurred_at)}</div>
                <div className="text-slate-500">To&apos;langan: {formatUZS(st.paid_amount)} · Qarz: {formatUZS(st.debt_amount)}</div>
              </div>
              <b className="text-slate-900 tabular-nums shrink-0">{formatUZS(st.total_cost)}</b>
            </div>
          ))}
        </section>
      )}

      {(history?.payments ?? []).length > 0 && (
        <section className="space-y-2">
          <h4 className="text-sm font-bold">Qilingan to&apos;lovlar tarixi</h4>
          {history!.payments.slice(0, 10).map((p) => (
            <div key={p.id} className="flex justify-between text-xs">
              <span className="text-slate-500">
                {localDateTime(p.paid_at)} · {p.payment_method === "CARD" ? "Karta" : "Naqd"}
              </span>
              <b className="text-emerald-700">-{formatUZS(p.amount)}</b>
            </div>
          ))}
        </section>
      )}
    </Sheet>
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
