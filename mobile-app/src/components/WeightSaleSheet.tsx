import { useState } from "react";
import { Delete } from "lucide-react";
import type { LocalProduct } from "../lib/db";
import { formatUZS, parseNum, round2, round3 } from "../lib/util";
import { useHardwareScanner } from "../lib/useHardwareScanner";
import { Btn, Chip, Sheet, toast } from "./ui";

type Mode = "KG" | "GRAM" | "SUM";

const MODE_KEY = "savdopos_weight_mode";
const MODES: Record<Mode, { label: string; unit: string; quick: Array<[string, string]> }> = {
  KG: { label: "Kilogramm", unit: "kg", quick: [["0.25", "0.25"], ["0.5", "0.5"], ["1", "1"], ["1.5", "1.5"], ["2", "2"], ["5", "5"]] },
  GRAM: { label: "Gramm", unit: "gramm", quick: [["100", "100"], ["200", "200"], ["250", "250"], ["300", "300"], ["500", "500"], ["750", "750"]] },
  SUM: { label: "Pulga", unit: "so'm", quick: [["5 ming", "5000"], ["10 ming", "10000"], ["20 ming", "20000"], ["30 ming", "30000"], ["50 ming", "50000"]] },
};
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

function savedMode(): Mode {
  const mode = localStorage.getItem(MODE_KEY);
  return mode === "GRAM" ? "GRAM" : "KG";
}

/** Oddiy (aqlli bo'lmagan) tarozi: kassir ekrandagi raqamni teradi, narxni dastur hisoblaydi. */
export default function WeightSaleSheet({
  product,
  inCart,
  allowNegative,
  onClose,
  onAdd,
}: {
  product: LocalProduct;
  inCart: number;
  allowNegative: boolean;
  onClose: () => void;
  onAdd: (qtyKg: number) => void;
}) {
  const [mode, setMode] = useState<Mode>(savedMode);
  const [value, setValue] = useState("");
  const price = product.sell_price;
  const typed = parseNum(value);
  const qtyKg = round3(mode === "KG" ? typed : mode === "GRAM" ? typed / 1000 : price > 0 ? typed / price : 0);
  const sum = round2(qtyKg * price);
  const left = round3(product.stock_qty - inCart);
  const short = !allowNegative && qtyKg > left;
  // 350 deb yozilib, kilogramm tanlangan bo'lsa bu deyarli doim gramm
  const looksLikeGrams = mode === "KG" && typed >= 100 && !/[.,]/.test(value);

  const switchMode = (next: Mode) => {
    setMode(next);
    setValue("");
    if (next !== "SUM") localStorage.setItem(MODE_KEY, next);
  };
  const press = (key: string) =>
    setValue((prev) => {
      if (key === ".") return mode !== "KG" || prev.includes(".") ? prev : `${prev || "0"}.`;
      const next = prev === "0" ? key.replace(/^0+/, "") || "0" : prev + key;
      return next.length > 9 || /\.\d{4,}$/.test(next) ? prev : next;
    });
  const submit = () => {
    if (qtyKg > 0 && !short) onAdd(qtyKg);
  };

  // Og'irlik o'rniga keyingi tovar skanerlansa, shtrix-kod raqami kilogramm bo'lib ketmasin
  useHardwareScanner(() => toast(`Avval ${product.name} og'irligini kiriting`, true));

  const keyCls = "h-12 rounded-2xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-xl font-bold text-slate-900 flex items-center justify-center select-none";

  return (
    <Sheet title={product.name} onClose={onClose}>
      <div className="grid grid-cols-3 gap-1.5">
        {(Object.keys(MODES) as Mode[]).map((m) => (
          <Chip key={m} active={mode === m} onClick={() => switchMode(m)}>
            {MODES[m].label}
          </Chip>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex items-baseline gap-2 px-4 py-2 rounded-2xl border-2 border-brand-500 bg-white"
      >
        <input
          autoFocus
          inputMode="none"
          autoComplete="off"
          aria-label={mode === "SUM" ? "Summa" : "Tarozidagi og'irlik"}
          value={value}
          placeholder="0"
          onChange={(e) => {
            const next = e.target.value.replace(",", ".");
            if (mode === "KG" ? /^\d{0,5}(\.\d{0,3})?$/.test(next) : /^\d{0,9}$/.test(next)) setValue(next);
          }}
          className="min-w-0 flex-1 bg-transparent text-3xl font-extrabold text-slate-900 tabular-nums focus:outline-none"
        />
        <span className="text-base font-bold text-slate-500">{MODES[mode].unit}</span>
      </form>

      <div className="flex flex-wrap gap-1.5">
        {MODES[mode].quick.map(([label, v]) => (
          <Chip key={v} active={value === v} onClick={() => setValue(v)}>
            {label}
          </Chip>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {KEYS.map((k) => (
          <button key={k} type="button" className={keyCls} onClick={() => press(k)}>
            {k}
          </button>
        ))}
        <button type="button" className={keyCls} onClick={() => press(mode === "KG" ? "." : "000")}>
          {mode === "KG" ? "." : "000"}
        </button>
        <button type="button" className={keyCls} onClick={() => press("0")}>
          0
        </button>
        <button type="button" aria-label="Oxirgi raqamni o'chirish" className={keyCls} onClick={() => setValue((v) => v.slice(0, -1))}>
          <Delete className="w-5 h-5" />
        </button>
      </div>

      <div className="px-3.5 py-2.5 rounded-2xl bg-brand-50 border border-brand-200 flex items-center justify-between gap-3">
        <div className="text-xs text-brand-800 min-w-0">
          <div className="text-base font-extrabold text-brand-950 tabular-nums">{qtyKg} kg</div>
          <div>× {formatUZS(price)}</div>
        </div>
        <div className="text-2xl font-extrabold text-brand-700 tabular-nums text-right">{formatUZS(sum)}</div>
      </div>

      {looksLikeGrams && (
        <button
          type="button"
          onClick={() => {
            const grams = value;
            switchMode("GRAM");
            setValue(grams);
          }}
          className="w-full p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-sm font-semibold text-amber-950 text-left"
        >
          {value} kilogrammmi? Gramm bo&apos;lsa shu yerni bosing
        </button>
      )}
      {short ? (
        <div className="text-sm font-semibold text-rose-700">Omborda {Math.max(0, left)} kg qolgan, buncha yo&apos;q</div>
      ) : inCart > 0 ? (
        <div className="text-xs text-slate-500">Savatda {inCart} kg bor, ustiga qo&apos;shiladi</div>
      ) : null}

      <Btn disabled={qtyKg <= 0 || short} onClick={submit}>
        Savatga qo&apos;shish
      </Btn>
    </Sheet>
  );
}
