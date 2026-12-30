import { MessageCircle, Printer, Send, Settings2, Share2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { db, type LocalDebt, type LocalSale } from "../lib/db";
import { shareText } from "../lib/files";
import { getPrinterConfig, printerSummary, printReceiptText, type PrinterConfig } from "../lib/printer";
import { openTelegramShare, openWhatsAppShare, receiptNumber, receiptText } from "../lib/receipt";
import PrinterSettingsPanel from "./PrinterSettingsPanel";
import { Btn, Sheet, toast, useBusy } from "./ui";

export default function ReceiptSheet({ sale, onClose, children }: { sale: LocalSale; onClose: () => void; children?: ReactNode }) {
  const [debt, setDebt] = useState<LocalDebt | null>(null);
  const [cfg, setCfg] = useState<PrinterConfig>(getPrinterConfig);
  const [showPrinterSetup, setShowPrinterSetup] = useState(false);
  const { busy, run } = useBusy();

  useEffect(() => {
    if (sale.debt_amount > 0) db.debts.filter((d) => d.sale_uuid === sale.client_uuid).first().then((d) => setDebt(d ?? null));
  }, [sale]);

  const text = receiptText(sale, debt, cfg.paperWidth);

  const handlePrint = () =>
    run(async () => {
      await printReceiptText(text, `Chek #${receiptNumber(sale)}`);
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
          <pre className="w-fit max-w-full mx-auto p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-[12px] sm:text-[13px] leading-snug font-mono whitespace-pre-wrap overflow-x-auto">
            {text}
          </pre>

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
