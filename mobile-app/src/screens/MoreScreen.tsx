import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownToLine, BarChart3, Banknote, ChevronRight, ClipboardList, Clock, CloudUpload, Contact, FileSpreadsheet, FileText, History, KeyRound, Power, RefreshCw,
  Settings, Smartphone, Truck, Users,
} from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalAttendance } from "../lib/db";
import { api, apiRaw, APP_VERSION_CODE, APP_VERSION_NAME } from "../lib/api";
import { can, type AuthUser } from "../lib/sync";
import { saveBlob } from "../lib/files";
import { localDate, localTime } from "../lib/util";
import { Avatar, Btn, cardCls, Field, inputCls, Sheet, toast, useBusy } from "../components/ui";
import type { Page } from "../App";

interface Props {
  user: AuthUser;
  pendingCount: number;
  failedCount: number;
  onOpen: (page: Page) => void;
  onDataChanged: () => void;
  onForceSync: () => void;
  onLogout: () => void;
  refreshTick: number;
}

export default function MoreScreen({ user, pendingCount, failedCount, onOpen, onDataChanged, onForceSync, onLogout, refreshTick }: Props) {
  const [logs, setLogs] = useState<LocalAttendance[]>([]);
  const [password, setPassword] = useState(false);
  const { busy, run } = useBusy();
  const isOwner = user.role === "SHOP_OWNER";

  useEffect(() => {
    db.attendance.orderBy("date").reverse().filter((a) => a.employee === user.id).limit(4).toArray().then(setLogs);
  }, [refreshTick, user.id]);

  const markAttendance = (isIn: boolean) =>
    run(async () => {
      const now = new Date().toISOString();
      const today = localDate();
      await db.transaction("rw", [db.attendance, db.sync_queue], async () => {
        const existing = await db.attendance.where("date").equals(today).filter((a) => a.employee === user.id).first();
        if (isIn && existing?.check_in) throw new Error(`Bugun ${localTime(existing.check_in)} da kelgansiz deb belgilangan`);
        if (!isIn && !existing?.check_in) throw new Error("Avval ishga kelganingizni belgilang");
        const uuid = makeUuid();
        const record: LocalAttendance = {
          client_uuid: existing?.client_uuid ?? uuid,
          employee: user.id,
          date: today,
          check_in: isIn ? now : existing!.check_in,
          check_out: isIn ? null : now,
          status: existing?.status ?? "PRESENT",
          synced: 0,
        };
        await db.attendance.put(record);
        await enqueueOp(uuid, "attendance_upsert", { date: today, check_in: record.check_in, check_out: record.check_out });
      });
      toast(isIn ? "Ishga kelish belgilandi" : "Ishdan ketish belgilandi");
      onDataChanged();
    });

  const exportExcel = (type: string) =>
    run(async () => {
      const res = await apiRaw(`/reports/export/?type=${type}&file_format=xlsx`);
      await saveBlob(await res.blob(), `mebelpos_${type}_${localDate()}.xlsx`);
    });

  const checkUpdate = () =>
    run(async () => {
      const v = await api<{ version_name: string; version_code: number }>("/shops/app/version/");
      toast(v.version_code > APP_VERSION_CODE ? `Yangi versiya bor: v${v.version_name}` : "Eng oxirgi versiya o'rnatilgan");
    });

  const item = (icon: ReactNode, label: string, onClick: () => void, extra?: ReactNode) => (
    <button type="button" onClick={onClick} className="w-full p-3.5 flex items-center gap-3 text-sm font-medium hover:bg-slate-50 text-left">
      {icon}
      <span className="flex-1">{label}</span>
      {extra}
      <ChevronRight className="w-4 h-4 text-slate-300" />
    </button>
  );
  const tile = (Icon: typeof Users, tone: string, label: string, page: Page, show = true) =>
    show && (
      <button type="button" onClick={() => onOpen(page)} className="bg-white rounded-2xl shadow-sm p-4 text-left space-y-3 active:scale-[0.98] transition">
        <span className={`w-11 h-11 rounded-2xl flex items-center justify-center ${tone}`}>
          <Icon className="w-5 h-5" />
        </span>
        <span className="block text-sm font-semibold leading-snug">{label}</span>
      </button>
    );
  const group = "bg-white rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden";
  const icon = "w-5 h-5 text-brand-600";

  return (
    <div className="p-4 pt-1 pb-32 space-y-4 lg:max-w-3xl">
      <div className={`${cardCls} flex items-center gap-3`}>
        <Avatar name={user.full_name} className="w-12 h-12" />
        <div className="flex-1 min-w-0">
          <div className="text-base font-bold text-slate-900">{user.full_name}</div>
          <div className="text-xs text-slate-500">
            {user.phone} · {isOwner ? "Do'kon egasi" : "Xodim"}
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-700 text-xs font-bold">v{APP_VERSION_NAME}</span>
      </div>

      {!isOwner && (
        <div className={`${cardCls} space-y-3`}>
          <div className="text-sm font-bold flex items-center gap-2">
            <Clock className={icon} /> Keldi-ketdi
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <Btn tone="green" disabled={busy} onClick={() => markAttendance(true)}>
              Ishga keldim
            </Btn>
            <Btn tone="gray" disabled={busy} onClick={() => markAttendance(false)}>
              Ishdan ketdim
            </Btn>
          </div>
          {logs.map((a) => (
            <div key={a.client_uuid} className="flex justify-between text-xs text-slate-600">
              <span className="font-semibold">{a.date}</span>
              <span>
                {localTime(a.check_in)} – {localTime(a.check_out)}
                {a.late_minutes ? <span className="text-rose-600"> · {a.late_minutes} daq. kech</span> : null}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        {tile(FileText, "bg-indigo-100 text-indigo-800", "Smeta / Zakaz (Bron)", "quotes", can(user, "can_sell"))}
        {tile(ArrowDownToLine, "bg-emerald-100 text-emerald-800", "Kirimlar tarixi", "stock_in", can(user, "can_stock_in"))}
        {tile(History, "bg-teal-100 text-teal-800", "Savdolar va qaytarish", "sales")}
        {tile(Banknote, "bg-rose-100 text-rose-800", "Kirim-chiqim, kassa", "cash", can(user, "can_manage_expenses"))}
        {tile(Users, "bg-violet-100 text-violet-800", "Xodimlar va oylik", "staff", isOwner)}
        {tile(BarChart3, "bg-sky-100 text-sky-800", "Hisobotlar", "reports", can(user, "can_view_reports"))}
        {tile(Contact, "bg-amber-100 text-amber-800", "Mijozlar", "customers", can(user, "can_sell"))}
        {tile(Truck, "bg-lime-100 text-lime-800", "Ta'minotchilar", "suppliers", can(user, "can_stock_in"))}
        {tile(ClipboardList, "bg-orange-100 text-orange-800", "Kassa smenasi", "shift", can(user, "can_sell"))}
        {tile(Settings, "bg-slate-200 text-slate-700", "Do'kon sozlamalari", "settings", isOwner)}
      </div>

      {can(user, "can_view_reports") && (
        <div className={`${cardCls} space-y-2.5`}>
          <div className="text-sm font-bold flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Excelga yuklash
          </div>
          <div className="flex flex-wrap gap-2">
            {[["products", "Ombor"], ["sales", "Savdo"], ["debts", "Nasiya"], ["stock_in", "Kirim"], ["expenses", "Xarajat"]].map(([type, label]) => (
              <Btn key={type} small tone="gray" disabled={busy} onClick={() => exportExcel(type)}>
                {label}
              </Btn>
            ))}
          </div>
        </div>
      )}

      <div className={group}>
        {item(
          <CloudUpload className={failedCount ? "w-4 h-4 text-rose-600" : icon} />,
          "Yuborilmagan amallar",
          () => onOpen("queue"),
          <span className={`text-xs ${failedCount ? "text-rose-600 font-bold" : "text-slate-500"}`}>
            {failedCount ? `${failedCount} xato` : pendingCount}
          </span>
        )}
        {item(<RefreshCw className={icon} />, "To'liq sinxronlash", onForceSync)}
        {item(<KeyRound className={icon} />, "Parolni o'zgartirish", () => setPassword(true))}
        {item(<Smartphone className={icon} />, "Yangilanishni tekshirish", checkUpdate)}
      </div>

      <Btn tone="red" onClick={onLogout}>
        <Power className="w-4 h-4" /> Tizimdan chiqish
      </Btn>
      {password && <PasswordSheet onClose={() => setPassword(false)} />}
    </div>
  );
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const { busy, run } = useBusy();
  return (
    <Sheet title="Parolni o'zgartirish" onClose={onClose}>
      <Field label="Joriy parol">
        <input type="password" autoComplete="current-password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} className={inputCls} />
      </Field>
      <Field label="Yangi parol (kamida 6 belgi)">
        <input type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} className={inputCls} />
      </Field>
      <Btn
        disabled={busy || !oldPw || newPw.length < 6}
        onClick={() =>
          run(async () => {
            await api("/auth/change-password/", "POST", { old_password: oldPw, new_password: newPw });
            toast("Parol o'zgartirildi");
            onClose();
          })
        }
      >
        Saqlash
      </Btn>
    </Sheet>
  );
}
