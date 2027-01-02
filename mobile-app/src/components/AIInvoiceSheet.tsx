import { useRef, useState } from "react";
import { Camera, CheckCircle2, Sparkles, Trash2, Upload } from "lucide-react";
import { api } from "../lib/api";
import { db, enqueueOp, makeUuid, type LocalProduct } from "../lib/db";
import { formatUZS, parseNum, round2, round3 } from "../lib/util";
import { Btn, Field, inputCls, NumInput, Sheet, toast, useBusy } from "./ui";

interface ScannedRow {
  raw_name: string;
  matched_product_id: number | null;
  matched_product_uuid: string | null;
  matched_product_name: string | null;
  confidence: number;
  quantity: number;
  unit_short: string;
  unit_id: number | null;
  unit_price: number;
  unit_price_uzs: number;
  subtotal_uzs: number;
}

interface ScanResponse {
  supplier_name: string;
  currency: "UZS" | "USD";
  items: ScannedRow[];
  total_uzs: number;
}

export default function AIInvoiceSheet({
  products,
  onClose,
  onDone,
}: {
  products: LocalProduct[];
  onClose: () => void;
  onDone: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [supplierName, setSupplierName] = useState("");
  const [rows, setRows] = useState<Array<{ productUuid: string; rawName: string; qty: string; price: string }>>([]);
  const [scanned, setScanned] = useState(false);
  const { busy, run } = useBusy();

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    run(async () => {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api<ScanResponse>("/ai/scan-invoice/", "POST", fd);
      setSupplierName(res.supplier_name || "");
      setRows(
        (res.items || []).map((it) => ({
          productUuid: it.matched_product_uuid || "",
          rawName: it.raw_name,
          qty: String(it.quantity),
          price: String(Math.round(it.unit_price_uzs)),
        }))
      );
      setScanned(true);
      toast(`${res.items.length} ta qator aniqlandi — tekshirib tasdiqlang`);
    });
  };

  const total = round2(rows.reduce((s, r) => s + parseNum(r.qty) * parseNum(r.price), 0));
  const readyRows = rows.filter((r) => r.productUuid && parseNum(r.qty) > 0);

  const saveStockIn = () =>
    run(async () => {
      if (!readyRows.length) throw new Error("Kamida bitta mahsulotni ombordagi tovarga bog'lang");
      const byUuid = new Map(products.map((p) => [p.client_uuid, p]));
      const uuid = makeUuid();
      const stockDelta: Record<string, number> = {};
      const payloadItems = readyRows.map((r) => {
        const prod = byUuid.get(r.productUuid)!;
        const q = round3(parseNum(r.qty));
        stockDelta[prod.client_uuid] = round3((stockDelta[prod.client_uuid] || 0) + q);
        return {
          product_id: prod.id,
          product_uuid: prod.client_uuid,
          unit_id: prod.base_unit_id,
          quantity: q,
          unit_cost: round2(parseNum(r.price)),
        };
      });

      await db.transaction("rw", [db.products, db.sync_queue], async () => {
        for (const [puuid, delta] of Object.entries(stockDelta)) {
          const cur = await db.products.get(puuid);
          if (cur) await db.products.update(puuid, { stock_qty: round3(cur.stock_qty + delta) });
        }
        await enqueueOp(
          uuid,
          "stock_in",
          {
            note: supplierName ? `AI Faktura (${supplierName})` : "AI Faktura kirimi",
            paid_amount: 0,
            items: payloadItems,
          },
          { stock_delta: stockDelta }
        );
      });
      toast(`${readyRows.length} ta tovar omborga kirim qilindi!`);
      onDone();
    });

  return (
    <Sheet title="AI Faktura / Nakladnoy Skaneri" onClose={onClose}>
      <div className="p-3 rounded-2xl bg-brand-50/70 border border-brand-200/80 text-xs text-brand-950 space-y-1">
        <div className="font-bold flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-brand-600" /> Qog&apos;oz nakladnoyni rasmga oling — AI hamma qatorni o&apos;qiydi
        </div>
        <div className="text-brand-800">
          Bosma yoki qo&apos;lda yozilgan fakturani yuklang. Narx va jami summa 100% aniq hisoblanadi.
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          handleFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <div className="grid grid-cols-2 gap-2">
        <Btn disabled={busy} onClick={() => fileRef.current?.click()}>
          <Camera className="w-4 h-4" /> {busy ? "O'qilmoqda..." : "Rasmga olish / Yuklash"}
        </Btn>
        <Btn
          tone="gray"
          disabled={busy}
          onClick={() => {
            if (fileRef.current) {
              fileRef.current.removeAttribute("capture");
              fileRef.current.click();
              setTimeout(() => fileRef.current?.setAttribute("capture", "environment"), 500);
            }
          }}
        >
          <Upload className="w-4 h-4" /> Galereyadan
        </Btn>
      </div>

      {scanned && (
        <div className="space-y-3 pt-2 border-t border-slate-100">
          {supplierName && (
            <Field label="Aniqlangan yetkazib beruvchi">
              <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} className={inputCls} />
            </Field>
          )}
          <div className="space-y-2 max-h-[45vh] overflow-y-auto thin-scroll pr-0.5">
            {rows.map((r, idx) => (
              <div key={idx} className="p-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-700 truncate flex items-center gap-1">
                    {r.productUuid && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                    <span>Fakturadagi nomi: {r.rawName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-rose-400 hover:text-rose-600 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <select
                  value={r.productUuid}
                  onChange={(e) =>
                    setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, productUuid: e.target.value } : row)))
                  }
                  className={`${inputCls} !py-2 !bg-white text-xs`}
                >
                  <option value="">-- Ombordagi mahsulotni tanlang --</option>
                  {products.map((p) => (
                    <option key={p.client_uuid} value={p.client_uuid}>
                      {p.name} ({p.base_unit_name})
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] font-semibold text-slate-500">Miqdor</span>
                    <NumInput
                      value={r.qty}
                      onChange={(e) => setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, qty: e.target.value } : row)))}
                      className="!py-1.5 !bg-white text-sm font-bold"
                    />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold text-slate-500">Kelish narxi (so&apos;m)</span>
                    <NumInput
                      value={r.price}
                      onChange={(e) => setRows((prev) => prev.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row)))}
                      className="!py-1.5 !bg-white text-sm font-bold"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-sm font-bold">
            <span>Tayyor: {readyRows.length} / {rows.length} qator</span>
            <span className="text-brand-700 text-base tabular-nums">{formatUZS(total)}</span>
          </div>
          <Btn tone="green" disabled={busy || !readyRows.length} onClick={saveStockIn}>
            {busy ? "Saqlanmoqda..." : `Kirimni tasdiqlash (${readyRows.length} ta)`}
          </Btn>
        </div>
      )}
    </Sheet>
  );
}
