import { useCallback, useEffect, useState } from "react";
import { db, enqueueOp, makeUuid, type LocalExpense, type LocalShift, type SyncQueueOp } from "../lib/db";
import { api } from "../lib/api";
import { discardOp, retryFailed, type AuthUser } from "../lib/sync";
import { formatUZS, localDateTime, parseNum, round2 } from "../lib/util";
import { Btn, cardCls, Chip, confirmAsk, Empty, Field, inputCls, NumInput, ScreenHeader, toast, toastError, useBusy } from "../components/ui";

export interface PageProps {
  user: AuthUser;
  onBack: () => void;
  onDataChanged: () => void;
  refreshTick: number;
}

const EXPENSES: Record<string, string> = { RENT: "Ijara", TRANSPORT: "Transport", UTILITIES: "Kommunal", FOOD: "Ovqat", OTHER: "Boshqa", SALARY: "Ish haqi" };

/** Xarajatlar va qo'lda kassa kirim-chiqimi */
export function CashScreen({ user, onBack, onDataChanged, refreshTick }: PageProps) {
  const [mode, setMode] = useState<"EXPENSE" | "IN" | "OUT">("EXPENSE");
  const [category, setCategory] = useState("OTHER");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">("CASH");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<LocalExpense[]>([]);
  const [balance, setBalance] = useState<{ cash_balance: number; card_balance: number } | null>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    db.expenses.orderBy("occurred_at").reverse().limit(50).toArray().then(setRows);
    api<{ cash_balance: number; card_balance: number }>("/sales/cashbox/balance/").then(setBalance).catch(() => setBalance(null));
  }, [refreshTick]);

  const save = () =>
    run(async () => {
      const sum = round2(parseNum(amount));
      if (sum <= 0) throw new Error("Summani kiriting");
      if (mode !== "EXPENSE" && !note.trim()) throw new Error("Izoh yozing: pul nima uchun olindi yoki qo'yildi");
      const uuid = makeUuid();
      const now = new Date().toISOString();
      await db.transaction("rw", [db.expenses, db.sync_queue], async () => {
        if (mode === "EXPENSE") {
          await db.expenses.add({ client_uuid: uuid, category, amount: sum, payment_method: method, note: note.trim(), occurred_at: now, synced: 0 });
          await enqueueOp(uuid, "expense_create", { category, amount: sum, payment_method: method, note: note.trim(), occurred_at: now });
        } else {
          await enqueueOp(uuid, "cashbox_manual_create", { direction: mode, amount: sum, payment_method: method, note: note.trim(), occurred_at: now });
        }
      });
      setAmount("");
      setNote("");
      toast("Saqlandi");
      onDataChanged();
    });

  const cancel = async (e: LocalExpense) => {
    if (!(await confirmAsk("Xarajat bekor qilinsinmi?", `${formatUZS(e.amount)} kassaga qaytariladi.`))) return;
    run(async () => {
      await api(`/sales/expenses/${e.id}/`, "DELETE");
      toast("Xarajat bekor qilindi");
      onDataChanged();
    });
  };

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Kirim-chiqim va kassa" onBack={onBack} />
      {balance && (
        <div className="grid grid-cols-2 gap-3">
          <Stat label="Naqd kassa" value={formatUZS(balance.cash_balance)} />
          <Stat label="Karta" value={formatUZS(balance.card_balance)} />
        </div>
      )}
      <div className={`${cardCls} space-y-3`}>
        <div className="flex flex-wrap gap-2">
          <Chip active={mode === "EXPENSE"} onClick={() => setMode("EXPENSE")}>Xarajat</Chip>
          <Chip active={mode === "IN"} onClick={() => setMode("IN")}>Kassaga pul qo&apos;yish</Chip>
          <Chip active={mode === "OUT"} onClick={() => setMode("OUT")}>Kassadan pul olish</Chip>
        </div>
        {mode === "EXPENSE" && (
          <Field label="Turi">
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
              {["RENT", "TRANSPORT", "UTILITIES", "FOOD", "OTHER"].map((k) => <option key={k} value={k}>{EXPENSES[k]}</option>)}
            </select>
          </Field>
        )}
        <Field label="Summa"><NumInput value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Izoh"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
        <div className="flex gap-2">
          <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>Naqd</Chip>
          <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>Karta</Chip>
        </div>
        <Btn disabled={busy} onClick={save}>Saqlash</Btn>
      </div>
      {rows.map((e) => (
        <div key={e.client_uuid} className={`${cardCls} flex items-center justify-between gap-3 !py-3`}>
          <div className="min-w-0">
            <div className="text-sm font-semibold">{EXPENSES[e.category] ?? e.category}</div>
            <div className="text-xs text-slate-500 truncate">{localDateTime(e.occurred_at)} {e.note && `· ${e.note}`}</div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-sm font-bold text-rose-600">-{formatUZS(e.amount)}</div>
            {e.id && user.role === "SHOP_OWNER" && <button type="button" onClick={() => cancel(e)} className="text-xs text-slate-400 underline">Bekor qilish</button>}
          </div>
        </div>
      ))}
    </div>
  );
}

export const Stat = ({ label, value, tone = "" }: { label: string; value: string; tone?: string }) => (
  <div className={cardCls}>
    <div className="text-xs text-slate-500">{label}</div>
    <div className={`text-lg tracking-tight font-bold mt-0.5 ${tone || "text-slate-900"}`}>{value}</div>
  </div>
);

