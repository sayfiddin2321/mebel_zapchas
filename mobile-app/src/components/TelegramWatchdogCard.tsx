import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Send, Unlink } from "lucide-react";
import { api } from "../lib/api";
import { Btn, Field, inputCls, toast, useBusy } from "./ui";

interface ShopTgState {
  chat_id: string;
  is_linked: boolean;
  bot_configured: boolean;
  bot_username: string;
  link_url: string;
  is_enabled: boolean;
  daily_report_enabled: boolean;
  daily_report_hour: number;
  alert_returns: boolean;
  alert_discounts: boolean;
  discount_threshold_pct: number;
  alert_cash_out: boolean;
  alert_write_off: boolean;
  alert_low_stock: boolean;
  allow_ai_chat: boolean;
  last_daily_report_date: string | null;
}

export default function TelegramWatchdogCard() {
  const [st, setSt] = useState<ShopTgState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const { busy, run } = useBusy();

  const load = () => {
    api<ShopTgState>("/telegram/shop-settings/")
      .then((d) => {
        setSt(d);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  };

  useEffect(load, []);

  if (!loaded || !st) return null;

  const save = () =>
    run(async () => {
      const updated = await api<ShopTgState>("/telegram/shop-settings/", "PATCH", {
        chat_id: st.chat_id.trim(),
        is_enabled: st.is_enabled,
        daily_report_enabled: st.daily_report_enabled,
        daily_report_hour: Number(st.daily_report_hour),
        alert_returns: st.alert_returns,
        alert_discounts: st.alert_discounts,
        discount_threshold_pct: Number(st.discount_threshold_pct) || 5,
        alert_cash_out: st.alert_cash_out,
        alert_write_off: st.alert_write_off,
        alert_low_stock: st.alert_low_stock,
        allow_ai_chat: st.allow_ai_chat,
      });
      setSt(updated);
      toast("Telegram Nazoratchi sozlamalari saqlandi!");
    });

  const testSend = () =>
    run(async () => {
      const res = await api<{ ok: boolean; message: string }>("/telegram/shop-settings/test/", "POST");
      toast(res.message || "Hisobot yuborildi!");
    });

  const unlink = () =>
    run(async () => {
      const updated = await api<ShopTgState>("/telegram/shop-settings/unlink/", "POST");
      setSt(updated);
      toast("Telegram uzildi");
    });

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <Send className="w-4 h-4 text-sky-600" /> Telegram «Cho&apos;ntak Nazoratchi»
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Kechki hisobot, xodim nazorati (vozvrat, katta chegirma, kassadan pul chiqishi), kam qolgan tovar signali va Telegramda AI suhbat.
          </p>
        </div>
        {st.is_linked && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-bold shrink-0">
            <CheckCircle2 className="w-3.5 h-3.5" /> Ulangan
          </span>
        )}
      </div>

      {!st.bot_configured ? (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
          Telegram bot hali Super Admin panelidan faollashtirilmagan.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {st.link_url && (
              <a
                href={st.link_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-sm"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {st.is_linked ? "Boshqa telefon / sherik ulash" : "1 bosishda Telegramga ulash"}
              </a>
            )}
            {st.is_linked && (
              <>
                <Btn small tone="green" disabled={busy} onClick={testSend}>
                  <Send className="w-3.5 h-3.5" /> Bugungi hisobotni yuborish
                </Btn>
                <Btn small tone="gray" disabled={busy} onClick={unlink}>
                  <Unlink className="w-3.5 h-3.5" /> Uzish
                </Btn>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="Telegram Chat ID (avto to'ladi yoki qo'lda)">
              <input
                value={st.chat_id}
                onChange={(e) => setSt({ ...st, chat_id: e.target.value })}
                placeholder="Masalan: 123456789"
                className={`${inputCls} font-mono`}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Kechki hisobot soati">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={st.daily_report_hour}
                  onChange={(e) => setSt({ ...st, daily_report_hour: Number(e.target.value) })}
                  className={inputCls}
                />
              </Field>
              <Field label="Chegirma signali (%)">
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={st.discount_threshold_pct}
                  onChange={(e) => setSt({ ...st, discount_threshold_pct: Number(e.target.value) })}
                  className={inputCls}
                />
              </Field>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.daily_report_enabled} onChange={(e) => setSt({ ...st, daily_report_enabled: e.target.checked })} />
              Avtomatik kechki hisobot ({String(st.daily_report_hour).padStart(2, "0")}:00)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.alert_returns} onChange={(e) => setSt({ ...st, alert_returns: e.target.checked })} />
              Vozvrat / chek bekor qilinganda signal
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.alert_discounts} onChange={(e) => setSt({ ...st, alert_discounts: e.target.checked })} />
              Katta chegirma ({st.discount_threshold_pct}%+) berilganda signal
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.alert_cash_out} onChange={(e) => setSt({ ...st, alert_cash_out: e.target.checked })} />
              Kassadan pul olish / xarajat signali
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.alert_write_off} onChange={(e) => setSt({ ...st, alert_write_off: e.target.checked })} />
              Ombordan hisobdan chiqarish signali
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={st.alert_low_stock} onChange={(e) => setSt({ ...st, alert_low_stock: e.target.checked })} />
              Kam qolgan tovar + 3 kunlik muddat signali
            </label>
            <label className="flex items-center gap-2 cursor-pointer sm:col-span-2">
              <input type="checkbox" className="w-4 h-4" checked={st.allow_ai_chat} onChange={(e) => setSt({ ...st, allow_ai_chat: e.target.checked })} />
              Telegramda matn va ovozli AI hisobot suhbati
            </label>
          </div>

          <Btn small disabled={busy} onClick={save}>
            Telegram sozlamalarini saqlash
          </Btn>
        </>
      )}
    </div>
  );
}
