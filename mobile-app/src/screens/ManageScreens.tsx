import { useCallback, useEffect, useRef, useState } from "react";
import { FileDown, FileSpreadsheet, Mic, MicOff, Printer, RotateCcw, Send, Sparkles, Trash2, Undo2 } from "lucide-react";
import { useItemLines } from "../components/ItemLines";
import PrinterSettingsPanel from "../components/PrinterSettingsPanel";
import TelegramWatchdogCard from "../components/TelegramWatchdogCard";
import { db, enqueueUpsert, makeUuid, type LocalCustomer, type LocalProduct, type LocalSupplier } from "../lib/db";
import { api, apiRaw, type Page } from "../lib/api";
import { can, getShopMeta, type AuthUser, type Permission } from "../lib/sync";
import { saveBlob } from "../lib/files";
import { printZReport } from "../lib/printer";
import { addDays, formatUZS, localDate, localDateTime, localTime, matchesSearch, normalizePhone, parseNum } from "../lib/util";
import { ask, Avatar, Btn, cardCls, Chip, confirmAsk, Empty, Field, inputCls, NumInput, ScreenHeader, SearchBox, Sheet, toast, toastError, useBusy, useLimited } from "../components/ui";
import { Stat, type PageProps } from "./CashScreens";

/* ---------------- Mijozlar ---------------- */
export function CustomersScreen({ user, onBack, onDataChanged, refreshTick }: PageProps) {
  const [rows, setRows] = useState<LocalCustomer[]>([]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<LocalCustomer | "new" | null>(null);
  useEffect(() => { db.customers.orderBy("full_name").toArray().then(setRows); }, [refreshTick]);
  const filtered = rows.filter((c) => matchesSearch(`${c.full_name} ${c.phone} ${c.address}`, query));
  const { shown, more } = useLimited(filtered, query);
  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <ScreenHeader title="Mijozlar" onBack={onBack}><Btn small onClick={() => setEditing("new")}>+ Yangi</Btn></ScreenHeader>
      <SearchBox value={query} onChange={setQuery} placeholder="Ism yoki telefon..." />
      {filtered.length === 0 && <Empty>Mijoz topilmadi</Empty>}
      <div className="grid gap-2 lg:grid-cols-2">
        {shown.map((c) => (
          <button key={c.client_uuid} type="button" onClick={() => setEditing(c)} className={`${cardCls} !py-3 text-left flex justify-between gap-3 text-sm`}>
            <span className="flex items-center gap-3 min-w-0"><Avatar name={c.full_name} /><span className="min-w-0"><b>{c.full_name}</b><span className="block text-xs text-slate-500">{c.phone}{c.price_type === "WHOLESALE" && " · ulgurji"}</span>{c.address && <span className="block text-xs text-slate-400 truncate">{c.address}</span>}</span></span>
            {c.active_debt > 0 && <b className="text-rose-600 shrink-0">{formatUZS(c.active_debt)}</b>}
          </button>
        ))}
      </div>
      {more}
      {editing && (
        <CustomerSheet user={user} customer={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); onDataChanged(); }} />
      )}
    </div>
  );
}

function CustomerSheet({ user, customer, onClose, onDone }: { user: AuthUser; customer: LocalCustomer | null; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({
    full_name: customer?.full_name ?? "", phone: customer?.phone ?? "+998", address: customer?.address ?? "",
    price_type: customer?.price_type ?? "RETAIL", credit_limit: String(customer?.credit_limit || ""),
  });
  const { busy, run } = useBusy();
  const terms = can(user, "can_give_discount");
  const save = () => run(async () => {
    const cleanPhone = normalizePhone(form.phone);
    if (!cleanPhone) throw new Error("Telefon raqamini to'liq kiriting (+998...)");
    const uuid = customer?.client_uuid ?? makeUuid();
    const payload: Record<string, unknown> = {
      full_name: form.full_name.trim(),
      phone: cleanPhone,
      address: form.address.trim(),
      ...(terms ? { price_type: form.price_type, credit_limit: parseNum(form.credit_limit) } : {}),
    };
    await db.transaction("rw", [db.customers, db.sync_queue], async () => {
      await db.customers.put({
        client_uuid: uuid,
        id: customer?.id,
        full_name: form.full_name.trim(),
        phone: cleanPhone,
        address: form.address.trim(),
        price_type: terms ? form.price_type : (customer?.price_type ?? "RETAIL"),
        credit_limit: terms ? parseNum(form.credit_limit) : (customer?.credit_limit ?? 0),
        active_debt: customer?.active_debt ?? 0,
      });
      await enqueueUpsert(uuid, "customer_upsert", payload);
    });
    toast(navigator.onLine ? "Mijoz saqlandi" : "Mijoz offline saqlandi");
    onDone();
  });
  return (
    <Sheet title={customer ? customer.full_name : "Yangi mijoz"} onClose={onClose}>
      <Field label="Ism-familiya"><input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className={inputCls} /></Field>
      <Field label="Telefon"><input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inputCls} /></Field>
      <Field label="Manzil"><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className={inputCls} /></Field>
      {terms && (
        <>
          <div className="flex gap-2">
            <Chip active={form.price_type === "RETAIL"} onClick={() => setForm({ ...form, price_type: "RETAIL" })}>Chakana narx</Chip>
            <Chip active={form.price_type === "WHOLESALE"} onClick={() => setForm({ ...form, price_type: "WHOLESALE" })}>Ulgurji narx</Chip>
          </div>
          <Field label="Nasiya limiti (bo'sh: cheklanmagan)"><NumInput value={form.credit_limit} onChange={(e) => setForm({ ...form, credit_limit: e.target.value })} /></Field>
        </>
      )}
      <Btn disabled={busy || !form.full_name.trim()} onClick={save}>Saqlash</Btn>
    </Sheet>
  );
}

/* ---------------- Ta'minotchilar ---------------- */
interface SupplierHistory {
  stock_ins: Array<{ id: number; total_cost: string; debt_amount: string; occurred_at: string }>;
  returns: Array<{ id: number; amount: string; refund_amount: string; occurred_at: string; items: Array<{ product_name: string; quantity: string; unit_name: string }> }>;
  payments: Array<{ id: number; amount: string; paid_at: string; payment_method: string }>;
}

export function SuppliersScreen({ user, onBack, onDataChanged, refreshTick }: PageProps) {
  const [rows, setRows] = useState<LocalSupplier[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<LocalSupplier | "new" | null>(null);
  useEffect(() => { db.suppliers.orderBy("name").toArray().then(setRows); }, [refreshTick]);
  const filtered = rows.filter((s) => matchesSearch(`${s.name} ${s.phone} ${s.company}`, query));
  const total = rows.reduce((s, r) => s + Math.max(0, r.balance), 0);
  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <ScreenHeader title="Ta'minotchilar" onBack={onBack}><Btn small onClick={() => setSelected("new")}>+ Yangi</Btn></ScreenHeader>
      <Stat label="Ta'minotchilarga jami qarzimiz" value={formatUZS(total)} tone={total > 0 ? "text-rose-600" : ""} />
      <SearchBox value={query} onChange={setQuery} placeholder="Ta'minotchi nomi, telefon yoki kompaniya..." />
      {filtered.length === 0 && <Empty>Ta&apos;minotchi topilmadi</Empty>}
      <div className="grid gap-2 lg:grid-cols-2">
        {filtered.map((s) => (
          <button key={s.client_uuid} type="button" onClick={() => setSelected(s)} className={`${cardCls} !py-3 text-left flex justify-between gap-3 text-sm`}>
            <span><b>{s.name}</b><span className="block text-xs text-slate-500">{s.phone}</span></span>
            <b className={`text-right ${s.balance > 0 ? "text-rose-600" : "text-emerald-700"}`}>{s.balance > 0 ? formatUZS(s.balance) : s.balance < 0 ? <>{formatUZS(-s.balance)}<span className="block text-xs font-medium">bizga qarzi</span></> : "Qarz yo'q"}</b>
          </button>
        ))}
      </div>
      {selected && (
        <SupplierSheet user={user} supplier={selected === "new" ? null : selected} onClose={() => setSelected(null)} onDone={() => { setSelected(null); onDataChanged(); }} />
      )}
    </div>
  );
}