/** Smena ochish va ko'r-ko'rona sanab yopish: kutilgan summa kassirga yopishdan oldin ko'rsatilmaydi */
export function ShiftScreen({ user, onBack, onDataChanged, refreshTick }: PageProps) {
  const [shifts, setShifts] = useState<LocalShift[]>([]);
  const [cash, setCash] = useState("");
  const [note, setNote] = useState("");
  const { busy, run } = useBusy();

  useEffect(() => {
    db.shifts.orderBy("opened_at").reverse().limit(60).toArray().then(setShifts);
  }, [refreshTick]);

  const current = shifts.find((s) => s.user === user.id && !s.closed_at);

  const submit = () =>
    run(async () => {
      if (!cash.trim()) throw new Error("Kassadagi naqd pulni kiriting");
      const sum = round2(parseNum(cash));
      const now = new Date().toISOString();
      const uuid = makeUuid();
      await db.transaction("rw", [db.shifts, db.sync_queue], async () => {
        if (current) {
          await db.shifts.update(current.client_uuid, { closed_at: now, counted_cash: sum });
          await enqueueOp(uuid, "shift_close", { shift_uuid: current.client_uuid, shift_id: current.id, counted_cash: sum, closed_at: now, note: note.trim() });
        } else {
          await db.shifts.add({
            client_uuid: uuid, user: user.id, user_name: user.full_name, opened_at: now, opening_cash: sum,
            closed_at: null, expected_cash: null, counted_cash: null, difference: null, synced: 0,
          });
          await enqueueOp(uuid, "shift_open", { opening_cash: sum, opened_at: now });
        }
      });
      setCash("");
      setNote("");
      toast(current ? "Smena yopildi" : "Smena ochildi");
      onDataChanged();
    });

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Kassa smenasi" onBack={onBack} />
      <div className={`${cardCls} space-y-3`}>
        <div className="text-sm">
          {current ? <>Smena ochiq: <b>{localDateTime(current.opened_at)}</b></> : "Hozir ochiq smenangiz yo'q"}
        </div>
        <Field label={current ? "Kassadagi naqd pulni sanab kiriting" : "Smena boshida kassadagi naqd pul"}>
          <NumInput value={cash} onChange={(e) => setCash(e.target.value)} placeholder="0" />
        </Field>
        {current && <Field label="Izoh"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>}
        <Btn tone={current ? "blue" : "green"} disabled={busy} onClick={submit}>{current ? "Smenani yopish" : "Smenani ochish"}</Btn>
      </div>
      {shifts.filter((s) => s.closed_at).map((s) => (
        <div key={s.client_uuid} className={`${cardCls} !py-3 flex justify-between gap-3 text-sm`}>
          <div>
            <b>{s.user_name}</b>
            <div className="text-xs text-slate-500">{localDateTime(s.opened_at)} – {localDateTime(s.closed_at!)}</div>
            {s.expected_cash !== null && <div className="text-xs text-slate-500">Kutilgan {formatUZS(s.expected_cash)}, sanalgan {formatUZS(s.counted_cash)}</div>}
          </div>
          <b className={!s.difference ? "text-emerald-700" : s.difference < 0 ? "text-rose-600" : "text-amber-600"}>
            {s.difference === null ? "Hisoblanmoqda" : s.difference === 0 ? "Teng" : `${s.difference > 0 ? "+" : ""}${formatUZS(s.difference)}`}
          </b>
        </div>
      ))}
    </div>
  );
}

const OP_LABELS: Record<string, string> = {
  sale_create: "Savdo", product_upsert: "Mahsulot", stock_in_create: "Kirim", debt_payment_create: "Nasiya to'lovi", expense_create: "Xarajat",
  attendance_upsert: "Davomat", shift_open: "Smena ochish", shift_close: "Smena yopish", cashbox_manual_create: "Kassa",
};

function describe(op: SyncQueueOp): string {
  const p = op.payload as { amount?: number; items?: unknown[]; name?: string; customer_name?: string };
  return [p.name, p.customer_name, p.amount && formatUZS(p.amount), p.items && `${p.items.length} xil tovar`].filter(Boolean).join(" · ");
}

/** Server qabul qilmagan amallar jimgina yo'qolmaydi: sababi bilan ko'rsatiladi */
export function QueueScreen({ onBack, onDataChanged, refreshTick }: PageProps) {
  const [ops, setOps] = useState<SyncQueueOp[]>([]);
  const { busy, run } = useBusy();
  const load = useCallback(() => db.sync_queue.toArray().then(setOps), []);
  useEffect(() => void load().catch(toastError), [load, refreshTick]);
  const failed = ops.filter((o) => o.status === "FAILED");

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Yuborilmagan amallar" onBack={onBack} />
      {ops.length === 0 && <Empty>Hammasi serverga yuborilgan</Empty>}
      {failed.length > 0 && (
        <Btn disabled={busy} onClick={() => run(async () => { await retryFailed(); await load(); onDataChanged(); })}>
          Xato bo&apos;lganlarini qayta yuborish ({failed.length})
        </Btn>
      )}
      {ops.map((op) => (
        <div key={op.id} className={`${cardCls} !py-3 space-y-1.5`}>
          <div className="flex justify-between text-sm">
            <b>{OP_LABELS[op.op_type] ?? op.op_type}</b>
            <span className={op.status === "FAILED" ? "text-rose-600 font-semibold" : "text-amber-600"}>{op.status === "FAILED" ? "Rad etildi" : "Navbatda"}</span>
          </div>
          <div className="text-xs text-slate-500">{localDateTime(op.created_at)} · {describe(op)}</div>
          {op.error_text && <div className="text-xs text-rose-600">{op.error_text}</div>}
          {op.status === "FAILED" && (
            <button
              type="button"
              disabled={busy}
              className="text-xs text-slate-500 underline"
              onClick={async () => {
                if (!(await confirmAsk("Amal o'chirilsinmi?", "Uni qaytarib bo'lmaydi."))) return;
                run(async () => { await discardOp(op); await load(); onDataChanged(); });
              }}
            >
              O&apos;chirish
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
