import { MessageCircle, Printer, Send, Settings2, Share2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { db, type LocalDebt, type LocalSale } from "../lib/db";
import { shareText } from "../lib/files";
import { getPrinterConfig, printerSummary, printSaleReceipt, type PrinterConfig } from "../lib/printer";
import { openTelegramShare, openWhatsAppShare, receiptNumber, receiptText } from "../lib/receipt";
import { getShopMeta } from "../lib/sync";
import { formatUZS, localDateTime } from "../lib/util";
import PrinterSettingsPanel from "./PrinterSettingsPanel";
import { Btn, Sheet, toast, useBusy } from "./ui";

export default function ReceiptSheet({ sale, onClose, children }: { sale: LocalSale; onClose: () => void; children?: ReactNode }) {
  const [debt, setDebt] = useState<LocalDebt | null>(null);
  const [cfg, setCfg] = useState<PrinterConfig>(getPrinterConfig);
  const [showPrinterSetup, setShowPrinterSetup] = useState(false);
  const { busy, run } = useBusy();
  const shop = getShopMeta();

  useEffect(() => {
    if (sale.debt_amount > 0) db.debts.filter((d) => d.sale_uuid === sale.client_uuid).first().then((d) => setDebt(d ?? null));
  }, [sale]);

  const text = receiptText(sale, debt, cfg.paperWidth);
  const net = sale.total_amount - sale.discount_amount;

  const handlePrint = () =>
    run(async () => {
      await printSaleReceipt(sale, debt);
      toast("Chek printerga yuborildi!");
    });

  async function share() {
    try {
      if ((await shareText(`Chek ${receiptNumber(sale)}`, text)) === "copied") toast("Chek matni nusxalandi");
    } catch {
      // foydalanuvchi ulashishni bekor qildi
    }
  }

  return (
    <Sheet title={`Chek № ${receiptNumber(sale)}`} onClose={onClose}>
      {showPrinterSetup ? (
        <div className="space-y-3">
          <PrinterSettingsPanel onChanged={setCfg} />
          <Btn onClick={() => setShowPrinterSetup(false)}>Chekka qaytish</Btn>
        </div>
      ) : (
        <>
          {/* To'q qora, chiroyli vizual chek ko'rinishi */}
          <div className="w-full max-w-[340px] mx-auto p-4 rounded-2xl bg-white border-2 border-slate-900 text-slate-950 shadow-sm space-y-2.5">
            <div className="text-center pb-2 border-b-2 border-slate-900">
              <div className="text-lg font-black uppercase tracking-wide leading-tight">{shop?.name || "SavdoPOS"}</div>
              {shop?.address && <div className="text-xs font-bold mt-0.5">{shop.address}</div>}
              {shop?.phone && <div className="text-xs font-bold">Tel: {shop.phone}</div>}
            </div>
            <div className="text-xs font-bold space-y-0.5 pb-2 border-b border-slate-900">
              <div className="flex justify-between gap-2">
                <span>Chek: #{receiptNumber(sale)}</span>
                <span className="tabular-nums">{localDateTime(sale.sold_at)}</span>
              </div>
              {sale.sold_by_name && <div>Sotuvchi: {sale.sold_by_name}</div>}
              {sale.customer_name && sale.customer_name !== "Naqd mijoz" && (
                <div>
                  Mijoz: {sale.customer_name}
                  {sale.customer_phone ? ` (${sale.customer_phone})` : ""}
                </div>
              )}
            </div>
            <div className="divide-y divide-dashed divide-slate-400">
              {sale.items.map((it, idx) => (
                <div key={idx} className="py-1.5">
                  <div className="text-[13px] font-extrabold leading-snug">{it.name}</div>
                  <div className="flex justify-between text-xs font-bold tabular-nums mt-0.5">
                    <span>
                      {it.quantity} {it.unit} × {Math.round(it.unit_price).toLocaleString("ru-RU")}
                    </span>
                    <span className="font-black">{Math.round(it.subtotal).toLocaleString("ru-RU")}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="pt-2 border-t-2 border-slate-900 space-y-1 text-xs font-bold">
              {sale.discount_amount > 0 && (
                <>
                  <div className="flex justify-between">
                    <span>Summa:</span>
                    <span className="tabular-nums">{formatUZS(sale.total_amount)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Chegirma:</span>
                    <span className="tabular-nums">-{formatUZS(sale.discount_amount)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between items-baseline text-base font-black border-y-2 border-slate-900 py-1.5 my-1">
                <span>JAMI:</span>
                <span className="tabular-nums">{formatUZS(net)}</span>
              </div>
              {sale.paid_cash > 0 && (
                <div className="flex justify-between">
                  <span>Naqd:</span>
                  <span className="tabular-nums">{formatUZS(sale.paid_cash)}</span>
                </div>
              )}
              {sale.paid_card > 0 && (
                <div className="flex justify-between">
                  <span>Karta:</span>
                  <span className="tabular-nums">{formatUZS(sale.paid_card)}</span>
                </div>
              )}
              {sale.debt_amount > 0 && (
                <div className="flex justify-between">
                  <span>Nasiya:</span>
                  <span className="tabular-nums">{formatUZS(sale.debt_amount)}</span>
                </div>
              )}
              {debt && sale.debt_amount > 0 && (
                <div className="mt-1.5 p-2 rounded-lg border-2 border-slate-900 text-[11px] font-bold space-y-0.5">
                  <div className="text-center font-black uppercase">Nasiya ma&apos;lumoti</div>
                  <div>Tel: {debt.customer_phone}</div>
                  {debt.customer_address && <div>Manzil: {debt.customer_address}</div>}
                  <div>Qaytarish sanasi: {debt.due_date.split("-").reverse().join(".")}</div>
                </div>
              )}
            </div>
            {shop?.receipt_footer && (
              <div className="text-center text-xs font-extrabold pt-2 border-t border-dashed border-slate-900">
                {shop.receipt_footer}
              </div>
            )}
          </div>

          <Btn disabled={busy} onClick={handlePrint}>
            <Printer className="w-4 h-4" /> {busy ? "Chop etilmoqda..." : `Chek chiqarish (${printerSummary(cfg)})`}
          </Btn>

          <div className="grid grid-cols-2 gap-2">
            <Btn onClick={() => openTelegramShare(text)} className="!bg-sky-500 hover:!bg-sky-600">
              <Send className="w-4 h-4" /> Telegram
            </Btn>
            <Btn tone="green" onClick={() => openWhatsAppShare(text, sale.customer_phone)}>
              <MessageCircle className="w-4 h-4" /> WhatsApp
            </Btn>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Btn tone="gray" onClick={share}>
              <Share2 className="w-4 h-4" /> Nusxalash
            </Btn>
            <Btn tone="gray" onClick={() => setShowPrinterSetup(true)}>
              <Settings2 className="w-4 h-4" /> Printer sozlamasi
            </Btn>
          </div>
          {children}
        </>
      )}
    </Sheet>
  );
}
