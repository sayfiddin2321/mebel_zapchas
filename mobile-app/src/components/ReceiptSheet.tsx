import { Capacitor } from "@capacitor/core";
import { MessageCircle, Printer, Send, Share2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { db, type LocalDebt, type LocalSale } from "../lib/db";
import { shareText } from "../lib/files";
import {
  openTelegramShare,
  openWhatsAppShare,
  printInBrowser,
  printViaRawBT,
  receiptNumber,
  receiptText,
} from "../lib/receipt";
import { Btn, Sheet, toast } from "./ui";

export default function ReceiptSheet({ sale, onClose, children }: { sale: LocalSale; onClose: () => void; children?: ReactNode }) {
  const isAndroid = Capacitor.isNativePlatform() || /Android/i.test(navigator.userAgent);

  const [debt, setDebt] = useState<LocalDebt | null>(null);
  useEffect(() => {
    if (sale.debt_amount > 0) db.debts.filter((d) => d.sale_uuid === sale.client_uuid).first().then((d) => setDebt(d ?? null));
  }, [sale]);

  const text = receiptText(sale, debt);

  async function share() {
    try {
      if ((await shareText(`Chek ${receiptNumber(sale)}`, text)) === "copied") toast("Chek matni nusxalandi");
    } catch {
      // foydalanuvchi ulashishni bekor qildi
    }
  }

  return (
    <Sheet title={`Chek № ${receiptNumber(sale)}`} onClose={onClose}>
      <pre className="w-fit max-w-full mx-auto p-4 rounded-xl bg-slate-50 border border-slate-200 text-[13px] leading-snug font-mono whitespace-pre-wrap overflow-x-auto">
        {text}
      </pre>
      <div className="grid grid-cols-2 gap-2">
        <Btn onClick={() => openTelegramShare(text)} className="!bg-sky-500 hover:!bg-sky-600">
          <Send className="w-4 h-4" /> Telegram
        </Btn>
        <Btn tone="green" onClick={() => openWhatsAppShare(text, sale.customer_phone)}>
          <MessageCircle className="w-4 h-4" /> WhatsApp
        </Btn>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Btn tone="gray" onClick={() => (isAndroid ? printViaRawBT(sale, debt) : printInBrowser(sale, debt))}>
          <Printer className="w-4 h-4" /> Chop etish
        </Btn>
        <Btn tone="gray" onClick={share}>
          <Share2 className="w-4 h-4" /> Nusxalash
        </Btn>
      </div>
      {isAndroid && <p className="text-xs text-slate-500">Termoprinter uchun telefonga RawBT ilovasi o&apos;rnatilgan bo&apos;lishi kerak.</p>}
      {children}
    </Sheet>
  );
}
