import { useMemo, useState } from "react";
import { Barcode, Minus, Plus, Printer, Search, Sparkles, Tag, Trash2 } from "lucide-react";
import { db, enqueueUpsert, type LocalProduct } from "../lib/db";
import { getShopMeta } from "../lib/sync";
import { generateInternalEan13, renderBarcodeSvg } from "../lib/barcodeSvg";
import { formatUZS, matchesSearch } from "../lib/util";
import { Btn, Chip, Sheet, toast, useBusy } from "./ui";

type LabelFormat = "58x40" | "80mm" | "a4";

interface LabelItem {
  product: LocalProduct;
  copies: number;
}

function escapeHtml(s: string): string {
  return (s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildLabelsDocument(
  items: LabelItem[],
  format: LabelFormat,
  shopName: string,
  showShop: boolean,
  showPrice: boolean
): string {
  const cards: string[] = [];
  for (const it of items) {
    const p = it.product;
    const svg = p.barcode ? renderBarcodeSvg(p.barcode, { height: format === "a4" ? 34 : 38, showText: true }) : "";
    const priceMain = formatUZS(p.sell_price);
    const priceUsd = p.price_currency === "USD" && p.sell_price_usd != null ? ` ($${p.sell_price_usd})` : "";
    const meta = [p.base_unit_name ? `1 ${p.base_unit_name}` : "", p.warehouse_location ? `Joy: ${p.warehouse_location}` : ""]
      .filter(Boolean)
      .join(" · ");

    const cardHtml = `
      <div class="lbl">
        ${showShop && shopName ? `<div class="shop">${escapeHtml(shopName)}</div>` : ""}
        <div class="name">${escapeHtml(p.name)}</div>
        ${showPrice ? `<div class="price">${escapeHtml(priceMain)}<span>${escapeHtml(priceUsd)}</span></div>` : ""}
        ${meta ? `<div class="meta">${escapeHtml(meta)}</div>` : ""}
        ${svg ? `<div class="bc">${svg}</div>` : `<div class="nobc">Shtrix-kod yo'q</div>`}
      </div>
    `;
    for (let c = 0; c < it.copies; c++) cards.push(cardHtml);
  }

  const pageCss =
    format === "58x40"
      ? `
        @page { size: 58mm 40mm; margin: 1mm; }
        body { margin: 0; padding: 0; font-family: Arial, sans-serif; color: #000; background: #fff; }
        .lbl { width: 56mm; min-height: 37mm; box-sizing: border-box; padding: 1.5mm 2mm; page-break-after: always; display: flex; flex-direction: column; justify-content: space-between; text-align: center; }
        .shop { font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; }
        .name { font-size: 8.5pt; font-weight: 800; line-height: 1.15; max-height: 2.3em; overflow: hidden; }
        .price { font-size: 12pt; font-weight: 900; margin: 1mm 0 0.5mm; }
        .price span { font-size: 8.5pt; font-weight: 700; }
        .meta { font-size: 6.5pt; font-weight: 600; color: #222; }
        .bc { margin-top: 1mm; width: 100%; }
        .bc svg { max-height: 13mm; }
      `
      : format === "80mm"
      ? `
        @page { size: 80mm auto; margin: 2mm; }
        body { margin: 0; padding: 0; font-family: Arial, sans-serif; color: #000; background: #fff; }
        .lbl { width: 74mm; box-sizing: border-box; padding: 3mm 2mm; margin-bottom: 3mm; border: 1.5px dashed #000; border-radius: 3px; text-align: center; page-break-inside: avoid; }
        .shop { font-size: 8pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; }
        .name { font-size: 11pt; font-weight: 900; line-height: 1.2; margin-top: 1mm; }
        .price { font-size: 16pt; font-weight: 900; margin: 1.5mm 0 0.5mm; }
        .price span { font-size: 10pt; font-weight: 700; }
        .meta { font-size: 8pt; font-weight: 700; }
        .bc { margin-top: 2mm; }
        .bc svg { max-height: 16mm; }
      `
      : `
        @page { size: A4 portrait; margin: 8mm; }
        body { margin: 0; padding: 0; font-family: Arial, sans-serif; color: #000; background: #fff; }
        .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
        .lbl { border: 1px dashed #333; padding: 2.5mm 2.5mm 2mm; height: 32mm; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; text-align: center; page-break-inside: avoid; }
        .shop { font-size: 7pt; font-weight: 700; text-transform: uppercase; }
        .name { font-size: 9pt; font-weight: 800; line-height: 1.15; max-height: 2.3em; overflow: hidden; }
        .price { font-size: 13pt; font-weight: 900; }
        .price span { font-size: 8.5pt; font-weight: 700; }
        .meta { font-size: 7pt; color: #333; }
        .bc svg { max-height: 12mm; }
      `;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>SavdoPOS Sennik</title><style>${pageCss} .nobc{font-size:8pt;color:#666;padding:2mm 0;}</style></head><body><div class="${
    format === "a4" ? "grid" : "list"
  }">${cards.join("")}</div></body></html>`;
}

function triggerPrintHtml(htmlDoc: string) {
  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument || frame.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(frame);
    return;
  }
  doc.open();
  doc.write(htmlDoc);
  doc.close();
  window.setTimeout(() => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } finally {
      window.setTimeout(() => {
        if (frame.parentNode) frame.parentNode.removeChild(frame);
      }, 1500);
    }
  }, 150);
}

export default function LabelPrintSheet({
  initial,
  products,
  onClose,
  onProductsUpdated,
}: {
  initial: LocalProduct | null;
  products: LocalProduct[];
  onClose: () => void;
  onProductsUpdated: () => void;
}) {
  const shopName = getShopMeta()?.name || "SavdoPOS";
  const [items, setItems] = useState<LabelItem[]>(() => (initial ? [{ product: initial, copies: 1 }] : []));
  const [format, setFormat] = useState<LabelFormat>("58x40");
  const [showShop, setShowShop] = useState(true);
  const [showPrice, setShowPrice] = useState(true);
  const [query, setQuery] = useState("");
  const { busy, run } = useBusy();

  const matches = useMemo(() => {
    if (!query.trim()) return [];
    const existing = new Set(items.map((i) => i.product.client_uuid));
    return products
      .filter((p) => !existing.has(p.client_uuid) && matchesSearch(`${p.name} ${p.barcode} ${p.warehouse_location}`, query))
      .slice(0, 8);
  }, [products, query, items]);

  const missingBarcodeCount = items.filter((i) => !i.product.barcode?.trim()).length;
  const totalLabels = items.reduce((s, i) => s + i.copies, 0);

  /** Shtrix-kodi yo'q tanlangan tovarlarga standart 200... EAN-13 kod yaratib bazaga saqlaydi */
  const generateMissingBarcodes = () =>
    run(async () => {
      const existing = new Set(
        products.flatMap((p) => [p.barcode, ...(p.extra_barcodes || "").split(",")]).filter(Boolean)
      );
      const updatedMap = new Map<string, string>();
      await db.transaction("rw", [db.products, db.sync_queue], async () => {
        for (const it of items) {
          if (it.product.barcode?.trim()) continue;
          const code = generateInternalEan13(existing);
          existing.add(code);
          updatedMap.set(it.product.client_uuid, code);
          await db.products.update(it.product.client_uuid, {
            barcode: code,
            updated_at: new Date().toISOString(),
          });
          await enqueueUpsert(it.product.client_uuid, "product_upsert", {
            name: it.product.name,
            barcode: code,
          });
        }
      });
      setItems((prev) =>
        prev.map((it) => {
          const code = updatedMap.get(it.product.client_uuid);
          return code ? { ...it, product: { ...it.product, barcode: code } } : it;
        })
      );
      onProductsUpdated();
      toast(`${updatedMap.size} ta tovarga standart EAN-13 shtrix-kod yaratildi!`);
    });

  const handlePrint = () => {
    if (!items.length) return toast("Avval mahsulot tanlang", true);
    const htmlDoc = buildLabelsDocument(items, format, shopName, showShop, showPrice);
    triggerPrintHtml(htmlDoc);
  };

  const previewProduct = items[0]?.product;
  const previewSvg = previewProduct?.barcode ? renderBarcodeSvg(previewProduct.barcode, { height: 42, showText: true }) : "";

  return (
    <Sheet title="Shtrix-kod yorlig'i (Sennik / Etiketka)" wide onClose={onClose}>
      {/* Qog'oz formati */}
      <div className="space-y-2">
        <div className="text-xs font-bold text-slate-600">Yorliq / Printer o&apos;lchami</div>
        <div className="flex flex-wrap gap-1.5">
          <Chip active={format === "58x40"} onClick={() => setFormat("58x40")}>
            58×40 mm (Etiketka)
          </Chip>
          <Chip active={format === "80mm"} onClick={() => setFormat("80mm")}>
            80 mm (Xprinter chek qog&apos;ozi)
          </Chip>
          <Chip active={format === "a4"} onClick={() => setFormat("a4")}>
            A4 varaqa (24 ta sennik)
          </Chip>
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-slate-700 pt-1">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" className="w-4 h-4" checked={showShop} onChange={(e) => setShowShop(e.target.checked)} />
            Do&apos;kon nomi
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" className="w-4 h-4" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} />
            Sotish narxi
          </label>
        </div>
      </div>

      {/* Qo'shimcha mahsulot qo'shish */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Yana mahsulot qo'shish (nomi yoki shtrix-kod)..."
          className="w-full pl-10 pr-3 py-3 rounded-2xl bg-slate-50 border border-slate-200 text-sm focus:outline-none focus:bg-white focus:ring-2 focus:ring-brand-500"
        />
      </div>

      {matches.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100 max-h-44 overflow-y-auto">
          {matches.map((p) => (
            <button
              key={p.client_uuid}
              type="button"
              onClick={() => {
                setItems((prev) => [{ product: p, copies: 1 }, ...prev]);
                setQuery("");
              }}
              className="w-full text-left px-3 py-2 hover:bg-brand-50/50 text-xs flex items-center justify-between gap-2"
            >
              <div>
                <div className="font-bold text-slate-900">{p.name}</div>
                <div className="text-[10px] text-slate-400 font-mono">{p.barcode ? `#${p.barcode}` : "Shtrix-kod yo'q"}</div>
              </div>
              <span className="font-bold text-brand-700">{formatUZS(p.sell_price)}</span>
            </button>
          ))}
        </div>
      )}

      {/* Shtrix-kodi yo'q mahsulotlarga 1 bosishda avto-kod yaratish */}
      {missingBarcodeCount > 0 && (
        <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-amber-950">
            <b>{missingBarcodeCount} ta</b> tovarda shtrix-kod yo&apos;q — tizim o&apos;zi standart <b>200...</b> EAN-13 kod yaratib saqlaydi!
          </div>
          <Btn small disabled={busy} onClick={generateMissingBarcodes}>
            <Sparkles className="w-3.5 h-3.5" /> Shtrix-kod yaratish
          </Btn>
        </div>
      )}

      {/* Jonli ko'rinish (Preview) */}
      {previewProduct && (
        <div className="p-4 rounded-2xl bg-slate-100 flex flex-col items-center">
          <div className="text-[11px] font-semibold text-slate-500 mb-2 flex items-center gap-1">
            <Tag className="w-3.5 h-3.5" /> Yorliq ko&apos;rinishi (namuna)
          </div>
          <div className="bg-white border border-dashed border-slate-400 rounded-xl px-4 py-3 w-full max-w-[270px] text-center shadow-sm">
            {showShop && <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{shopName}</div>}
            <div className="text-sm font-extrabold text-slate-900 leading-tight mt-0.5">{previewProduct.name}</div>
            {showPrice && (
              <div className="text-xl font-black text-slate-950 mt-1">
                {formatUZS(previewProduct.sell_price)}
                {previewProduct.price_currency === "USD" && previewProduct.sell_price_usd != null && (
                  <span className="text-xs font-bold text-emerald-700 ml-1">(${previewProduct.sell_price_usd})</span>
                )}
              </div>
            )}
            <div className="text-[10px] font-semibold text-slate-500 mb-1.5">
              1 {previewProduct.base_unit_name}
              {previewProduct.warehouse_location ? ` · Joy: ${previewProduct.warehouse_location}` : ""}
            </div>
            {previewSvg ? (
              <div className="w-full" dangerouslySetInnerHTML={{ __html: previewSvg }} />
            ) : (
              <div className="py-2 text-[11px] text-amber-700 font-semibold bg-amber-50 rounded-lg">
                Yuqoridagi «Shtrix-kod yaratish» ni bosing
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tanlangan tovarlar va nusxa soni */}
      {items.length > 0 && (
        <div className="space-y-1.5 max-h-48 overflow-y-auto thin-scroll">
          {items.map((it) => (
            <div key={it.product.client_uuid} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs">
              <div className="min-w-0">
                <div className="font-bold text-slate-900 truncate">{it.product.name}</div>
                <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5">
                  <Barcode className="w-3 h-3" /> {it.product.barcode || "Kodsiz"} · {formatUZS(it.product.sell_price)}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((x) => (x.product.client_uuid === it.product.client_uuid ? { ...x, copies: Math.max(1, x.copies - 1) } : x))
                    )
                  }
                  className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="w-7 text-center font-bold tabular-nums">{it.copies}</span>
                <button
                  type="button"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((x) => (x.product.client_uuid === it.product.client_uuid ? { ...x, copies: Math.min(200, x.copies + 1) } : x))
                    )
                  }
                  className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                >
                  <Plus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((x) => (x.product.client_uuid === it.product.client_uuid ? { ...x, copies: Math.min(200, x.copies + 5) } : x))
                    )
                  }
                  className="px-1.5 h-7 rounded-lg bg-brand-50 text-brand-700 font-bold"
                >
                  +5
                </button>
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.filter((x) => x.product.client_uuid !== it.product.client_uuid))}
                  className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Btn tone="green" disabled={!items.length} onClick={handlePrint}>
        <Printer className="w-4 h-4" /> Chop etish ({totalLabels} ta yorliq)
      </Btn>
    </Sheet>
  );
}
