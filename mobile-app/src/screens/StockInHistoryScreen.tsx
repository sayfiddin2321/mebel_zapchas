import { useEffect, useState } from "react";
import { ArrowDownToLine, Calendar, FileSpreadsheet, Package, Truck } from "lucide-react";
import { api, apiRaw, type Page } from "../lib/api";
import { saveBlob } from "../lib/files";
import { formatUZS, localDate, localDateTime } from "../lib/util";
import { Btn, cardCls, Empty, inputCls, ScreenHeader, SearchBox, toastError, useBusy } from "../components/ui";
import type { PageProps } from "./CashScreens";

interface StockInItemRow {
  id: number;
  product: number;
  product_name: string;
  unit_name: string;
  quantity: string;
  base_quantity: string;
  unit_cost: string;
  subtotal: string;
}

interface StockInRow {
  id: number;
  supplier_name: string;
  total_cost: string;
  paid_amount: string;
  debt_amount: string;
  payment_method: string;
  note: string;
  received_by_name: string;
  occurred_at: string;
  created_at: string;
  items: StockInItemRow[];
}

export default function StockInHistoryScreen({ onBack, refreshTick }: PageProps) {
  const [rows, setRows] = useState<StockInRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    setLoading(true);
    api<Page<StockInRow>>("/inventory/stock-in/")
      .then((res) => setRows(res.results || []))
      .catch(toastError)
      .finally(() => setLoading(false));
  }, [refreshTick]);

  const filtered = rows.filter((r) => {
    const dt = (r.occurred_at || r.created_at || "").slice(0, 10);
    if (day && dt !== day) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const text = `${r.id} ${r.supplier_name} ${r.note} ${r.received_by_name} ${r.items.map((i) => i.product_name).join(" ")}`.toLowerCase();
    return text.includes(q);
  });

  const totalCost = filtered.reduce((a, r) => a + Number(r.total_cost || 0), 0);
  const totalDebt = filtered.reduce((a, r) => a + Number(r.debt_amount || 0), 0);

  return (
    <div className="p-4 pt-1 pb-32 space-y-3 lg:max-w-4xl">
      <ScreenHeader title="Kirimlar tarixi" onBack={onBack}>
        <Btn
          small
          tone="gray"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const res = await apiRaw("/reports/export/?type=stock_in&file_format=xlsx");
              await saveBlob(await res.blob(), `mebelpos_kirim_${localDate()}.xlsx`);
            })
          }
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Excel
        </Btn>
      </ScreenHeader>

      <div className="grid grid-cols-2 gap-3">
        <div className={cardCls}>
          <div className="text-xs text-slate-500">Jami kirim ({filtered.length} ta)</div>
          <div className="text-lg font-bold text-slate-900 mt-0.5">{formatUZS(totalCost)}</div>
        </div>
        <div className={cardCls}>
          <div className="text-xs text-slate-500">Ta&apos;minotchiga qarz</div>
          <div className={`text-lg font-bold mt-0.5 ${totalDebt > 0 ? "text-rose-600" : "text-emerald-700"}`}>
            {formatUZS(totalDebt)}
          </div>
        </div>
      </div>

      <div className="flex gap-2">
        <SearchBox value={query} onChange={setQuery} placeholder="Ta'minotchi, mahsulot yoki izoh..." />
        <input aria-label="Sana" type="date" value={day} onChange={(e) => setDay(e.target.value)} className={`${inputCls} !w-40`} />
      </div>

      {loading ? (
        <Empty>Kirimlar yuklanmoqda...</Empty>
      ) : filtered.length === 0 ? (
        <Empty>Kirim hujjati topilmadi</Empty>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((r) => {
            const isOpen = expanded === r.id;
            const debt = Number(r.debt_amount || 0);
            const paid = Number(r.paid_amount || 0);
            return (
              <div key={r.id} className={`${cardCls} space-y-2.5`}>
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : r.id)}
                  className="w-full text-left flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <ArrowDownToLine className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>Kirim #{r.id}</span>
                      {r.supplier_name && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-lg">
                          <Truck className="w-3 h-3" /> {r.supplier_name}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3 h-3" /> {localDateTime(r.occurred_at || r.created_at)}
                      </span>
                      {r.received_by_name && <span>· {r.received_by_name}</span>}
                      <span>· {r.items.length} xil tovar</span>
                    </div>
                    {r.note && <div className="text-xs text-slate-500 mt-0.5">{r.note}</div>}
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-base font-bold text-slate-900">{formatUZS(Number(r.total_cost))}</div>
                    {debt > 0 ? (
                      <span className="text-[11px] font-semibold text-rose-600">Qarz: {formatUZS(debt)}</span>
                    ) : paid > 0 ? (
                      <span className="text-[11px] font-semibold text-emerald-700">To&apos;langan</span>
                    ) : (
                      <span className="text-[11px] text-slate-400">Kassasiz</span>
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="pt-2.5 border-t border-slate-100 space-y-1.5">
                    {r.items.map((it) => (
                      <div key={it.id} className="flex items-center justify-between gap-2 text-xs bg-slate-50 rounded-xl px-3 py-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 flex items-center gap-1">
                            <Package className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{it.product_name}</span>
                          </div>
                          <div className="text-slate-500">
                            {Number(it.quantity)} {it.unit_name} × {formatUZS(Number(it.unit_cost))}
                          </div>
                        </div>
                        <b className="text-slate-900 shrink-0">{formatUZS(Number(it.subtotal))}</b>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