function SupplierSheet({ user, supplier, onClose, onDone }: { user: AuthUser; supplier: LocalSupplier | null; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ name: supplier?.name ?? "", phone: supplier?.phone ?? "", company: supplier?.company ?? "" });
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [history, setHistory] = useState<SupplierHistory | null>(null);
  const [returning, setReturning] = useState(false);
  const { busy, run } = useBusy();
  useEffect(() => { if (supplier?.id) api<SupplierHistory>(`/inventory/suppliers/${supplier.id}/history/`).then(setHistory).catch(() => undefined); }, [supplier]);
  const save = () => run(async () => {
    const uuid = supplier?.client_uuid ?? makeUuid();
    const payload = { name: form.name.trim(), phone: form.phone.trim(), company: form.company.trim() };
    await db.transaction("rw", [db.suppliers, db.sync_queue], async () => {
      await db.suppliers.put({
        client_uuid: uuid,
        id: supplier?.id,
        name: payload.name,
        phone: payload.phone,
        company: payload.company,
        balance: supplier?.balance ?? 0,
      });
      await enqueueUpsert(uuid, "supplier_upsert", payload);
    });
    toast(navigator.onLine ? "Ta'minotchi saqlandi" : "Ta'minotchi offline saqlandi");
    onDone();
  });
  const pay = () => run(async () => {
    if (!supplier?.id) throw new Error("Avval internetga ulanib sinxronlang");
    await api(`/inventory/suppliers/${supplier.id}/pay/`, "POST", { amount: parseNum(amount), payment_method: method });
    toast("To'lov yozildi, kassadan chiqarildi");
    onDone();
  });
  if (supplier?.id && returning) return <SupplierReturnSheet user={user} supplier={supplier} onClose={() => setReturning(false)} onDone={onDone} />;
  return (
    <Sheet title={supplier ? supplier.name : "Yangi ta'minotchi"} onClose={onClose}>
      {supplier && supplier.balance < 0 && <div className="p-3 rounded-2xl bg-emerald-50 text-sm">Ta&apos;minotchining bizga qarzi: <b className="text-emerald-800">{formatUZS(-supplier.balance)}</b></div>}
      {supplier?.id && <Btn tone="gray" onClick={() => setReturning(true)}><Undo2 className="w-4 h-4" /> Tovarni qaytarish</Btn>}
      {supplier?.id && supplier.balance > 0 && can(user, "can_manage_expenses") && (
        <div className="p-3 rounded-2xl bg-rose-50 space-y-2.5">
          <div className="text-sm">Qarzimiz: <b className="text-rose-700">{formatUZS(supplier.balance)}</b></div>
          <NumInput aria-label="To'lov summasi" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="To'lov summasi" />
          <div className="flex gap-2">
            <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>Naqd</Chip>
            <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>Karta</Chip>
          </div>
          <Btn disabled={busy || parseNum(amount) <= 0} onClick={pay}>To&apos;lash</Btn>
        </div>
      )}
      <Field label="Nomi"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} /></Field>
      <Field label="Telefon"><input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inputCls} /></Field>
      <Field label="Kompaniya"><input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} className={inputCls} /></Field>
      <Btn tone={supplier ? "gray" : "blue"} disabled={busy || !form.name.trim()} onClick={save}>Saqlash</Btn>
      {history && (
        <div className="text-xs space-y-1.5 pt-2 border-t border-slate-100">
          {history.stock_ins.map((s) => (
            <div key={`s${s.id}`} className="flex justify-between"><span>{localDate(s.occurred_at)} kirim</span><span>{formatUZS(s.total_cost)}{Number(s.debt_amount) > 0 && ` (qarz ${formatUZS(s.debt_amount)})`}</span></div>
          ))}
          {history.returns.map((r) => (
            <div key={`r${r.id}`} className="flex justify-between gap-3 text-amber-800"><span>{localDate(r.occurred_at)} qaytarildi: {r.items.map((i) => `${i.product_name} ${Number(i.quantity)} ${i.unit_name}`).join(", ")}</span><span className="shrink-0">{formatUZS(r.amount)}</span></div>
          ))}
          {history.payments.map((p) => (
            <div key={`p${p.id}`} className="flex justify-between text-emerald-700"><span>{localDate(p.paid_at)} to&apos;lov</span><span>{formatUZS(p.amount)}</span></div>
          ))}
        </div>
      )}
    </Sheet>
  );
}

function SupplierReturnSheet({ user, supplier, onClose, onDone }: { user: AuthUser; supplier: LocalSupplier; onClose: () => void; onDone: () => void }) {
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [money, setMoney] = useState(false);
  const [refund, setRefund] = useState<string | null>(null);
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [note, setNote] = useState("");
  const [uuid] = useState(makeUuid);
  const { lines, total, editor } = useItemLines(products);
  const { busy, run } = useBusy();
  useEffect(() => { db.products.orderBy("name").toArray().then(setProducts); }, []);

  const refundNum = !money ? 0 : refund === null ? total : parseNum(refund);
  const left = supplier.balance - (total - refundNum);
  const short = lines.find((l) => l.qtyNum * l.multiplier > l.product.stock_qty);
  const problem = lines.some((l) => l.qtyNum <= 0 || l.costNum <= 0)
    ? "Miqdor va kelish narxini kiriting"
    : short
      ? `${short.product.name}: omborda ${short.product.stock_qty} ${short.product.base_unit_name} bor`
      : lines.some((l) => !l.product.id)
        ? "Yangi tovar hali serverga yuborilmagan. Avval sinxronlang"
        : refundNum > total
          ? "Qaytgan pul tovar summasidan katta"
          : "";

  const save = () => run(async () => {
    await api(`/inventory/suppliers/${supplier.id}/return/`, "POST", {
      client_uuid: uuid, refund_amount: refundNum, refund_method: method, note: note.trim(),
      items: lines.map((l) => ({ product: l.product.id, unit: l.unitId, quantity: l.qtyNum, unit_cost: l.costNum })),
    });
    toast("Tovar qaytarildi, ombordan chiqarildi");
    onDone();
  });

  return (
    <Sheet title={`Qaytarish: ${supplier.name}`} onClose={onClose}>
      {editor}
      {lines.length > 0 && (
        <>
          {can(user, "can_manage_expenses") && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-slate-100">
              {[false, true].map((value) => (
                <button key={String(value)} type="button" onClick={() => setMoney(value)} className={`py-2.5 rounded-xl text-sm font-semibold transition ${money === value ? "bg-white text-brand-800 shadow-sm" : "text-slate-500"}`}>
                  {value ? "Pul qaytardi" : "Qarzdan ayirish"}
                </button>
              ))}
            </div>
          )}
          {money && (
            <div className="space-y-2.5">
              <Field label="Qaytgan pul"><NumInput value={refund ?? String(total)} onChange={(e) => setRefund(e.target.value)} /></Field>
              <div className="flex gap-2">
                <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>Naqd</Chip>
                <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>Karta</Chip>
              </div>
            </div>
          )}
          <Field label="Sababi"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Masalan: brak, singan" className={inputCls} /></Field>
          <div className="rounded-2xl bg-slate-50 p-4 space-y-1.5 text-sm">
            <div className="flex justify-between"><span className="text-slate-500">Qaytariladigan tovar</span><b>{formatUZS(total)}</b></div>
            <div className="flex justify-between"><span className="text-slate-500">Hozirgi qarzimiz</span><span>{formatUZS(Math.max(0, supplier.balance))}</span></div>
            <div className="flex justify-between font-bold"><span>{left < 0 ? "Ta'minotchi bizga qarz bo'ladi" : "Qaytargandan keyin qarzimiz"}</span><span className={left < 0 ? "text-emerald-700" : ""}>{formatUZS(Math.abs(left))}</span></div>
          </div>
        </>
      )}
      {problem && <div className="text-xs font-semibold text-rose-600">{problem}</div>}
      <Btn disabled={busy || !lines.length || Boolean(problem)} onClick={save}>{busy ? "Saqlanmoqda..." : "Qaytarish"}</Btn>
    </Sheet>
  );
}

