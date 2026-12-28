import { useEffect, useMemo, useState } from "react";
import { db, type LocalSale } from "../lib/db";
import { api } from "../lib/api";
import { receiptNumber } from "../lib/receipt";
import { formatUZS, localDate, localDateTime, parseNum } from "../lib/util";
import { Btn, Chip, Empty, Field, inputCls, NumInput, ScreenHeader, SearchBox, Sheet, toast, useBusy, useLimited } from "../components/ui";
import ReceiptSheet from "../components/ReceiptSheet";

export const PAYMENT_LABELS: Record<string, string> = {
  CASH: "Naqd", CARD: "Karta", SPLIT: "Naqd + Karta", NASIYA: "Nasiya", MIXED: "Qisman nasiya",
};

export default function SalesScreen({ onBack, onDataChanged, refreshTick }: { onBack: () => void; onDataChanged: () => void; refreshTick: number }) {
  const [sales, setSales] = useState<LocalSale[]>([]);
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [openUuid, setOpenUuid] = useState<string | null>(null);
  const [returning, setReturning] = useState<LocalSale | null>(null);

  useEffect(() => {
    db.sales.orderBy("sold_at").reverse().toArray().then(setSales);
  }, [refreshTick]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sales.filter(
      (s) =>
        (!day || localDate(s.sold_at) === day) &&
        (!q || `${receiptNumber(s)} ${s.customer_name} ${s.customer_phone} ${s.items.map((i) => i.name).join(" ")}`.toLowerCase().includes(q))
    );
  }, [sales, query, day]);
  const { shown, more } = useLimited(filtered, query + day);
  const selected = sales.find((s) => s.client_uuid === openUuid) ?? null;

  return (
    <div className="p-4 pb-28 space-y-3">
      <ScreenHeader title="Savdolar tarixi" onBack={onBack} />
      <div className="flex gap-2">
        <SearchBox value={query} onChange={setQuery} placeholder="Chek raqami, mijoz yoki tovar..." />
        <input aria-label="Sana" type="date" value={day} onChange={(e) => setDay(e.target.value)} className={`${inputCls} !w-40`} />
      </div>
      {filtered.length === 0 && <Empty>Savdo topilmadi</Empty>}
      <div className="space-y-2">
        {shown.map((s) => (
          <button
            key={s.client_uuid}
            type="button"
            onClick={() => setOpenUuid(s.client_uuid)}
            className="w-full text-left bg-white rounded-2xl p-3.5 border border-slate-200/70 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900">
                № {receiptNumber(s)} · {s.customer_name}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{s.items.map((i) => i.name).join(", ")}</div>
              <div className="text-[11px] text-slate-400">
                {localDateTime(s.sold_at)} · {s.sold_by_name}
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className={`text-sm font-bold ${s.is_returned ? "line-through text-slate-400" : ""}`}>{formatUZS(s.total_amount - s.discount_amount)}</div>
              <div className="text-[11px] text-slate-500">
                {s.is_returned ? "Qaytarilgan" : s.returned_amount > 0 ? "Qisman qaytgan" : PAYMENT_LABELS[s.payment_type]}
              </div>
              {!s.synced && <div className="text-[11px] text-amber-600">Yuborilmagan</div>}
            </div>
          </button>
        ))}
      </div>
      {more}
      {selected && !returning && (
        <ReceiptSheet sale={selected} onClose={() => setOpenUuid(null)}>
          {!selected.is_returned && (
            <Btn tone="red" disabled={!selected.id} onClick={() => setReturning(selected)}>
              {selected.id ? "Tovarni qaytarish" : "Qaytarish uchun avval sinxronlang"}
            </Btn>
          )}
        </ReceiptSheet>
      )}
      {returning && (
        <ReturnSheet
          sale={returning}
          onClose={() => setReturning(null)}
          onDone={() => {
            setReturning(null);
            setOpenUuid(null);
            onDataChanged();
          }}
        />
      )}
    </div>
  );
}

function ReturnSheet({ sale, onClose, onDone }: { sale: LocalSale; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<"CASH" | "CARD">(sale.paid_card > sale.paid_cash ? "CARD" : "CASH");
  const { busy, run } = useBusy();
  const rows = sale.items.filter((i) => i.id && i.quantity > i.returned_quantity);
  const picked = rows.map((i) => ({ item: i, quantity: parseNum(qty[i.id!]) })).filter((r) => r.quantity > 0);
  const tooMany = picked.some((r) => r.quantity > r.item.quantity - r.item.returned_quantity);
  const ratio = sale.total_amount ? (sale.total_amount - sale.discount_amount) / sale.total_amount : 0;
  const amount = picked.reduce((sum, r) => sum + r.quantity * r.item.unit_price * ratio, 0);

  const submit = () =>
    run(async () => {
      const res = await api<{ return: { refund_amount: string; debt_reduced: string } }>(`/sales/orders/${sale.id}/return/`, "POST", {
        items: picked.map((r) => ({ sale_item: r.item.id, quantity: r.quantity })),
        reason,
        refund_method: method,
      });
      toast(`Qaytarildi. Mijozga: ${formatUZS(res.return.refund_amount)}, qarzdan: ${formatUZS(res.return.debt_reduced)}`);
      onDone();
    });

  return (
    <Sheet title="Tovarni qaytarish" onClose={onClose}>
      {rows.map((i) => {
        const left = i.quantity - i.returned_quantity;
        return (
          <div key={i.id} className="flex items-center gap-3">
            <div className="flex-1 min-w-0 text-sm">
              <div className="font-semibold truncate">{i.name}</div>
              <div className="text-xs text-slate-500">
                Ko&apos;pi bilan {left} {i.unit}
              </div>
            </div>
            <NumInput aria-label={`${i.name} miqdori`} placeholder="0" value={qty[i.id!] ?? ""} onChange={(e) => setQty({ ...qty, [i.id!]: e.target.value })} className="!w-24 text-center" />
            <Btn small tone="gray" onClick={() => setQty({ ...qty, [i.id!]: String(left) })}>
              Hammasi
            </Btn>
          </div>
        );
      })}
      <Field label="Sababi">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Masalan: o'lchami to'g'ri kelmadi" className={inputCls} />
      </Field>
      <div className="flex items-center gap-2">
        <span className="text-xs text-slate-500">Pul qaytarish:</span>
        <Chip active={method === "CASH"} onClick={() => setMethod("CASH")}>
          Naqd
        </Chip>
        <Chip active={method === "CARD"} onClick={() => setMethod("CARD")}>
          Karta
        </Chip>
      </div>
      <div className="p-3 rounded-xl bg-slate-50 text-sm">
        Qaytarish summasi: <b>{formatUZS(amount)}</b>
        {sale.debt_amount > 0 && <div className="text-xs text-slate-500 mt-1">Avval nasiya qarzi kamayadi, ortgani mijozga qaytariladi.</div>}
      </div>
      {tooMany && <div className="text-xs font-semibold text-rose-600">Miqdor sotilganidan ko&apos;p</div>}
      <Btn disabled={busy || !picked.length || tooMany} onClick={submit}>
        {busy ? "Bajarilmoqda..." : "Qaytarishni tasdiqlash"}
      </Btn>
    </Sheet>
  );
}
