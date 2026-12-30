import { useEffect, useState } from "react";
import { Calendar, CheckCircle2, MessageCircle, Printer, Send, Share2, ShoppingBag, XCircle } from "lucide-react";
import { db, type LocalQuote } from "../lib/db";
import { api } from "../lib/api";
import { shareText } from "../lib/files";
import { getPrinterConfig, printerSummary, printReceiptText } from "../lib/printer";
import { openTelegramShare, openWhatsAppShare, quoteReceiptText, quoteText } from "../lib/receipt";
import { addDays, formatUZS, parseNum } from "../lib/util";
import { Btn, cardCls, Chip, confirmAsk, Empty, Field, inputCls, NumInput, ScreenHeader, Sheet, toast, useBusy } from "../components/ui";
import type { PageProps } from "./CashScreens";

const STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  RESERVED: { label: "Bron qilingan", cls: "bg-amber-50 text-amber-800" },
  OPEN: { label: "Smeta", cls: "bg-blue-50 text-blue-700" },
  CONVERTED: { label: "Sotilgan", cls: "bg-emerald-50 text-emerald-700" },
  CANCELLED: { label: "Bekor", cls: "bg-slate-100 text-slate-500" },
};

export default function QuotesScreen({ onBack, onDataChanged, refreshTick }: PageProps) {
  const [quotes, setQuotes] = useState<LocalQuote[]>([]);
  const [filter, setFilter] = useState<"ACTIVE" | "HISTORY">("ACTIVE");
  const [preview, setPreview] = useState<LocalQuote | null>(null);
  const [converting, setConverting] = useState<LocalQuote | null>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    db.quotes.orderBy("created_at").reverse().toArray().then(setQuotes);
  }, [refreshTick]);

  const list = quotes.filter((q) =>
    filter === "ACTIVE" ? q.status === "OPEN" || q.status === "RESERVED" : q.status === "CONVERTED" || q.status === "CANCELLED"
  );

  const handleCancel = async (q: LocalQuote) => {
    if (!q.id) return toast("Avval server bilan sinxronlang", true);
    if (!(await confirmAsk(q.is_reserved ? "Bron bekor qilinib, tovarlar omborga qaytarilsinmi?" : "Smeta bekor qilinsinmi?"))) return;
    run(async () => {
      await api(`/sales/quotes/${q.id}/cancel/`, "POST");
      toast(q.is_reserved ? "Bron bekor qilindi va tovar omborga qaytdi" : "Smeta bekor qilindi");
      onDataChanged();
    });
  };

  return (
    <div className="p-4 pb-28 space-y-3 lg:max-w-3xl">
      <ScreenHeader title="Smeta / Zakaz (Bron)" onBack={onBack} />

      <div className="flex gap-2">
        <Chip active={filter === "ACTIVE"} onClick={() => setFilter("ACTIVE")}>
          Faol ({quotes.filter((q) => q.status === "OPEN" || q.status === "RESERVED").length})
        </Chip>
        <Chip active={filter === "HISTORY"} onClick={() => setFilter("HISTORY")}>
          Tarix ({quotes.filter((q) => q.status === "CONVERTED" || q.status === "CANCELLED").length})
        </Chip>
      </div>

      {list.length === 0 && (
        <Empty>
          Hozircha smeta yoki bron yo&apos;q. Savdo bo&apos;limida savat yig&apos;ib «Smeta / Bron» tugmasini bosing.
        </Empty>
      )}

      <div className="space-y-3">
        {list.map((q) => {
          const st = STATUS_STYLE[q.status] || STATUS_STYLE.OPEN;
          const net = Math.max(0, q.total_amount - q.discount_amount);
          const text = quoteText(q);
          return (
            <div key={q.client_uuid} className={`${cardCls} space-y-3`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-base font-bold text-slate-900">
                    {q.customer_name || "Mijoz"} <span className="text-xs font-normal text-slate-400">#{q.id ?? "offline"}</span>
                  </div>
                  {q.customer_phone && <div className="text-xs text-slate-500">{q.customer_phone}</div>}
                </div>
                <span className={`px-2.5 py-1 rounded-xl text-xs font-bold ${st.cls}`}>{st.label}</span>
              </div>

              <div className="text-xs text-slate-600 space-y-1">
                {q.items.map((it, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="truncate">
                      {it.product_name} {it.warehouse_location ? `[${it.warehouse_location}]` : ""} ({it.quantity} {it.unit_name})
                    </span>
                    <b className="shrink-0">{formatUZS(it.subtotal)}</b>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <div>
                  <div className="text-xs text-slate-400 flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Muddat: {q.valid_until || "—"}
                  </div>
                  <div className="text-lg font-bold text-blue-700">{formatUZS(net)}</div>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => openTelegramShare(text)}
                    className="p-2.5 rounded-xl bg-sky-50 text-sky-600 hover:bg-sky-100"
                    title="Telegram'ga yuborish"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openWhatsAppShare(text, q.customer_phone)}
                    className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600 hover:bg-emerald-100"
                    title="WhatsApp'ga yuborish"
                  >
                    <MessageCircle className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreview(q)}
                    className="p-2.5 rounded-xl bg-slate-100 text-slate-700"
                    title="Chek matni"
                  >
                    <Share2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {(q.status === "OPEN" || q.status === "RESERVED") && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Btn small tone="green" disabled={busy || !q.id} onClick={() => setConverting(q)}>
                    <ShoppingBag className="w-3.5 h-3.5" /> Savdoga o&apos;tkazish
                  </Btn>
                  <Btn small tone="red" disabled={busy || !q.id} onClick={() => handleCancel(q)}>
                    <XCircle className="w-3.5 h-3.5" /> Bekor qilish
                  </Btn>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {preview && (
        <QuoteShareSheet quote={preview} onClose={() => setPreview(null)} />
      )}

      {converting && (
        <ConvertQuoteSheet
          quote={converting}
          onClose={() => setConverting(null)}
          onDone={() => {
            setConverting(null);
            onDataChanged();
          }}
        />
      )}
    </div>
  );
}

export function QuoteShareSheet({ quote, onClose }: { quote: LocalQuote; onClose: () => void }) {
  const text = quoteText(quote);
  const cfg = getPrinterConfig();
  const { busy, run } = useBusy();
  const handlePrint = () =>
    run(async () => {
      await printReceiptText(quoteReceiptText(quote, cfg.paperWidth), `Smeta #${quote.id ?? quote.client_uuid.slice(0, 6)}`);
      toast("Smeta printerga yuborildi!");
    });
  return (
    <Sheet title={quote.is_reserved ? "Zakaz (Bron) cheki" : "Smeta hisob-kitobi"} onClose={onClose}>
      <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs leading-relaxed font-mono whitespace-pre-wrap overflow-x-auto">
        {text}
      </pre>
      <Btn disabled={busy} onClick={handlePrint}>
        <Printer className="w-4 h-4" /> {busy ? "Chop etilmoqda..." : `Chop etish (${printerSummary(cfg)})`}
      </Btn>
      <div className="grid grid-cols-2 gap-2">
        <Btn onClick={() => openTelegramShare(text)} className="!bg-sky-500 hover:!bg-sky-600">
          <Send className="w-4 h-4" /> Telegram
        </Btn>
        <Btn tone="green" onClick={() => openWhatsAppShare(text, quote.customer_phone)}>
          <MessageCircle className="w-4 h-4" /> WhatsApp
        </Btn>
      </div>
      <Btn
        tone="gray"
        onClick={async () => {
          if ((await shareText("Smeta", text)) === "copied") toast("Smeta matni nusxalandi");
        }}
      >
        <Share2 className="w-4 h-4" /> Matnni nusxalash / Ulashish
      </Btn>
    </Sheet>
  );
}

function ConvertQuoteSheet({ quote, onClose, onDone }: { quote: LocalQuote; onClose: () => void; onDone: () => void }) {
  const net = Math.max(0, quote.total_amount - quote.discount_amount);
  const [payType, setPayType] = useState<"CASH" | "CARD" | "NASIYA">("CASH");
  const [paidAmount, setPaidAmount] = useState("0");
  const [dueDate, setDueDate] = useState(addDays(7));
  const [address, setAddress] = useState("");
  useEffect(() => {
    if (quote.customer_phone) db.customers.filter((c) => c.phone === quote.customer_phone).first().then((c) => setAddress(c?.address || ""));
  }, [quote]);
  const { busy, run } = useBusy();

  const submit = () =>
    run(async () => {
      if (payType === "NASIYA" && !quote.customer_phone) {
        throw new Error("Nasiya uchun smetada mijoz telefon raqami bo'lishi kerak.");
      }
      await api(`/sales/quotes/${quote.id}/convert/`, "POST", {
        payment_type: payType === "NASIYA" && parseNum(paidAmount) > 0 ? "MIXED" : payType,
        paid_amount: payType === "NASIYA" ? parseNum(paidAmount) : net,
        due_date: payType === "NASIYA" ? dueDate : undefined,
        customer_address: payType === "NASIYA" ? address.trim() : "",
      });
      toast("Smeta muvaffaqiyatli savdoga aylantirildi!");
      onDone();
    });

  return (
    <Sheet title={`Savdoga o'tkazish — ${formatUZS(net)}`} onClose={onClose}>
      <div className="flex gap-2">
        <Chip active={payType === "CASH"} onClick={() => setPayType("CASH")}>Naqd</Chip>
        <Chip active={payType === "CARD"} onClick={() => setPayType("CARD")}>Karta</Chip>
        <Chip active={payType === "NASIYA"} onClick={() => setPayType("NASIYA")}>Nasiya</Chip>
      </div>
      {payType === "NASIYA" && (
        <div className="space-y-3">
          <Field label="Boshlang'ich to'lov (ixtiyoriy)">
            <NumInput value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} />
          </Field>
          <Field label="Yashash manzili">
            <input value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Qaytarish sanasi">
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm" />
          </Field>
        </div>
      )}
      <Btn tone="green" disabled={busy} onClick={submit}>
        <CheckCircle2 className="w-4 h-4" /> {busy ? "Saqlanmoqda..." : "Savdoni tasdiqlash"}
      </Btn>
    </Sheet>
  );
}