/* ---------------- Xodimlar ---------------- */
interface Staff extends AuthUser { is_active: boolean }
interface Profile { id: number; user: number; position: string; salary_type: string; base_salary: string; work_start_time: string; work_end_time: string }
interface PayrollRow { employee_id: number; full_name: string; days_present: number; late_days: number; worked_hours: number; earned: number; bonuses: number; fines: number; advances: number; paid: number; remaining_salary: number }
interface PayrollTxRow { id: number; employee_name: string; tx_type: string; amount: string; year: number; month: number; note: string; created_at: string }
interface AttendanceRow { id: number; employee_name: string; date: string; check_in: string | null; check_out: string | null; late_minutes: number; is_approved: boolean }

const PERMS: Array<[Permission, string]> = [
  ["can_sell", "Savdo qilish"], ["can_manage_nasiya", "Nasiya berish va to'lov olish"], ["can_give_discount", "Chegirma va narx o'zgartirish"],
  ["can_stock_in", "Kirim qilish"], ["can_manage_products", "Mahsulotlarni boshqarish"], ["can_view_cost_price", "Kelish narxini ko'rish"],
  ["can_manage_expenses", "Xarajat va kassa"], ["can_view_reports", "Hisobot va foydani ko'rish"],
];

export function StaffScreen({ onBack, refreshTick, user, onDataChanged }: PageProps) {
  const [tab, setTab] = useState<"staff" | "attendance" | "payroll">("staff");
  const [staff, setStaff] = useState<Staff[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRow[]>([]);
  const [payroll, setPayroll] = useState<PayrollRow[]>([]);
  const [payrollTxs, setPayrollTxs] = useState<PayrollTxRow[]>([]);
  const [month, setMonth] = useState(localDate().slice(0, 7));
  const [editing, setEditing] = useState<Staff | "new" | null>(null);
  const [paying, setPaying] = useState<PayrollRow | null>(null);
  const { busy, run } = useBusy();

  const load = useCallback(async () => {
    try {
      const [year, mon] = month.split("-").map(Number);
      const [s, p, a, pay, txs] = await Promise.all([
        api<Page<Staff>>("/auth/staff/"),
        api<Page<Profile>>("/hr/profiles/"),
        api<Page<AttendanceRow>>("/hr/attendance/"),
        api<{ employees: PayrollRow[] }>(`/hr/payroll-summary/?year=${year}&month=${mon}`),
        api<Page<PayrollTxRow>>(`/hr/payroll-transactions/?year=${year}&month=${mon}`),
      ]);
      setStaff(s.results.filter((x) => x.role === "EMPLOYEE"));
      setProfiles(p.results);
      setAttendance(a.results);
      setPayroll(pay.employees);
      setPayrollTxs(txs.results || []);
    } catch (err) {
      toastError(err);
    }
  }, [month]);
  useEffect(() => void load(), [load, refreshTick]);

  const approve = (id: number) => run(async () => { await api(`/hr/attendance/${id}/approve/`, "POST", {}); await load(); });
  const cancelTx = async (tx: PayrollTxRow) => {
    if (!(await confirmAsk("Oylik yozuvi bekor qilinsinmi?", `${tx.employee_name}: ${formatUZS(Number(tx.amount))} qaytariladi.`))) return;
    run(async () => {
      await api(`/hr/payroll-transactions/${tx.id}/`, "DELETE");
      toast("Bekor qilindi");
      await load();
      onDataChanged();
    });
  };
  const exportPayroll = () =>
    run(async () => {
      const res = await apiRaw("/reports/export/?type=payroll&file_format=xlsx");
      saveBlob(await res.blob(), `oyliklar_${month}.xlsx`);
      toast("Oyliklar Excelga yuklandi");
    });

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-4xl">
      <ScreenHeader title="Xodimlar" onBack={onBack}>
        {tab === "staff" && <Btn small onClick={() => setEditing("new")}>+ Yangi</Btn>}
        {tab === "payroll" && (
          <Btn small tone="gray" disabled={busy} onClick={exportPayroll}>
            <FileDown className="w-4 h-4" /> Excel
          </Btn>
        )}
      </ScreenHeader>
      <div className="flex gap-2">
        <Chip active={tab === "staff"} onClick={() => setTab("staff")}>Ro&apos;yxat</Chip>
        <Chip active={tab === "attendance"} onClick={() => setTab("attendance")}>Davomat</Chip>
        <Chip active={tab === "payroll"} onClick={() => setTab("payroll")}>Oylik</Chip>
      </div>
      {tab === "staff" && (staff.length === 0 ? <Empty>Hali xodim qo&apos;shilmagan</Empty> : staff.map((s) => (
        <button key={s.id} type="button" onClick={() => setEditing(s)} className={`${cardCls} w-full text-left !py-3 flex items-center gap-3 text-sm ${s.is_active ? "" : "opacity-50"}`}>
          <Avatar name={s.full_name} />
          <span className="flex-1 min-w-0"><b>{s.full_name}</b><span className="block text-xs text-slate-500">{s.phone} · {profiles.find((p) => p.user === s.id)?.position ?? "Lavozim yo'q"}</span></span>
          <span className="text-xs text-slate-500">{s.is_active ? "Faol" : "Bloklangan"}</span>
        </button>
      )))}
      {tab === "attendance" && (attendance.length === 0 ? <Empty>Davomat yozuvi yo&apos;q</Empty> : attendance.map((a) => (
        <div key={a.id} className={`${cardCls} !py-3 flex items-center justify-between gap-3 text-sm`}>
          <span>
            <b>{a.employee_name}</b>
            <span className="block text-xs text-slate-500">{a.date} · {localTime(a.check_in)} – {localTime(a.check_out)}{a.late_minutes > 5 && <span className="text-rose-600"> · {a.late_minutes} daq. kech</span>}</span>
          </span>
          {a.is_approved ? <span className="text-xs text-emerald-700 font-semibold">Tasdiqlangan</span> : <Btn small disabled={busy} onClick={() => approve(a.id)}>Tasdiqlash</Btn>}
        </div>
      )))}
      {tab === "payroll" && (
        <>
          <input aria-label="Oy" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className={inputCls} />
          {payroll.map((p) => (
            <div key={p.employee_id} className={`${cardCls} space-y-2 text-sm`}>
              <div className="flex items-center gap-3">
                <Avatar name={p.full_name} />
                <div className="flex-1 min-w-0"><b>{p.full_name}</b><div className="text-xs text-slate-500">{p.days_present} kun ishlagan, {p.late_days} kun kechikkan</div></div>
                <div className="text-right"><div className="text-xs text-slate-500">Berilishi kerak</div><b className="text-brand-700">{formatUZS(p.remaining_salary)}</b></div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 rounded-xl bg-slate-50 p-3 text-xs">
                {([["Hisoblandi", p.earned], ["Bonus", p.bonuses], ["Jarima", p.fines], ["Avans berildi", p.advances], ["Oylik berildi", p.paid]] as const).map(([l, v]) => (
                  <div key={l}><span className="text-slate-500">{l}</span><div className="font-semibold">{formatUZS(v)}</div></div>
                ))}
                <div><span className="text-slate-500">Ish vaqti</span><div className="font-semibold">{p.worked_hours} soat</div></div>
              </div>
              <Btn small onClick={() => setPaying(p)}>Pul berish, bonus, jarima</Btn>
            </div>
          ))}
          {payrollTxs.length > 0 && (
            <div className={`${cardCls} space-y-2`}>
              <div className="text-sm font-bold">Shu oydagi oylik va avanslar tarixi</div>
              {payrollTxs.map((tx) => (
                <div key={tx.id} className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-100 last:border-0 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">{tx.employee_name} · {TX[tx.tx_type] ?? tx.tx_type}</div>
                    <div className="text-slate-500 truncate">{localDateTime(tx.created_at)}{tx.note && ` · ${tx.note}`}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-bold text-slate-900">{formatUZS(Number(tx.amount))}</div>
                    <button type="button" onClick={() => cancelTx(tx)} className="text-[11px] text-rose-500 underline">Bekor qilish</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {editing && (
        <StaffSheet
          staff={editing === "new" ? null : editing}
          profile={editing === "new" ? null : profiles.find((p) => p.user === editing.id) ?? null}
          onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); void load(); }}
        />
      )}
      {paying && <PayrollSheet row={paying} month={month} onClose={() => setPaying(null)} onDone={() => { setPaying(null); void load(); onDataChanged(); }} />}
      <p className="text-xs text-slate-400">{user.shop_name}: oylik va avans tanlangan kassadan (Naqd yoki Karta) chiqim sifatida yoziladi.</p>
    </div>
  );
}

function StaffSheet({ staff, profile, onClose, onDone }: { staff: Staff | null; profile: Profile | null; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({
    full_name: staff?.full_name ?? "", phone: staff?.phone ?? "+998", password: "",
    position: profile?.position ?? "Sotuvchi", salary_type: profile?.salary_type ?? "MONTHLY", base_salary: profile ? String(Number(profile.base_salary)) : "",
    start: profile?.work_start_time.slice(0, 5) ?? "09:00", end: profile?.work_end_time.slice(0, 5) ?? "18:00",
  });
  const [perms, setPerms] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(PERMS.map(([key]) => [key, staff ? Boolean(staff[key]) : key === "can_sell" || key === "can_manage_nasiya"]))
  );
  const { busy, run } = useBusy();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const save = () => run(async () => {
    const body = { full_name: form.full_name.trim(), phone: form.phone, ...perms, ...(form.password ? { password: form.password } : {}) };
    const saved = staff ? await api<Staff>(`/auth/staff/${staff.id}/`, "PATCH", body) : await api<Staff>("/auth/staff/", "POST", body);
    const job = { user: saved.id, position: form.position, salary_type: form.salary_type, base_salary: parseNum(form.base_salary), work_start_time: form.start, work_end_time: form.end };
    if (profile) await api(`/hr/profiles/${profile.id}/`, "PATCH", job);
    else await api("/hr/profiles/", "POST", job);
    toast("Xodim saqlandi");
    onDone();
  });
  const toggle = async () => {
    if (staff!.is_active && !(await confirmAsk("Xodim bloklansinmi?", `${staff!.full_name} tizimga kira olmaydi.`))) return;
    run(async () => { await api(`/auth/staff/${staff!.id}/`, "PATCH", { is_active: !staff!.is_active }); onDone(); });
  };

  return (
    <Sheet title={staff ? staff.full_name : "Yangi xodim"} onClose={onClose}>
      <Field label="Ism-familiya"><input value={form.full_name} onChange={set("full_name")} className={inputCls} /></Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Telefon (login)"><input type="tel" value={form.phone} onChange={set("phone")} className={inputCls} /></Field>
        <Field label={staff ? "Yangi parol (ixtiyoriy)" : "Parol (kamida 6)"}><input type="password" autoComplete="new-password" value={form.password} onChange={set("password")} className={inputCls} /></Field>
        <Field label="Lavozimi"><input value={form.position} onChange={set("position")} className={inputCls} /></Field>
        <Field label="Oylik turi">
          <select value={form.salary_type} onChange={set("salary_type")} className={inputCls}><option value="MONTHLY">Oylik</option><option value="DAILY">Kunbay</option><option value="HOURLY">Soatbay</option></select>
        </Field>
        <Field label="Stavka (so'm)"><NumInput value={form.base_salary} onChange={set("base_salary")} /></Field>
        <div className="grid grid-cols-2 gap-1.5">
          <Field label="Boshlanishi"><input type="time" value={form.start} onChange={set("start")} className={`${inputCls} !px-2`} /></Field>
          <Field label="Tugashi"><input type="time" value={form.end} onChange={set("end")} className={`${inputCls} !px-2`} /></Field>
        </div>
      </div>
      <div className="space-y-2 pt-2 border-t border-slate-100">
        <div className="text-xs font-bold text-slate-500">Ruxsatlar</div>
        {PERMS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2.5 text-sm">
            <input type="checkbox" checked={perms[key]} onChange={(e) => setPerms({ ...perms, [key]: e.target.checked })} className="w-4 h-4" /> {label}
          </label>
        ))}
      </div>
      <Btn disabled={busy || !form.full_name.trim() || (!staff && form.password.length < 6)} onClick={save}>{busy ? "Saqlanmoqda..." : "Saqlash"}</Btn>
      {staff && <Btn tone={staff.is_active ? "red" : "green"} disabled={busy} onClick={toggle}>{staff.is_active ? "Bloklash" : "Faollashtirish"}</Btn>}
    </Sheet>
  );
}

const TX: Record<string, string> = { ADVANCE: "Avans", SALARY_PAYMENT: "Oylik to'lovi", BONUS: "Bonus", FINE: "Jarima" };

function PayrollSheet({ row, month, onClose, onDone }: { row: PayrollRow; month: string; onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState("ADVANCE");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();
  const [year, mon] = month.split("-").map(Number);
  const isPayout = type === "ADVANCE" || type === "SALARY_PAYMENT";
  const save = () => run(async () => {
    await api("/hr/payroll-transactions/", "POST", {
      employee: row.employee_id,
      tx_type: type,
      amount: parseNum(amount),
      year,
      month: mon,
      note,
      ...(isPayout ? { payment_method: method } : {}),
    });
    toast(`${TX[type]} yozildi`);
    onDone();
  });
  return (
    <Sheet title={row.full_name} onClose={onClose}>
      <div className="text-sm">Qolgan oylik: <b>{formatUZS(row.remaining_salary)}</b></div>
      <div className="flex flex-wrap gap-2">{Object.entries(TX).map(([k, l]) => <Chip key={k} active={type === k} onClick={() => setType(k)}>{l}</Chip>)}</div>
      {isPayout && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-600">Qaysi kassadan beriladi?</span>
          <div className="flex gap-1.5">
            <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>Naqd</Chip>
            <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>Karta</Chip>
          </div>
        </div>
      )}
      <Field label="Summa"><NumInput value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Izoh"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
      <Btn disabled={busy || parseNum(amount) <= 0} onClick={save}>Saqlash</Btn>
    </Sheet>
  );
}

/* ---------------- Hisobotlar ---------------- */
interface Report {
  sales_count: number; gross_sales: number; discounts: number; returns_total: number; net_sales: number; cogs_total: number; gross_profit: number;
  sales_cash?: number; sales_card?: number; cash_in_total?: number; cash_out_total?: number;
  expenses_total: number; salaries_total: number; stock_losses: number; net_profit: number; nasiya_issued: number; nasiya_collected: number;
  stock_in_count?: number; stock_in_total: number; stock_in_paid?: number; stock_in_debt?: number; supplier_payments_total?: number;
  customer_debt?: number; supplier_debt: number; net_debt_balance?: number;
  cashbox_balance?: { cash: number; card: number; total: number };
  stock_value: { cost: number; sell: number; expected_profit?: number; products_count?: number; total_qty?: number };
  cash_flow: Array<{ direction: "IN" | "OUT"; source: string; label: string; cash: number; card: number; total: number }>;
  daily: Array<{ date: string; total: number; count: number }>;
  sellers: Array<{ name: string; total: number; count: number; discount: number }>;
  top_products: Array<{ name: string; unit: string; qty: number; revenue: number; profit: number }>;
  dead_stock: Array<{ name: string; unit: string; stock_qty: number; value: number; last_sold: string | null }>;
}

export function ReportsScreen({ onBack, refreshTick }: PageProps) {
  const today = localDate();
  const [range, setRange] = useState<[string, string]>([today, today]);
  const [data, setData] = useState<Report | null>(null);
  const [balance, setBalance] = useState<{ cash_balance: number; card_balance: number; total_balance?: number } | null>(null);
  const [aiQuestion, setAiQuestion] = useState("");
  const [aiAnswer, setAiAnswer] = useState<{ question: string; answer: string; engine: string } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiRec, setAiRec] = useState(false);
  const aiMediaRecRef = useRef<MediaRecorder | null>(null);
  const aiChunksRef = useRef<Blob[]>([]);
  const { busy, run } = useBusy();
  const meta = getShopMeta();
  const aiEnabled = meta?.ai_enabled !== false;

  useEffect(() => {
    api<Report>(`/reports/period/?start_date=${range[0]}&end_date=${range[1]}`).then(setData).catch(toastError);
    api<{ cash_balance: number; card_balance: number; total_balance?: number }>("/sales/cashbox/balance/").then(setBalance).catch(() => setBalance(null));
  }, [range, refreshTick]);

  const askAiReport = async (q?: string, audioBlob?: Blob) => {
    const cleanQ = (q ?? aiQuestion).trim();
    if (!cleanQ && !audioBlob) return;
    setAiBusy(true);
    try {
      let res: { question: string; answer: string; engine: string };
      if (audioBlob) {
        const fd = new FormData();
        fd.append("audio", audioBlob, "question.webm");
        fd.append("start_date", range[0]);
        fd.append("end_date", range[1]);
        res = await api("/ai/ask-report/", "POST", fd);
        if (res.question) setAiQuestion(res.question);
      } else {
        setAiQuestion(cleanQ);
        res = await api("/ai/ask-report/", "POST", { question: cleanQ, start_date: range[0], end_date: range[1] });
      }
      setAiAnswer(res);
    } catch (err) {
      toastError(err);
    } finally {
      setAiBusy(false);
    }
  };

  const toggleAiMic = async () => {
    if (aiRec) {
      setAiRec(false);
      try {
        aiMediaRecRef.current?.stop();
      } catch {}
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast("Mikrofon qo'llab-quvvatlanmadi — savolni yozing", true);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const rec = new MediaRecorder(stream);
      aiChunksRef.current = [];
      rec.ondataavailable = (ev) => ev.data?.size && aiChunksRef.current.push(ev.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(aiChunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size > 400) askAiReport(undefined, blob);
      };
      aiMediaRecRef.current = rec;
      rec.start();
      setAiRec(true);
    } catch {
      toast("Mikrofonga ruxsat berilmadi", true);
    }
  };

  const printCurrentZReport = () =>
    run(async () => {
      if (!data) throw new Error("Hisobot hali yuklanmadi");
      const cashBal = balance?.cash_balance ?? data.cashbox_balance?.cash ?? 0;
      const cardBal = balance?.card_balance ?? data.cashbox_balance?.card ?? 0;
      const mode = await printZReport({
        shopName: meta?.name || "SavdoPOS",
        startDate: range[0],
        endDate: range[1],
        salesCount: data.sales_count,
        netSales: data.net_sales,
        salesCash: data.sales_cash ?? 0,
        salesCard: data.sales_card ?? 0,
        nasiyaIssued: data.nasiya_issued,
        nasiyaCollected: data.nasiya_collected,
        returnsTotal: data.returns_total,
        expensesTotal: data.expenses_total,
        salariesTotal: data.salaries_total,
        stockInTotal: data.stock_in_total,
        stockInPaid: data.stock_in_paid ?? 0,
        stockInDebt: data.stock_in_debt ?? 0,
        supplierPaymentsTotal: data.supplier_payments_total ?? 0,
        cashInTotal: data.cash_in_total ?? 0,
        cashOutTotal: data.cash_out_total ?? 0,
        netProfit: data.net_profit,
        cashboxCash: cashBal,
        cashboxCard: cardBal,
        cashboxTotal: balance?.total_balance ?? data.cashbox_balance?.total ?? cashBal + cardBal,
        stockCost: data.stock_value.cost,
        stockSell: data.stock_value.sell,
        stockProductsCount: data.stock_value.products_count ?? 0,
        customerDebt: data.customer_debt ?? 0,
        supplierDebt: data.supplier_debt,
      });
      toast(mode === "silent" ? "Z-Hisobot printerga yuborildi!" : "Chop etish oynasi ochildi");
    });

  const downloadExport = (type: string, label: string, fmt: "xlsx" | "csv" = "xlsx") =>
    run(async () => {
      const qs = new URLSearchParams({ type, file_format: fmt });
      if (type !== "products") {
        qs.set("start_date", range[0]);
        qs.set("end_date", range[1]);
      }
      const res = await apiRaw(`/reports/export/?${qs.toString()}`);
      const filename = type === "full" ? `toliq_hisobot_${range[0]}_${range[1]}.${fmt}` : `${type}_${range[0]}_${range[1]}.${fmt}`;
      saveBlob(await res.blob(), filename);
      toast(`${label} yuklandi`);
    });

  const presets: Array<[string, [string, string]]> = [
    ["Bugun", [today, today]],
    ["Kecha", [addDays(-1), addDays(-1)]],
    ["Hafta (7 kun)", [addDays(-6), today]],
    ["Shu oy", [`${today.slice(0, 8)}01`, today]],
    ["30 kun", [addDays(-29), today]],
  ];
  const max = Math.max(1, ...(data?.daily.map((d) => d.total) ?? []));
  const line = (label: string, value: number, strong = false) => (
    <div className={`flex justify-between text-sm ${strong ? "font-bold pt-2 border-t border-slate-100" : "text-slate-600"}`}><span>{label}</span><span className={strong && value < 0 ? "text-rose-600" : ""}>{formatUZS(value)}</span></div>
  );
  const flow = (direction: "IN" | "OUT", title: string, tone: string) => {
    const rows = data?.cash_flow.filter((r) => r.direction === direction) ?? [];
    return (
      <div className="space-y-2">
        <div className="flex justify-between text-sm font-bold"><span>{title}</span><span className={tone}>{formatUZS(rows.reduce((a, r) => a + r.total, 0))}</span></div>
        {rows.length === 0 && <div className="text-xs text-slate-400">Yo&apos;q</div>}
        {rows.map((r) => (
          <div key={r.source} className="flex justify-between gap-3 text-xs">
            <span>{r.label}<span className="block text-slate-400">naqd {formatUZS(r.cash)}, karta {formatUZS(r.card)}</span></span>
            <b className="shrink-0">{formatUZS(r.total)}</b>
          </div>
        ))}
      </div>
    );
  };
  const exports: Array<[string, string]> = [
    ["cashbox", "Kassa (pul harakati)"],
    ["sales", "Savdolar"],
    ["stock_in", "Kirimlar"],
    ["debts", "Nasiyalar"],
    ["expenses", "Xarajatlar"],
    ["payroll", "Oyliklar"],
    ["products", "Ombor qoldig'i"],
  ];

  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <ScreenHeader title="Hisobotlar" onBack={onBack}>
        <div className="flex gap-1.5">
          <Btn small tone="blue" disabled={busy || !data} onClick={printCurrentZReport}>
            <Printer className="w-4 h-4" /> Z-Hisobot
          </Btn>
          <Btn small tone="green" disabled={busy} onClick={() => downloadExport("full", "To'liq hisobot")}>
            <FileSpreadsheet className="w-4 h-4" /> Excel
          </Btn>
        </div>
      </ScreenHeader>
      <div className="flex flex-wrap gap-2">
        {presets.map(([label, r]) => <Chip key={label} active={range[0] === r[0] && range[1] === r[1]} onClick={() => setRange(r)}>{label}</Chip>)}
        <input aria-label="Boshlanish sanasi" type="date" value={range[0]} max={range[1]} onChange={(e) => e.target.value && setRange([e.target.value, range[1]])} className={`${inputCls} !w-auto`} />
        <input aria-label="Tugash sanasi" type="date" value={range[1]} min={range[0]} onChange={(e) => e.target.value && setRange([range[0], e.target.value])} className={`${inputCls} !w-auto`} />
      </div>

      {/* AI Hisobot Savol-Javob (matn yoki ovoz bilan) */}
      {aiEnabled && (
        <div className={`${cardCls} space-y-2.5 border-brand-200/80 bg-gradient-to-br from-brand-50/50 to-white`}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-brand-600" /> AI Hisobot Tahlilchi (100% aniq raqamlar)
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-brand-200 text-brand-700">
              {range[0] === range[1] ? range[0] : `${range[0]} — ${range[1]}`}
            </span>
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              askAiReport();
            }}
          >
            <input
              value={aiQuestion}
              onChange={(e) => setAiQuestion(e.target.value)}
              placeholder="Savol bering: Bugun qancha foyda, kassa, qarz va ombor bor?"
              className={inputCls}
            />
            <button
              type="button"
              onClick={toggleAiMic}
              disabled={aiBusy}
              title="Ovoz bilan savol berish"
              className={`px-3 rounded-xl shrink-0 transition ${aiRec ? "bg-rose-600 text-white animate-pulse" : "bg-slate-900 text-white"}`}
            >
              {aiRec ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <Btn small disabled={aiBusy || !aiQuestion.trim()} onClick={() => askAiReport()}>
              <Send className="w-3.5 h-3.5" /> {aiBusy ? "..." : "So'rash"}
            </Btn>
          </form>
          <div className="flex flex-wrap gap-1.5">
            {[
              "Bugungi foydam va kassa?",
              "Kirim tovarlar va qolgan qarz?",
              "Omborda qancha summalik tovar bor?",
              "Mijozlar va bizning qarzlar?",
            ].map((q) => (
              <button
                key={q}
                type="button"
                disabled={aiBusy}
                onClick={() => askAiReport(q)}
                className="px-2.5 py-1 rounded-xl bg-white hover:bg-brand-50 border border-slate-200 text-[11px] font-semibold text-slate-700 transition"
              >
                {q}
              </button>
            ))}
          </div>
          {aiAnswer && (
            <div className="p-3 rounded-2xl bg-white border border-brand-200 text-xs text-slate-800 whitespace-pre-line leading-relaxed">
              {aiAnswer.answer}
            </div>
          )}
        </div>
      )}

      {balance && (
        <div className="grid grid-cols-3 gap-2.5">
          <Stat label="Joriy jami kassa" value={formatUZS(balance.total_balance ?? balance.cash_balance + balance.card_balance)} tone="text-brand-800" />
          <Stat label="Naqd kassa" value={formatUZS(balance.cash_balance)} tone="text-emerald-700" />
          <Stat label="Karta / Hisob" value={formatUZS(balance.card_balance)} tone="text-sky-700" />
        </div>
      )}

      <div className={`${cardCls} space-y-2.5`}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-900">Chop etish va Excel ({range[0]} — {range[1]})</div>
          <div className="flex flex-wrap gap-1.5">
            <Btn small tone="blue" disabled={busy || !data} onClick={printCurrentZReport}>
              <Printer className="w-4 h-4" /> Printerda Z-Hisobot
            </Btn>
            <Btn small tone="green" disabled={busy} onClick={() => downloadExport("full", "To'liq hisobot")}>
              <FileSpreadsheet className="w-4 h-4" /> Barchasi Excelda (.xlsx)
            </Btn>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {exports.map(([type, label]) => (
            <button
              key={type}
              type="button"
              disabled={busy}
              onClick={() => downloadExport(type, label)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 transition disabled:opacity-50"
            >
              <FileDown className="w-3.5 h-3.5 text-brand-700" /> {label}
            </button>
          ))}
        </div>
      </div>

      {!data ? <Empty>Yuklanmoqda... (internet kerak)</Empty> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label={`Sof savdo (${data.sales_count} ta chek)`} value={formatUZS(data.net_sales)} />
            <Stat label="Sof foyda" value={formatUZS(data.net_profit)} tone={data.net_profit < 0 ? "text-rose-600" : "text-emerald-700"} />
            <Stat label="Naqd / Karta savdo" value={`${formatUZS(data.sales_cash ?? 0)}`} tone="text-emerald-700" />
            <Stat label="Karta savdo" value={formatUZS(data.sales_card ?? 0)} tone="text-sky-700" />
            <Stat label="Ishlatilgan pul (chiqim)" value={formatUZS(data.cash_out_total ?? 0)} tone="text-rose-600" />
            <Stat label="Kassaga tushgan pul" value={formatUZS(data.cash_in_total ?? 0)} tone="text-emerald-700" />
            <Stat label="Nasiyaga berildi" value={formatUZS(data.nasiya_issued)} />
            <Stat label="Nasiyadan yig'ildi" value={formatUZS(data.nasiya_collected)} />
          </div>

          {/* Kelgan mahsulotlar (Kirim) + Ombor qiymati + Qarzlar */}
          <div className="grid gap-3 lg:grid-cols-3">
            <div className={`${cardCls} space-y-1.5`}>
              <div className="text-sm font-bold mb-1">Kelgan tovarlar ({data.stock_in_count ?? 0} ta kirim)</div>
              {line("Jami kelgan tovar summasi", data.stock_in_total, true)}
              {line("Kirimda to'langan pul", data.stock_in_paid ?? 0)}
              {line("Kirimdan qarz qolgan", data.stock_in_debt ?? 0)}
              {line("Ta'minotchi qarziga to'lov", data.supplier_payments_total ?? 0)}
            </div>
            <div className={`${cardCls} space-y-1.5`}>
              <div className="text-sm font-bold mb-1">Ombordagi barcha tovarlar ({data.stock_value.products_count ?? 0} xil)</div>
              {line("Kelish narxida (tovarda yotgan pul)", data.stock_value.cost, true)}
              {line("Sotish narxida (jami qiymat)", data.stock_value.sell)}
              {line("Kutilayotgan foyda", data.stock_value.expected_profit ?? Math.max(0, data.stock_value.sell - data.stock_value.cost))}
            </div>
            <div className={`${cardCls} space-y-1.5`}>
              <div className="text-sm font-bold mb-1">Qarzlar balansi (Hozirgi)</div>
              {line("Mijozlar qarzi (Do'kon bergan)", data.customer_debt ?? 0)}
              {line("Ta'minotchi qarzi (Do'kon olgan)", data.supplier_debt)}
              {line("Sof farq (Bergan − Olgan)", data.net_debt_balance ?? (data.customer_debt ?? 0) - data.supplier_debt, true)}
            </div>
          </div>

          <div className={`${cardCls} grid gap-6 lg:grid-cols-2`}>
            {flow("IN", "Pul kirimi (Tushgan pullar)", "text-emerald-700")}
            {flow("OUT", "Pul chiqimi (Ishlatilgan pullar)", "text-rose-600")}
          </div>
          <div className="grid gap-3 lg:grid-cols-2 items-start">
            <div className={`${cardCls} space-y-1.5`}>
              <div className="text-sm font-bold mb-2">Foyda hisobi</div>
              {line("Savdo", data.gross_sales)}{line("Chegirma", -data.discounts)}{line("Qaytarish", -data.returns_total)}{line("Tannarx", -data.cogs_total)}
              {line("Yalpi foyda", data.gross_profit, true)}{line("Xarajatlar", -data.expenses_total)}{line("Oylik va avans", -data.salaries_total)}{line("Ombor yo'qotishi", -data.stock_losses)}
              {line("Sof foyda", data.net_profit, true)}
            </div>
            <div className={`${cardCls} space-y-1.5`}>
              <div className="text-sm font-bold mb-2">Kunlar bo&apos;yicha savdo (qaytarishdan oldin)</div>
              {data.daily.length === 0 && <div className="text-sm text-slate-400">Savdo yo&apos;q</div>}
              {data.daily.map((d) => (
                <div key={d.date} className="flex items-center gap-2 text-xs">
                  <span className="w-12 text-slate-500 shrink-0">{d.date.slice(8)}.{d.date.slice(5, 7)}</span>
                  <div className="flex-1 h-3.5 bg-slate-100 rounded"><div className="h-full bg-blue-600 rounded" style={{ width: `${(Math.max(0, d.total) / max) * 100}%` }} /></div>
                  <span className="w-28 text-right font-semibold shrink-0">{formatUZS(d.total)}</span>
                </div>
              ))}
            </div>
            <div className={`${cardCls} space-y-2`}>
              <div className="text-sm font-bold">Eng ko&apos;p tushum keltirgan tovarlar</div>
              {data.top_products.map((p) => (
                <div key={p.name} className="flex justify-between gap-3 text-xs"><span>{p.name}<span className="text-slate-400"> · {p.qty} {p.unit}</span></span><span className="text-right shrink-0"><b>{formatUZS(p.revenue)}</b><span className="block text-emerald-700">foyda {formatUZS(p.profit)}</span></span></div>
              ))}
            </div>
            <div className={`${cardCls} space-y-2`}>
              <div className="text-sm font-bold">Sotuvchilar (qaytarishdan oldin)</div>
              {data.sellers.map((s) => <div key={s.name} className="flex justify-between text-xs"><span>{s.name} · {s.count} chek</span><b>{formatUZS(s.total)}</b></div>)}
              <div className="text-sm font-bold pt-3">60 kundan beri sotilmagan tovarlar</div>
              {data.dead_stock.length === 0 && <div className="text-xs text-slate-400">Yo&apos;q</div>}
              {data.dead_stock.map((p) => <div key={p.name} className="flex justify-between gap-3 text-xs"><span>{p.name}<span className="text-slate-400"> · {p.stock_qty} {p.unit} · {p.last_sold ?? "sotilmagan"}</span></span><b className="shrink-0">{formatUZS(p.value)}</b></div>)}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- Sozlamalar va jurnal ---------------- */
interface ShopSettings { name: string; shop_type: "BAZA" | "MARKET" | "DOKON"; ai_enabled: boolean; phone: string; address: string; usd_rate: string; receipt_footer: string; sms_enabled: boolean; allow_negative_stock: boolean; work_start_time: string; work_end_time: string; sms_balance: number; plan_name: string | null; subscription_expires_at: string | null }
interface AuditRow { id: number; user_name: string; action: string; summary: string; created_at: string }

export function SettingsScreen({ onBack, onDataChanged }: PageProps) {
  const [form, setForm] = useState<ShopSettings | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [categories, setCategories] = useState<Array<{ id: number; name: string }>>([]);
  const [units, setUnits] = useState<Array<{ id: number; name: string; short_name: string }>>([]);
  const [deletedUnits, setDeletedUnits] = useState<Array<{ id: number; name: string; short_name: string }>>([]);
  const [newCat, setNewCat] = useState("");
  const [newUnit, setNewUnit] = useState({ name: "", short_name: "" });
  const { busy, run } = useBusy();
  const loadMeta = useCallback(() => {
    api<Page<{ id: number; name: string }>>("/inventory/categories/").then((r) => setCategories(r.results || [])).catch(() => undefined);
    api<Page<{ id: number; name: string; short_name: string }>>("/inventory/units/").then((r) => setUnits(r.results || [])).catch(() => undefined);
    api<Array<{ id: number; name: string; short_name: string }>>("/inventory/units/deleted/").then((r) => setDeletedUnits(Array.isArray(r) ? r : [])).catch(() => undefined);
  }, []);
  useEffect(() => {
    api<ShopSettings>("/shops/my-shop/").then(setForm).catch(toastError);
    api<Page<AuditRow>>("/audit/").then((r) => setAudit(r.results.filter((a) => a.action !== "SYNC"))).catch(() => undefined);
    loadMeta();
  }, [loadMeta]);
  if (!form) {
    return (
      <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
        <ScreenHeader title="Do'kon sozlamalari" onBack={onBack} />
        <div className={cardCls}>
          <PrinterSettingsPanel />
        </div>
      </div>
    );
  }
  const text = (key: "name" | "phone" | "address" | "receipt_footer", label: string) => (
    <Field label={label}><input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={inputCls} /></Field>
  );
  const save = () => run(async () => {
    const { name, shop_type, phone, address, usd_rate, receipt_footer, sms_enabled, allow_negative_stock, work_start_time, work_end_time } = form;
    const res = await api<ShopSettings & { updated_usd_products?: number }>("/shops/my-shop/", "PATCH", {
      name, shop_type, phone, address, usd_rate: parseNum(usd_rate), receipt_footer, sms_enabled, allow_negative_stock, work_start_time, work_end_time,
    });
    toast(
      res.updated_usd_products
        ? `Kurs yangilandi — ${res.updated_usd_products} ta USD mahsulot narxi qayta hisoblandi!`
        : "Sozlamalar saqlandi"
    );
    onDataChanged();
  });
  const addCategory = () => run(async () => {
    if (!newCat.trim()) return;
    await api("/inventory/categories/", "POST", { name: newCat.trim() });
    setNewCat("");
    loadMeta();
    onDataChanged();
    toast("Kategoriya qo'shildi");
  });
  const renameCategory = async (c: { id: number; name: string }) => {
    const next = await ask({ title: "Kategoriya nomini o'zgartirish", label: "Yangi nom", initial: c.name, ok: "Saqlash", danger: false });
    if (!next || next.trim() === c.name) return;
    run(async () => {
      await api(`/inventory/categories/${c.id}/`, "PATCH", { name: next.trim() });
      loadMeta();
      onDataChanged();
      toast("Kategoriya yangilandi");
    });
  };
  const addUnit = (preset?: { name: string; short_name: string }) => run(async () => {
    const nm = (preset?.name ?? newUnit.name).trim();
    const sh = (preset?.short_name ?? newUnit.short_name).trim().toLowerCase();
    if (!nm || !sh) throw new Error("Birlik nomi va qisqartmasini kiriting");
    await api("/inventory/units/", "POST", { name: nm, short_name: sh });
    if (!preset) setNewUnit({ name: "", short_name: "" });
    loadMeta();
    onDataChanged();
    toast(`"${nm}" birligi qo'shildi`);
  });
  const deleteUnit = async (u: { id: number; name: string; short_name: string }) => {
    if (
      !(await confirmAsk(
        `"${u.name}" birligini o'chirasizmi?`,
        "Xavotir olmang: oldin kiritilgan mahsulotlar, savdolar va cheklar SAQLANIB QOLADI. Keyin istasangiz 1 bosishda qayta tiklashingiz mumkin."
      ))
    ) {
      return;
    }
    run(async () => {
      await api(`/inventory/units/${u.id}/`, "DELETE");
      loadMeta();
      onDataChanged();
      toast(`"${u.name}" yashirildi (eski ma'lumotlar saqlandi)`);
    });
  };
  const restoreUnit = (u: { id: number; name: string; short_name: string }) =>
    run(async () => {
      await api(`/inventory/units/${u.id}/restore/`, "POST");
      loadMeta();
      onDataChanged();
      toast(`"${u.name}" qayta tiklandi!`);
    });
  const unitPresets: Array<{ name: string; short_name: string }> =
    form.shop_type === "MARKET"
      ? [
          { name: "Dona", short_name: "dona" },
          { name: "Kilogramm", short_name: "kg" },
          { name: "Gramm", short_name: "gr" },
          { name: "Litr", short_name: "litr" },
          { name: "Pachka", short_name: "pachka" },
          { name: "Blok", short_name: "blok" },
          { name: "Quti", short_name: "quti" },
          { name: "Qop", short_name: "qop" },
        ]
      : form.shop_type === "DOKON"
        ? [
            { name: "Dona", short_name: "dona" },
            { name: "Juft", short_name: "juft" },
            { name: "Komplekt", short_name: "komplekt" },
            { name: "Pachka", short_name: "pachka" },
            { name: "Quti", short_name: "quti" },
            { name: "Metr", short_name: "m" },
          ]
        : [
            { name: "Dona", short_name: "dona" },
            { name: "Kilogramm", short_name: "kg" },
            { name: "Metr", short_name: "m" },
            { name: "Pachka", short_name: "pachka" },
            { name: "Quti", short_name: "quti" },
            { name: "Komplekt", short_name: "komplekt" },
            { name: "Juft", short_name: "juft" },
            { name: "List", short_name: "list" },
            { name: "Rulon", short_name: "rulon" },
            { name: "Qop", short_name: "qop" },
            { name: "Litr", short_name: "litr" },
          ];
  const existingShorts = new Set(units.map((u) => u.short_name.toLowerCase()));
  const suggestedUnits = unitPresets.filter((p) => !existingShorts.has(p.short_name.toLowerCase()));
  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Do'kon sozlamalari" onBack={onBack} />
      <div className={`${cardCls} text-sm`}>Tarif: <b>{form.plan_name ?? "Tarifsiz"}</b> · obuna {form.subscription_expires_at ?? "cheklanmagan"} · SMS qoldig&apos;i {form.sms_balance}</div>
      <div className={`${cardCls} space-y-3`}>
        <div>
          <span className="block text-xs font-semibold text-slate-600 mb-1.5">Do&apos;kon turi (Rejim)</span>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              ["MARKET", "Oziq-ovqat", "Minimarket, srok, tez kassa"],
              ["BAZA", "Qurilish / Baza", "Santexnika, mebel, $ kurs"],
              ["DOKON", "Universal", "Kiyim, texnika, IMEI"],
            ] as const).map(([id, title, sub]) => (
              <button
                key={id}
                type="button"
                onClick={() => setForm({ ...form, shop_type: id })}
                className={`p-2.5 rounded-2xl border text-left transition ${
                  form.shop_type === id ? "border-brand-600 bg-brand-50 text-brand-900 ring-1 ring-brand-500" : "border-slate-200 bg-slate-50 text-slate-700"
                }`}
              >
                <div className="text-xs font-bold">{title}</div>
                <div className="text-[10px] opacity-75 leading-tight mt-0.5">{sub}</div>
              </button>
            ))}
          </div>
        </div>
        {form.shop_type !== "MARKET" && (
          <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
            <Field label="Bugungi Dollar kursi (1 $ = so'm)">
              <NumInput value={String(form.usd_rate ?? "")} onChange={(e) => setForm({ ...form, usd_rate: e.target.value })} />
            </Field>
            <p className="text-[11px] text-emerald-800">
              Kursni o&apos;zgartirib saqlasangiz, do&apos;kondagi barcha <b>$ (USD)</b> mahsulotlarning so&apos;mdagi narxi avtomatik qayta hisoblanadi.
            </p>
          </div>
        )}
        {text("name", "Do'kon nomi")}{text("phone", "Telefon (chek va SMSda ko'rinadi)")}{text("address", "Manzil")}{text("receipt_footer", "Chek ostidagi matn")}
        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Ish boshlanishi"><input type="time" value={form.work_start_time.slice(0, 5)} onChange={(e) => setForm({ ...form, work_start_time: e.target.value })} className={inputCls} /></Field>
          <Field label="Ish tugashi"><input type="time" value={form.work_end_time.slice(0, 5)} onChange={(e) => setForm({ ...form, work_end_time: e.target.value })} className={inputCls} /></Field>
        </div>
        <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="w-4 h-4" checked={form.sms_enabled} onChange={(e) => setForm({ ...form, sms_enabled: e.target.checked })} /> Nasiya SMS eslatmalari</label>
        <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="w-4 h-4" checked={form.allow_negative_stock} onChange={(e) => setForm({ ...form, allow_negative_stock: e.target.checked })} /> Qoldiq yetmasa ham sotishga ruxsat</label>
        <Btn disabled={busy} onClick={save}>Saqlash</Btn>
      </div>

      <div className={cardCls}>
        <PrinterSettingsPanel />
      </div>

      <div className={cardCls}>
        <TelegramWatchdogCard />
      </div>

      <div className={`${cardCls} space-y-2.5`}>
        <div className="text-sm font-bold">Kategoriyalar ({categories.length})</div>
        <div className="flex gap-2">
          <input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="Yangi kategoriya..." className={inputCls} />
          <Btn small disabled={busy || !newCat.trim()} onClick={addCategory}>Qo&apos;shish</Btn>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <button key={c.id} type="button" onClick={() => renameCategory(c)} title="Nomini tahrirlash" className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-700">
              {c.name}
            </button>
          ))}
        </div>
      </div>

      <div className={`${cardCls} space-y-3`}>
        <div>
          <div className="text-sm font-bold">O&apos;lchov birliklari ({units.length})</div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Har bir do&apos;kon o&apos;ziga keraklisini qo&apos;shib-o&apos;chirishi mumkin. Birlik o&apos;chirilsa ham <b>eski mahsulotlar va cheklar saqlanib qoladi</b>, istasangiz qayta tiklaysiz.
          </p>
        </div>

        {/* Faol birliklar (xavfsiz o'chirish tugmasi bilan) */}
        <div className="flex flex-wrap gap-1.5">
          {units.map((u) => (
            <span
              key={u.id}
              className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-xl bg-slate-100 text-xs font-semibold text-slate-800"
            >
              <span>
                {u.name} <span className="text-slate-500 font-normal">({u.short_name})</span>
              </span>
              {units.length > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => deleteUnit(u)}
                  title="Xavfsiz o'chirish (eski ma'lumotlar saqlanadi)"
                  className="p-1 rounded-lg text-slate-400 hover:bg-rose-100 hover:text-rose-600 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </span>
          ))}
        </div>

        {/* Tavsiya etilgan birliklar (1 bosishda qo'shish) */}
        {suggestedUnits.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] font-bold text-slate-500">Tavsiya etilgan birliklar (1 bosishda qo&apos;shish):</div>
            <div className="flex flex-wrap gap-1.5">
              {suggestedUnits.map((p) => (
                <button
                  key={p.short_name}
                  type="button"
                  disabled={busy}
                  onClick={() => addUnit(p)}
                  className="px-2.5 py-1 rounded-xl border border-dashed border-brand-400 bg-brand-50/50 hover:bg-brand-100/70 text-xs font-semibold text-brand-800 transition"
                >
                  + {p.name} ({p.short_name})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* O'z birligini qo'lda qo'shish */}
        <div className="grid grid-cols-[1fr_110px_auto] gap-2 pt-1">
          <input value={newUnit.name} onChange={(e) => setNewUnit({ ...newUnit, name: e.target.value })} placeholder="Yangi birlik (Masalan: Rulon)" className={inputCls} />
          <input value={newUnit.short_name} onChange={(e) => setNewUnit({ ...newUnit, short_name: e.target.value })} placeholder="rulon" className={inputCls} />
          <Btn small disabled={busy || !newUnit.name.trim() || !newUnit.short_name.trim()} onClick={() => addUnit()}>Qo&apos;shish</Btn>
        </div>

        {/* Bilmasdan o'chirilgan birliklarni 1 bosishda tiklash */}
        {deletedUnits.length > 0 && (
          <div className="pt-2 border-t border-slate-100 space-y-1.5">
            <div className="text-[11px] font-bold text-amber-700">O&apos;chirilgan birliklar (bilmasdan o&apos;chirgan bo&apos;lsangiz tiklang):</div>
            <div className="flex flex-wrap gap-1.5">
              {deletedUnits.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  disabled={busy}
                  onClick={() => restoreUnit(u)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-semibold text-amber-900 transition"
                >
                  <RotateCcw className="w-3 h-3" /> {u.name} ({u.short_name}) — Tiklash
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className={`${cardCls} space-y-2`}>
        <div className="text-sm font-bold">Oxirgi amallar jurnali</div>
        {audit.map((a) => (
          <div key={a.id} className="text-xs border-b border-slate-100 pb-1.5 last:border-0"><span className={a.summary.startsWith("DIQQAT") ? "text-rose-600 font-semibold" : ""}>{a.summary}</span><span className="block text-slate-400">{localDateTime(a.created_at)} · {a.user_name}</span></div>
        ))}
      </div>
    </div>
  );
}
