import { useEffect, useState } from "react";
import {
  LogIn,
  LogOut,
  Banknote,
  RefreshCw,
  FileSpreadsheet,
  Smartphone,
  Power,
  Users,
  CheckCircle2,
} from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalAttendance } from "../lib/db";
import { APP_VERSION_NAME, formatUZS, getAccessToken, getApiBase, type AuthUser } from "../lib/sync";
import { useGsapStagger } from "../lib/motion";

interface Props {
  user: AuthUser;
  pendingCount: number;
  onDataChanged: () => void;
  onForceSync: () => void;
  onLogout: () => void;
  refreshTick: number;
}

export default function HrMoreScreen({
  user,
  pendingCount,
  onDataChanged,
  onForceSync,
  onLogout,
  refreshTick,
}: Props) {
  const [attLogs, setAttLogs] = useState<LocalAttendance[]>([]);
  const [expCat, setExpCat] = useState("OTHER");
  const [expAmt, setExpAmt] = useState("");
  const [expNote, setExpNote] = useState("");
  const [payroll, setPayroll] = useState<Array<{ employee_id: number; full_name: string; remaining_salary: number; days_present: number }>>([]);
  const [msg, setMsg] = useState("");

  const ref = useGsapStagger([refreshTick]);

  useEffect(() => {
    db.attendance.orderBy("date").reverse().limit(7).toArray().then(setAttLogs);
    if (navigator.onLine && user.role === "SHOP_OWNER") {
      const token = getAccessToken();
      if (token) {
        fetch(`${getApiBase()}/hr/payroll-summary/`, {
          headers: { Authorization: `Bearer ${token}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d?.employees) setPayroll(d.employees);
          })
          .catch(() => {});
      }
    }
  }, [refreshTick, user.role]);

  async function markAttendance(isIn: boolean) {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const existing = await db.attendance.where("date").equals(today).first();
    const opUuid = makeUuid();

    const record: LocalAttendance = {
      client_uuid: existing?.client_uuid || opUuid,
      date: today,
      check_in: isIn ? now.toISOString() : existing?.check_in || null,
      check_out: isIn ? existing?.check_out || null : now.toISOString(),
      status: "PRESENT",
      synced: 0,
    };
    await db.attendance.put(record);
    await enqueueOp(opUuid, "attendance_upsert", {
      date: today,
      check_in: record.check_in,
      check_out: record.check_out,
      status: "PRESENT",
    });

    setMsg(isIn ? "Ishga kelish belgilandi!" : "Ishdan ketish belgilandi!");
    setTimeout(() => setMsg(""), 2500);
    onDataChanged();
  }

  async function addExpense(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(expAmt) || 0;
    if (amount <= 0) return;
    const opUuid = makeUuid();
    await db.expenses.put({
      client_uuid: opUuid,
      category: expCat,
      amount,
      payment_method: "CASH",
      note: expNote.trim(),
      created_at: new Date().toISOString(),
      synced: 0,
    });
    await enqueueOp(opUuid, "expense_create", {
      category: expCat,
      amount,
      payment_method: "CASH",
      note: expNote.trim(),
    });
    setExpAmt("");
    setExpNote("");
    setMsg("Xarajat saqlandi!");
    setTimeout(() => setMsg(""), 2500);
    onDataChanged();
  }

  async function downloadExcel(type: "sales" | "debts" | "products") {
    const token = getAccessToken();
    if (!token || !navigator.onLine) {
      alert("Excel yuklash uchun internet kerak.");
      return;
    }
    const res = await fetch(`${getApiBase()}/reports/export/?type=${type}&file_format=xlsx`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return alert("Hisobotni yuklab bo'lmadi");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mebelpos_${type}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function checkApkUpdate() {
    if (!navigator.onLine) return alert("Internet mavjud emas");
    try {
      const res = await fetch(`${getApiBase()}/shops/app/version/`);
      const data = await res.json();
      alert(`Eng oxirgi versiya: v${data.version_name} (code: ${data.version_code})\n${data.changelog || ""}`);
    } catch {
      alert("Server bilan bog'lanib bo'lmadi");
    }
  }

  return (
    <div ref={ref} className="p-4 pb-28 space-y-4">
      {msg && (
        <div className="p-3 rounded-2xl bg-emerald-600 text-white text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {msg}
        </div>
      )}

      {/* User Card */}
      <div className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 flex items-center justify-between">
        <div>
          <div className="text-base font-bold text-slate-900">{user.full_name}</div>
          <div className="text-xs text-slate-500">
            {user.phone} · {user.role === "SHOP_OWNER" ? "Do'kon egasi" : "Xodim"}
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-700 text-xs font-bold">
          v{APP_VERSION_NAME}
        </span>
      </div>

      {/* Attendance */}
      <div className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 space-y-3">
        <div className="text-sm font-bold text-slate-900">Keldi-Ketdi (Davomat)</div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={() => markAttendance(true)}
            className="py-3 rounded-xl bg-emerald-600 active:scale-95 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition"
          >
            <LogIn className="w-4 h-4" /> Ishga keldim
          </button>
          <button
            onClick={() => markAttendance(false)}
            className="py-3 rounded-xl bg-amber-600 active:scale-95 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition"
          >
            <LogOut className="w-4 h-4" /> Ishdan ketdim
          </button>
        </div>
        {attLogs.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            {attLogs.slice(0, 4).map((a) => (
              <div key={a.client_uuid} className="flex justify-between text-xs text-slate-600">
                <span className="font-semibold">{a.date}</span>
                <span>
                  Keldi: {a.check_in ? a.check_in.slice(11, 16) : "—"} · Ketdi:{" "}
                  {a.check_out ? a.check_out.slice(11, 16) : "—"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Payroll (Owner only) */}
      {payroll.length > 0 && (
        <div className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 space-y-2.5">
          <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-indigo-600" /> Xodimlar oyligi (shu oy)
          </div>
          {payroll.map((p) => (
            <div key={p.employee_id} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-0">
              <div>
                <div className="font-semibold text-slate-800">{p.full_name}</div>
                <div className="text-slate-400">{p.days_present} kun ishlagan</div>
              </div>
              <div className="font-bold text-indigo-700">{formatUZS(p.remaining_salary)}</div>
            </div>
          ))}
        </div>
      )}

      {/* Expense Entry */}
      {(user.role === "SHOP_OWNER" || user.can_manage_expenses) && (
        <form onSubmit={addExpense} className="gsap-item bg-white rounded-2xl p-4 border border-slate-200/80 space-y-2.5">
          <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Banknote className="w-4 h-4 text-rose-600" /> Chiqim / Xarajat kiritish
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select value={expCat} onChange={(e) => setExpCat(e.target.value)} className="px-3 py-2 rounded-xl border text-xs">
              <option value="RENT">Ijara</option>
              <option value="TRANSPORT">Transport</option>
              <option value="UTILITIES">Kommunal</option>
              <option value="FOOD">Tushlik</option>
              <option value="OTHER">Boshqa</option>
            </select>
            <input
              type="number"
              required
              value={expAmt}
              onChange={(e) => setExpAmt(e.target.value)}
              placeholder="Summa (so'm)"
              className="px-3 py-2 rounded-xl border text-xs"
            />
          </div>
          <div className="flex gap-2">
            <input
              value={expNote}
              onChange={(e) => setExpNote(e.target.value)}
              placeholder="Izoh (masalan: yuk mashina)"
              className="flex-1 px-3 py-2 rounded-xl border text-xs"
            />
            <button type="submit" className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">
              Saqlash
            </button>
          </div>
        </form>
      )}

      {/* Reports, Sync & APK */}
      <div className="gsap-item bg-white rounded-2xl border border-slate-200/80 divide-y divide-slate-100 overflow-hidden">
        <button
          onClick={onForceSync}
          className="w-full p-3.5 flex items-center justify-between text-sm hover:bg-slate-50"
        >
          <span className="flex items-center gap-2.5 font-medium">
            <RefreshCw className="w-4 h-4 text-blue-600" /> To&apos;liq sinxronlash
          </span>
          <span className="text-xs text-slate-500">Navbatda: {pendingCount}</span>
        </button>

        {(user.role === "SHOP_OWNER" || user.can_view_reports) && (
          <div className="p-3.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-medium">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Excel eksport
            </span>
            <div className="flex gap-1.5">
              <button onClick={() => downloadExcel("products")} className="px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-semibold">Ombor</button>
              <button onClick={() => downloadExcel("sales")} className="px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-semibold">Savdo</button>
              <button onClick={() => downloadExcel("debts")} className="px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-semibold">Nasiya</button>
            </div>
          </div>
        )}

        <button
          onClick={checkApkUpdate}
          className="w-full p-3.5 flex items-center justify-between text-sm hover:bg-slate-50"
        >
          <span className="flex items-center gap-2.5 font-medium">
            <Smartphone className="w-4 h-4 text-teal-600" /> APK yangilanishini tekshirish
          </span>
          <span className="text-xs text-slate-400">v{APP_VERSION_NAME}</span>
        </button>
      </div>

      <button
        onClick={onLogout}
        className="w-full py-3 rounded-2xl border border-rose-200 bg-rose-50 text-rose-700 font-bold text-sm flex items-center justify-center gap-2"
      >
        <Power className="w-4 h-4" /> Tizimdan chiqish
      </button>
    </div>
  );
}
