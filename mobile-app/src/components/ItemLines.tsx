import { useState } from "react";
import { Trash2 } from "lucide-react";
import type { LocalProduct } from "../lib/db";
import { matchesSearch, parseNum, round2 } from "../lib/util";
import { Field, inputCls, NumInput, SearchBox } from "./ui";

interface Row {
  uuid: string;
  unit: string;
  qty: string;
  cost: string;
}

const newRow = (p: LocalProduct): Row => ({ uuid: p.client_uuid, unit: p.base_unit_name, qty: "1", cost: p.cost_price ? String(p.cost_price) : "" });

/** Kirim va ta'minotchiga qaytarish hujjatlari uchun umumiy tovar ro'yxati: miqdor, birlik, kelish narxi. */
export function useItemLines(products: LocalProduct[], initial: LocalProduct | null = null) {
  const [rows, setRows] = useState<Row[]>(initial ? [newRow(initial)] : []);
  const [search, setSearch] = useState("");

  const lines = rows.flatMap((r) => {
    const product = products.find((p) => p.client_uuid === r.uuid);
    if (!product) return [];
    const conv = product.conversions.find((c) => c.from_unit_name === r.unit);
    return [{ ...r, product, unitId: conv?.from_unit ?? product.base_unit_id, multiplier: conv?.multiplier_to_base ?? 1, qtyNum: parseNum(r.qty), costNum: parseNum(r.cost) }];
  });
  const total = round2(lines.reduce((s, l) => s + l.qtyNum * l.costNum, 0));
  const matches = search.trim()
    ? products.filter((p) => matchesSearch(`${p.name} ${p.barcode} ${p.warehouse_location}`, search) && !rows.some((r) => r.uuid === p.client_uuid)).slice(0, 6)
    : [];
  const patch = (uuid: string, value: Partial<Row>) => setRows(rows.map((r) => (r.uuid === uuid ? { ...r, ...value } : r)));

  const editor = (
    <>
      <SearchBox value={search} onChange={setSearch} placeholder="Tovar qo'shish: nomi yoki shtrix-kod" />
      {matches.map((p) => (
        <button
          key={p.client_uuid}
          type="button"
          onClick={() => {
            setRows([...rows, newRow(p)]);
            setSearch("");
          }}
          className="w-full text-left px-3 py-2.5 rounded-xl bg-slate-50 text-sm flex justify-between gap-3"
        >
          {p.name}
          <span className="text-xs text-slate-500 shrink-0">
            {p.stock_qty} {p.base_unit_name}
          </span>
        </button>
      ))}
      {lines.map((l) => (
        <div key={l.uuid} className="p-3 rounded-2xl border border-slate-200 space-y-2">
          <div className="flex justify-between gap-2 text-sm font-semibold">
            {l.product.name}
            <button type="button" aria-label="Olib tashlash" onClick={() => setRows(rows.filter((r) => r.uuid !== l.uuid))} className="p-1 text-rose-500">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Miqdor">
              <NumInput value={l.qty} onChange={(e) => patch(l.uuid, { qty: e.target.value })} />
            </Field>
            <Field label="Birlik">
              <select value={l.unit} onChange={(e) => patch(l.uuid, { unit: e.target.value, cost: "" })} className={inputCls}>
                {[l.product.base_unit_name, ...l.product.conversions.map((c) => c.from_unit_name)].map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </Field>
            <Field label={`1 ${l.unit} narxi`}>
              <NumInput value={l.cost} onChange={(e) => patch(l.uuid, { cost: e.target.value })} />
            </Field>
          </div>
        </div>
      ))}
    </>
  );
  return { lines, total, editor };
}
