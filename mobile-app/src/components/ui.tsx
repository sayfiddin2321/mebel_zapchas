import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { useBack } from "../lib/back";
import { ArrowLeft, CheckCircle2, Search, TriangleAlert, X } from "lucide-react";

export const inputCls =
  "w-full px-3.5 py-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-medium placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 disabled:text-slate-400 transition";
export const cardCls = "bg-white rounded-2xl p-4 shadow-sm";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-slate-500">{label}</span>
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
  blue: "bg-brand-600 hover:bg-brand-700 text-white shadow-sm",
  green: "bg-emerald-600 hover:bg-emerald-700 text-white",
  red: "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200",
  gray: "bg-slate-100 hover:bg-slate-200 text-slate-700",
};

export function Btn({ tone = "blue", small, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; small?: boolean }) {
  const size = small ? "px-3 py-1.5 rounded-xl text-xs" : "w-full py-3.5 rounded-2xl text-sm";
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
      className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-xl text-xs font-semibold border transition ${
        active ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-700 border-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

/** Telefonda pastdan chiqadi, kompyuterda o'rtada ochiladi. */
export function Sheet({ title, onClose, wide, children }: { title: ReactNode; onClose: () => void; wide?: boolean; children: ReactNode }) {
  useBack(onClose);
  return (
    <div className="fixed inset-0 z-50 bg-brand-950/50 flex items-end lg:items-center justify-center p-0 lg:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-lenis-prevent
        onClick={(e) => e.stopPropagation()}
        className={`sheet w-full ${wide ? "max-w-[780px]" : "max-w-[540px]"} bg-white rounded-t-[28px] lg:rounded-[28px] px-4 sm:px-5 pt-3 lg:pt-5 space-y-4 max-h-[92dvh] overflow-y-auto overflow-x-hidden shadow-lift`}
      >
        <div className="lg:hidden w-10 h-1 rounded-full bg-slate-200 mx-auto" />
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg sm:text-xl font-bold text-slate-900 min-w-0 tracking-tight">{title}</h3>
          <button type="button" aria-label="Yopish" onClick={onClose} className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 shrink-0 transition">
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

const AVATAR = ["bg-teal-100 text-teal-800", "bg-amber-100 text-amber-800", "bg-sky-100 text-sky-800", "bg-rose-100 text-rose-800", "bg-violet-100 text-violet-800", "bg-lime-100 text-lime-800"];

/** Nomning bosh harflari, rangi nomga bog'liq: ro'yxatda ko'z bilan tez topiladi. */
export function Avatar({ name, className = "w-11 h-11" }: { name: string; className?: string }) {
  const hash = Array.from(name).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const letters = name.split(/\s+/).filter((w) => /^[\p{L}\d]/u.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  return <span className={`rounded-2xl flex items-center justify-center font-bold text-sm shrink-0 ${className} ${AVATAR[hash % AVATAR.length]}`}>{letters || "?"}</span>;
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

interface AskOptions {
  title: string;
  text?: string;
  /** Berilsa matn maydoni chiqadi, berilmasa oddiy tasdiqlash. */
  label?: string;
  type?: "text" | "date" | "number";
  initial?: string;
  ok?: string;
  danger?: boolean;
}

type AskEvent = AskOptions & { resolve: (value: string | null) => void };

/** window.prompt/confirm o'rniga. Bekor qilinsa null. */
export const ask = (options: AskOptions) =>
  new Promise<string | null>((resolve) => window.dispatchEvent(new CustomEvent<AskEvent>("mebelpos:ask", { detail: { ...options, resolve } })));
export const confirmAsk = async (title: string, text = "", danger = true) => (await ask({ title, text, danger, ok: "Ha" })) !== null;

export function AskHost() {
  const [current, setCurrent] = useState<AskEvent | null>(null);
  const [value, setValue] = useState("");
  useEffect(() => {
    const onAsk = (e: Event) => {
      const detail = (e as CustomEvent<AskEvent>).detail;
      setValue(detail.initial ?? "");
      setCurrent(detail);
    };
    window.addEventListener("mebelpos:ask", onAsk);
    return () => window.removeEventListener("mebelpos:ask", onAsk);
  }, []);
  if (!current) return null;
  const finish = (result: string | null) => {
    setCurrent(null);
    current.resolve(result);
  };
  return (
    <Sheet title={current.title} onClose={() => finish(null)}>
      {current.text && <p className="text-sm text-slate-600">{current.text}</p>}
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          finish(value);
        }}
      >
        {current.label && (
          <Field label={current.label}>
            <input
              autoFocus
              type={current.type === "date" ? "date" : "text"}
              inputMode={current.type === "number" ? "decimal" : undefined}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className={inputCls}
            />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          <Btn tone="gray" onClick={() => finish(null)}>
            Yo&apos;q
          </Btn>
          <Btn type="submit" tone={current.danger ? "red" : "blue"}>
            {current.ok ?? "Saqlash"}
          </Btn>
        </div>
      </form>
    </Sheet>
  );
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
