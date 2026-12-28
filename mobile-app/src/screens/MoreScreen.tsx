import { useEffect, useState, type ReactNode } from "react";
import {
  BarChart3, Banknote, ChevronRight, ClipboardList, Clock, CloudUpload, Contact, FileSpreadsheet, History, KeyRound, Power, RefreshCw,
  Settings, Smartphone, Truck, Users,
} from "lucide-react";
import { db, enqueueOp, makeUuid, type LocalAttendance } from "../lib/db";
import { api, apiRaw, APP_VERSION_CODE, APP_VERSION_NAME } from "../lib/api";
import { can, type AuthUser } from "../lib/sync";
import { saveBlob } from "../lib/files";
import { localDate, localTime } from "../lib/util";
import { Btn, cardCls, Field, inputCls, Sheet, toast, useBusy } from "../components/ui";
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
  const group = "bg-white rounded-2xl border border-slate-200/80 divide-y divide-slate-100 overflow-hidden";
  const icon = "w-4 h-4 text-blue-600";

  return (
    <div className="p-4 pb-28 space-y-4 lg:max-w-3xl">
      <div className={`${cardCls} flex items-center justify-between`}>
        <div>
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

      <div className={group}>
        {item(<History className={icon} />, "Savdolar tarixi va qaytarish", () => onOpen("sales"))}
        {can(user, "can_sell") && item(<ClipboardList className={icon} />, "Kassa smenasi", () => onOpen("shift"))}
        {can(user, "can_manage_expenses") && item(<Banknote className={icon} />, "Xarajat va kassa", () => onOpen("cash"))}
        {can(user, "can_sell") && item(<Contact className={icon} />, "Mijozlar", () => onOpen("customers"))}
        {can(user, "can_stock_in") && item(<Truck className={icon} />, "Ta'minotchilar va qarzlar", () => onOpen("suppliers"))}
        {can(user, "can_view_reports") && item(<BarChart3 className={icon} />, "Hisobotlar", () => onOpen("reports"))}
        {isOwner && item(<Users className={icon} />, "Xodimlar, davomat, oylik", () => onOpen("staff"))}
        {isOwner && item(<Settings className={icon} />, "Do'kon sozlamalari", () => onOpen("settings"))}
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
