import { useCallback, useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { useItemLines } from "../components/ItemLines";
import { db, makeUuid, type LocalCustomer, type LocalProduct, type LocalSupplier } from "../lib/db";
import { api, type Page } from "../lib/api";
import { can, type AuthUser, type Permission } from "../lib/sync";
import { addDays, formatUZS, localDate, localDateTime, localTime, parseNum } from "../lib/util";
import { Avatar, Btn, cardCls, Chip, confirmAsk, Empty, Field, inputCls, NumInput, ScreenHeader, SearchBox, Sheet, toast, toastError, useBusy, useLimited } from "../components/ui";
import { Stat, type PageProps } from "./CashScreens";

/* ---------------- Mijozlar ---------------- */
export function CustomersScreen({ user, onBack, onDataChanged, refreshTick }: PageProps) {
  const [rows, setRows] = useState<LocalCustomer[]>([]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<LocalCustomer | "new" | null>(null);
  useEffect(() => { db.customers.orderBy("full_name").toArray().then(setRows); }, [refreshTick]);
  const filtered = rows.filter((c) => `${c.full_name} ${c.phone}`.toLowerCase().includes(query.trim().toLowerCase()));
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
    const body: Record<string, unknown> = { full_name: form.full_name.trim(), phone: form.phone, address: form.address };
    if (terms) Object.assign(body, { price_type: form.price_type, credit_limit: parseNum(form.credit_limit) });
    if (customer) await api(`/sales/customers/${customer.id}/`, "PATCH", body);
    else await api("/sales/customers/", "POST", body);
    toast("Mijoz saqlandi");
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
  const [selected, setSelected] = useState<LocalSupplier | "new" | null>(null);
  useEffect(() => { db.suppliers.orderBy("name").toArray().then(setRows); }, [refreshTick]);
  const total = rows.reduce((s, r) => s + Math.max(0, r.balance), 0);
  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <ScreenHeader title="Ta'minotchilar" onBack={onBack}><Btn small onClick={() => setSelected("new")}>+ Yangi</Btn></ScreenHeader>
      <Stat label="Ta'minotchilarga jami qarzimiz" value={formatUZS(total)} tone={total > 0 ? "text-rose-600" : ""} />
      {rows.length === 0 && <Empty>Ta&apos;minotchi yo&apos;q</Empty>}
      <div className="grid gap-2 lg:grid-cols-2">
        {rows.map((s) => (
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
  useEffect(() => { if (supplier) api<SupplierHistory>(`/inventory/suppliers/${supplier.id}/history/`).then(setHistory).catch(toastError); }, [supplier]);
  const save = () => run(async () => {
    if (supplier) await api(`/inventory/suppliers/${supplier.id}/`, "PATCH", form);
    else await api("/inventory/suppliers/", "POST", form);
    toast("Saqlandi");
    onDone();
  });
  const pay = () => run(async () => {
    await api(`/inventory/suppliers/${supplier!.id}/pay/`, "POST", { amount: parseNum(amount), payment_method: method });
    toast("To'lov yozildi, kassadan chiqarildi");
    onDone();
  });
  if (supplier && returning) return <SupplierReturnSheet user={user} supplier={supplier} onClose={() => setReturning(false)} onDone={onDone} />;
  return (
    <Sheet title={supplier ? supplier.name : "Yangi ta'minotchi"} onClose={onClose}>
      {supplier && supplier.balance < 0 && <div className="p-3 rounded-2xl bg-emerald-50 text-sm">Ta&apos;minotchining bizga qarzi: <b className="text-emerald-800">{formatUZS(-supplier.balance)}</b></div>}
      {supplier && <Btn tone="gray" onClick={() => setReturning(true)}><Undo2 className="w-4 h-4" /> Tovarni qaytarish</Btn>}
      {supplier && supplier.balance > 0 && can(user, "can_manage_expenses") && (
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
  const [month, setMonth] = useState(localDate().slice(0, 7));
  const [editing, setEditing] = useState<Staff | "new" | null>(null);
  const [paying, setPaying] = useState<PayrollRow | null>(null);
  const { busy, run } = useBusy();

  const load = useCallback(async () => {
    try {
      const [year, mon] = month.split("-").map(Number);
      const [s, p, a, pay] = await Promise.all([
        api<Page<Staff>>("/auth/staff/"), api<Page<Profile>>("/hr/profiles/"), api<Page<AttendanceRow>>("/hr/attendance/"),
        api<{ employees: PayrollRow[] }>(`/hr/payroll-summary/?year=${year}&month=${mon}`),
      ]);
      setStaff(s.results.filter((x) => x.role === "EMPLOYEE"));
      setProfiles(p.results);
      setAttendance(a.results);
      setPayroll(pay.employees);
    } catch (err) {
      toastError(err);
    }
  }, [month]);
  useEffect(() => void load(), [load, refreshTick]);

  const approve = (id: number) => run(async () => { await api(`/hr/attendance/${id}/approve/`, "POST", {}); await load(); });

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-4xl">
      <ScreenHeader title="Xodimlar" onBack={onBack}>{tab === "staff" && <Btn small onClick={() => setEditing("new")}>+ Yangi</Btn>}</ScreenHeader>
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
      <p className="text-xs text-slate-400">{user.shop_name}: oylik va avans kassadan naqd chiqim sifatida yoziladi.</p>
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
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();
  const [year, mon] = month.split("-").map(Number);
  const save = () => run(async () => {
    await api("/hr/payroll-transactions/", "POST", { employee: row.employee_id, tx_type: type, amount: parseNum(amount), year, month: mon, note });
    toast(`${TX[type]} yozildi`);
    onDone();
  });
  return (
    <Sheet title={row.full_name} onClose={onClose}>
      <div className="text-sm">Qolgan oylik: <b>{formatUZS(row.remaining_salary)}</b></div>
      <div className="flex flex-wrap gap-2">{Object.entries(TX).map(([k, l]) => <Chip key={k} active={type === k} onClick={() => setType(k)}>{l}</Chip>)}</div>
      <Field label="Summa"><NumInput value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Izoh"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
      <Btn disabled={busy || parseNum(amount) <= 0} onClick={save}>Saqlash</Btn>
    </Sheet>
  );
}

/* ---------------- Hisobotlar ---------------- */
interface Report {
  sales_count: number; gross_sales: number; discounts: number; returns_total: number; net_sales: number; cogs_total: number; gross_profit: number;
  expenses_total: number; salaries_total: number; stock_losses: number; net_profit: number; nasiya_issued: number; nasiya_collected: number;
  stock_in_total: number; supplier_debt: number; stock_value: { cost: number; sell: number };
  cash_flow: Array<{ direction: "IN" | "OUT"; source: string; label: string; cash: number; card: number; total: number }>;
  daily: Array<{ date: string; total: number; count: number }>;
  sellers: Array<{ name: string; total: number; count: number; discount: number }>;
  top_products: Array<{ name: string; unit: string; qty: number; revenue: number; profit: number }>;
  dead_stock: Array<{ name: string; unit: string; stock_qty: number; value: number; last_sold: string | null }>;
}

export function ReportsScreen({ onBack, refreshTick }: PageProps) {
  const today = localDate();
  const [range, setRange] = useState<[string, string]>([`${today.slice(0, 8)}01`, today]);
  const [data, setData] = useState<Report | null>(null);
  useEffect(() => {
    api<Report>(`/reports/period/?start_date=${range[0]}&end_date=${range[1]}`).then(setData).catch(toastError);
  }, [range, refreshTick]);
  const presets: Array<[string, [string, string]]> = [["Bugun", [today, today]], ["7 kun", [addDays(-6), today]], ["Shu oy", [`${today.slice(0, 8)}01`, today]], ["30 kun", [addDays(-29), today]]];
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
  return (
    <div className="p-4 pt-1 pb-32 space-y-3">
      <ScreenHeader title="Hisobotlar" onBack={onBack} />
      <div className="flex flex-wrap gap-2">
        {presets.map(([label, r]) => <Chip key={label} active={range[0] === r[0] && range[1] === r[1]} onClick={() => setRange(r)}>{label}</Chip>)}
        <input aria-label="Boshlanish sanasi" type="date" value={range[0]} max={range[1]} onChange={(e) => e.target.value && setRange([e.target.value, range[1]])} className={`${inputCls} !w-auto`} />
        <input aria-label="Tugash sanasi" type="date" value={range[1]} min={range[0]} onChange={(e) => e.target.value && setRange([range[0], e.target.value])} className={`${inputCls} !w-auto`} />
      </div>
      {!data ? <Empty>Yuklanmoqda... (internet kerak)</Empty> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label={`Sof savdo (${data.sales_count} ta chek)`} value={formatUZS(data.net_sales)} />
            <Stat label="Sof foyda" value={formatUZS(data.net_profit)} tone={data.net_profit < 0 ? "text-rose-600" : "text-emerald-700"} />
            <Stat label="Nasiyaga berildi" value={formatUZS(data.nasiya_issued)} />
            <Stat label="Nasiyadan yig'ildi" value={formatUZS(data.nasiya_collected)} />
            <Stat label="Ombor qiymati (tannarx)" value={formatUZS(data.stock_value.cost)} />
            <Stat label="Kirim qilindi" value={formatUZS(data.stock_in_total)} />
            <Stat label="Ta'minotchilarga qarz" value={formatUZS(data.supplier_debt)} />
            <Stat label="Qaytarilgan tovar" value={formatUZS(data.returns_total)} />
          </div>
          <div className={`${cardCls} grid gap-6 lg:grid-cols-2`}>
            {flow("IN", "Pul kirimi", "text-emerald-700")}
            {flow("OUT", "Pul chiqimi", "text-rose-600")}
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
interface ShopSettings { name: string; phone: string; address: string; usd_rate: string; receipt_footer: string; sms_enabled: boolean; allow_negative_stock: boolean; work_start_time: string; work_end_time: string; sms_balance: number; plan_name: string | null; subscription_expires_at: string | null }
interface AuditRow { id: number; user_name: string; action: string; summary: string; created_at: string }

export function SettingsScreen({ onBack, onDataChanged }: PageProps) {
  const [form, setForm] = useState<ShopSettings | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const { busy, run } = useBusy();
  useEffect(() => {
    api<ShopSettings>("/shops/my-shop/").then(setForm).catch(toastError);
    api<Page<AuditRow>>("/audit/").then((r) => setAudit(r.results.filter((a) => a.action !== "SYNC"))).catch(() => undefined);
  }, []);
  if (!form) return <div className="p-4"><ScreenHeader title="Do'kon sozlamalari" onBack={onBack} /></div>;
  const text = (key: "name" | "phone" | "address" | "receipt_footer", label: string) => (
    <Field label={label}><input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={inputCls} /></Field>
  );
  const save = () => run(async () => {
    const { name, phone, address, usd_rate, receipt_footer, sms_enabled, allow_negative_stock, work_start_time, work_end_time } = form;
    const res = await api<ShopSettings & { updated_usd_products?: number }>("/shops/my-shop/", "PATCH", {
      name, phone, address, usd_rate: parseNum(usd_rate), receipt_footer, sms_enabled, allow_negative_stock, work_start_time, work_end_time,
    });
    toast(
      res.updated_usd_products
        ? `Kurs yangilandi — ${res.updated_usd_products} ta USD mahsulot narxi qayta hisoblandi!`
        : "Sozlamalar saqlandi"
    );
    onDataChanged();
  });
  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Do'kon sozlamalari" onBack={onBack} />
      <div className={`${cardCls} text-sm`}>Tarif: <b>{form.plan_name ?? "Tarifsiz"}</b> · obuna {form.subscription_expires_at ?? "cheklanmagan"} · SMS qoldig&apos;i {form.sms_balance}</div>
      <div className={`${cardCls} space-y-3`}>
        <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
          <Field label="Bugungi Dollar kursi (1 $ = so'm)">
            <NumInput value={String(form.usd_rate ?? "")} onChange={(e) => setForm({ ...form, usd_rate: e.target.value })} />
          </Field>
          <p className="text-[11px] text-emerald-800">
            Kursni o&apos;zgartirib saqlasangiz, do&apos;kondagi barcha <b>$ (USD)</b> mahsulotlarning so&apos;mdagi narxi avtomatik qayta hisoblanadi.
          </p>
        </div>
        {text("name", "Do'kon nomi")}{text("phone", "Telefon (chek va SMSda ko'rinadi)")}{text("address", "Manzil")}{text("receipt_footer", "Chek ostidagi matn")}
        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Ish boshlanishi"><input type="time" value={form.work_start_time.slice(0, 5)} onChange={(e) => setForm({ ...form, work_start_time: e.target.value })} className={inputCls} /></Field>
          <Field label="Ish tugashi"><input type="time" value={form.work_end_time.slice(0, 5)} onChange={(e) => setForm({ ...form, work_end_time: e.target.value })} className={inputCls} /></Field>
        </div>
        <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="w-4 h-4" checked={form.sms_enabled} onChange={(e) => setForm({ ...form, sms_enabled: e.target.checked })} /> Nasiya SMS eslatmalari</label>
        <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="w-4 h-4" checked={form.allow_negative_stock} onChange={(e) => setForm({ ...form, allow_negative_stock: e.target.checked })} /> Qoldiq yetmasa ham sotishga ruxsat</label>
        <Btn disabled={busy} onClick={save}>Saqlash</Btn>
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
