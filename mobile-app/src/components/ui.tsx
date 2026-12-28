import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { ArrowLeft, CheckCircle2, Search, TriangleAlert, X } from "lucide-react";

export const inputCls =
  "w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100";
export const cardCls = "bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[11px] font-semibold text-slate-500">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

/** Son maydoni: vergulli kasr ham qabul qilinadi (parseNum bilan o'qing). */
export function NumInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input inputMode="decimal" autoComplete="off" className={`${inputCls} ${className}`} onFocus={(e) => e.target.select()} {...props} />;
}

type Tone = "blue" | "green" | "red" | "gray";
const TONES: Record<Tone, string> = {
  blue: "bg-blue-600 hover:bg-blue-700 text-white",
  green: "bg-emerald-600 hover:bg-emerald-700 text-white",
  red: "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200",
  gray: "bg-slate-100 hover:bg-slate-200 text-slate-700",
};

export function Btn({ tone = "blue", small, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; small?: boolean }) {
  const size = small ? "px-3 py-1.5 rounded-xl text-xs" : "w-full py-3 rounded-2xl text-sm";
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-1.5 font-bold transition active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none ${size} ${TONES[tone]} ${className}`}
      {...props}
    />
  );
}

export function Chip({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-2 rounded-xl text-xs font-bold border transition ${
        active ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-700 border-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

/** Telefonda pastdan chiqadi, kompyuterda o'rtada ochiladi. */
export function Sheet({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end lg:items-center justify-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-lenis-prevent
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[520px] bg-white rounded-t-3xl lg:rounded-3xl p-5 space-y-3.5 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-slate-900 min-w-0">{title}</h3>
          <button type="button" aria-label="Yopish" onClick={onClose} className="p-2 rounded-full bg-slate-100 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative flex-1">
      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full pl-10 pr-3 py-3 rounded-2xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="bg-white rounded-2xl p-8 text-center text-sm text-slate-400 border border-slate-200/70">{children}</div>
);

export function ScreenHeader({ title, onBack, children }: { title: string; onBack: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <button type="button" aria-label="Orqaga" onClick={onBack} className="p-2.5 rounded-xl bg-white border border-slate-200">
        <ArrowLeft className="w-4 h-4" />
      </button>
      <h2 className="flex-1 text-lg font-bold text-slate-900">{title}</h2>
      {children}
    </div>
  );
}

/** Uzun ro'yxat telefonni qotirmasligi uchun bo'lib ko'rsatiladi. */
export function useLimited<T>(rows: T[], resetKey: string, step = 60) {
  const [limit, setLimit] = useState(step);
  useEffect(() => setLimit(step), [resetKey, step]);
  const more =
    rows.length > limit ? (
      <Btn tone="gray" onClick={() => setLimit((l) => l + step)}>
        Yana ko&apos;rsatish ({rows.length - limit})
      </Btn>
    ) : null;
  return { shown: rows.slice(0, limit), more };
}

interface ToastMsg {
  text: string;
  error: boolean;
}

export const toast = (text: string, error = false) =>
  window.dispatchEvent(new CustomEvent<ToastMsg>("mebelpos:toast", { detail: { text, error } }));
export const toastError = (err: unknown) => toast(err instanceof Error ? err.message : "Xatolik yuz berdi", true);

export function Toaster() {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  useEffect(() => {
    let timer = 0;
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<ToastMsg>).detail;
      setMsg(detail);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setMsg(null), detail.error ? 6000 : 3000);
    };
    window.addEventListener("mebelpos:toast", onToast);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mebelpos:toast", onToast);
    };
  }, []);
  if (!msg) return null;
  const Icon = msg.error ? TriangleAlert : CheckCircle2;
  return (
    <div className="fixed top-3 inset-x-3 z-[70] flex justify-center pointer-events-none">
      <div
        role="status"
        className={`max-w-[480px] p-3 rounded-2xl text-white text-xs font-semibold flex items-center gap-2 shadow-lg ${msg.error ? "bg-rose-600" : "bg-emerald-600"}`}
      >
        <Icon className="w-4 h-4 shrink-0" /> {msg.text}
      </div>
    </div>
  );
}

/** Ikki marta bosishdan himoya: amal tugaguncha tugma bloklanadi. */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  // state keyingi renderdagina yangilanadi, shuning uchun tez ketma-ket bosishni ref to'xtatadi
  const locked = useRef(false);
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toastError(err);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}
