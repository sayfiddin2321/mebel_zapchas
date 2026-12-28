import { Capacitor } from "@capacitor/core";
import { Printer, Share2 } from "lucide-react";
import type { ReactNode } from "react";
import type { LocalSale } from "../lib/db";
import { shareText } from "../lib/files";
import { printInBrowser, printViaRawBT, receiptNumber, receiptText } from "../lib/receipt";
import { Btn, Sheet, toast } from "./ui";

export default function ReceiptSheet({ sale, onClose, children }: { sale: LocalSale; onClose: () => void; children?: ReactNode }) {
  const isAndroid = Capacitor.isNativePlatform() || /Android/i.test(navigator.userAgent);

  async function share() {
    try {
      if ((await shareText(`Chek ${receiptNumber(sale)}`, receiptText(sale))) === "copied") toast("Chek matni nusxalandi");
    } catch {
      // foydalanuvchi ulashishni bekor qildi
    }
  }

  return (
    <Sheet title={`Chek № ${receiptNumber(sale)}`} onClose={onClose}>
      <pre className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[12px] leading-snug font-mono whitespace-pre-wrap overflow-x-auto">
        {receiptText(sale)}
      </pre>
      <div className="grid grid-cols-2 gap-2">
        <Btn onClick={() => (isAndroid ? printViaRawBT(sale) : printInBrowser(sale))}>
          <Printer className="w-4 h-4" /> Chop etish
        </Btn>
        <Btn tone="gray" onClick={share}>
          <Share2 className="w-4 h-4" /> Ulashish
        </Btn>
      </div>
      {isAndroid && <p className="text-[11px] text-slate-500">Termoprinter uchun telefonga RawBT ilovasi o&apos;rnatilgan bo&apos;lishi kerak.</p>}
      {children}
    </Sheet>
  );
}
