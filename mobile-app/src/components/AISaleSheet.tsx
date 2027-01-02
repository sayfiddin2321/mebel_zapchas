import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Mic, Minus, Plus, RotateCcw, ShoppingCart, Square, Trash2, Undo2 } from "lucide-react";
import { api } from "../lib/api";
import { getShopMeta } from "../lib/sync";
import { formatUZS, parseNum, round2, round3 } from "../lib/util";
import { canRecord, MAX_RECORD_SEC, recordPhrase, type PhraseRecording } from "../lib/voiceRecorder";
import { Btn, Sheet, toast, useBusy } from "./ui";

export interface AIQuickSaleItem {
  product_id: number;
  product_uuid: string;
  name: string;
  unit: string;
  unit_id: number;
  quantity: number;
  unit_price: number;
  subtotal: number;
  by_amount_uzs?: number | null;
  stock_qty: number;
  base_unit: string;
  stock_ok: boolean;
  confidence: number;
  alternatives?: Array<Pick<AIQuickSaleItem, "product_id" | "product_uuid" | "name" | "unit" | "unit_id" | "unit_price" | "stock_qty">>;
}

export interface AICommand {
  action: "REMOVE_LAST" | "REMOVE_ITEM" | "CLEAR" | "TOTAL" | "PAY" | "CHECKOUT" | "ANSWER";
  answer?: string;
  query?: string;
  product_uuids?: string[];
  amount?: number;
  mode?: "CASH" | "CARD";
}

/** Telefonda o'zbekcha ovoz bo'lsa javob o'qib beriladi, bo'lmasa faqat yoziladi. */
function speak(text: string) {
  const synth = window.speechSynthesis;
  const voice = synth?.getVoices().find((v) => v.lang.toLowerCase().startsWith("uz"));
  if (!voice) return;
  const phrase = new SpeechSynthesisUtterance(text);
  phrase.voice = voice;
  phrase.lang = voice.lang;
  synth.cancel();
  synth.speak(phrase);
}

export interface AIParseSaleResult {
  transcript: string;
  engine: "gemini" | "local";
  items: AIQuickSaleItem[];
  unmatched: Array<{ query: string; quantity: number; unit: string }>;
  total_amount: number;
  customer: {
    id: number;
    client_uuid: string;
    full_name: string;
    phone: string;
    price_type: "RETAIL" | "WHOLESALE";
  } | null;
  /** Ism aytilgan, lekin bitta aniq mijoz topilmagan */
  customer_query?: string;
  payment_mode: "CASH" | "CARD" | "NASIYA" | null;
  /** Savdo emas, yordamchi buyrug'i yoki savol */
  command?: AICommand;
  due_date: string | null;
}

interface SpeechRecLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

function getSpeechCtor(): (new () => SpeechRecLike) | null {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as (new () => SpeechRecLike) | null;
}

const READY_KEY = "savdopos_voice_ready";
const AUTO_KEY = "savdopos_voice_auto";

/** Hammasi aniq: tovar bitta, qoldiq yetadi, tushunilmagan so'z, mijoz yoki to'lov yo'q. */
const isCertain = (res: AIParseSaleResult) =>
  res.items.length > 0 &&
  !res.unmatched.length &&
  !res.customer &&
  !res.customer_query &&
  !res.payment_mode &&
  res.items.every((it) => it.confidence >= 0.9 && it.stock_ok && !it.alternatives?.length);

const qtyStep = (unit: string) => (/^(kg|кг)$/i.test(unit) ? 0.1 : 1);

function QtyInput({ value, label, onChange }: { value: number; label: string; onChange: (qty: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((prev) => (parseNum(prev) === value ? prev : String(value)));
  }, [value]);
  return (
    <input
      inputMode="decimal"
      autoComplete="off"
      aria-label={label}
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setText(e.target.value);
        if (parseNum(e.target.value) > 0) onChange(round3(parseNum(e.target.value)));
      }}
      onBlur={() => setText(String(value))}
      className="w-14 h-9 bg-transparent text-center text-sm font-bold text-slate-900 tabular-nums focus:outline-none focus:bg-white"
    />
  );
}

export default function AISaleSheet({
  cartTotal,
  cartCount,
  onClose,
  onApply,
  onCommand,
}: {
  cartTotal: number;
  cartCount: number;
  onClose: () => void;
  onApply: (result: AIParseSaleResult, goCheckout: boolean) => { added: string[]; skipped: string[]; undo: () => void };
  onCommand: (command: AICommand) => Promise<string>;
}) {
  const [answer, setAnswer] = useState("");
  const [text, setText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [audioReady, setAudioReady] = useState(() => localStorage.getItem(READY_KEY) === "1");
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO_KEY) === "1");
  const [lang, setLang] = useState<"uz-UZ" | "ru-RU">("uz-UZ");
  const [result, setResult] = useState<AIParseSaleResult | null>(null);
  const [added, setAdded] = useState<{ lines: string[]; undo: () => void } | null>(null);
  const [unsent, setUnsent] = useState<Blob | null>(null);

  const resultRef = useRef(result);
  resultRef.current = result;
  const alive = useRef(true);
  const starting = useRef(false);
  const phraseRef = useRef<PhraseRecording | null>(null);
  const speechRef = useRef<SpeechRecLike | null>(null);
  const { busy, run } = useBusy();
  const hasSpeech = Boolean(getSpeechCtor());
  const serverVoice = audioReady && canRecord();

  useEffect(() => {
    alive.current = true;
    api<{ audio_configured?: boolean }>("/ai/status/")
      .then((s) => {
        localStorage.setItem(READY_KEY, s.audio_configured ? "1" : "0");
        if (alive.current) setAudioReady(Boolean(s.audio_configured));
      })
      .catch(() => undefined);
    return () => {
      // Oyna yopilgach eshitilgan gap savatni o'zgartirmasligi kerak
      alive.current = false;
      phraseRef.current?.cancel();
      try {
        speechRef.current?.stop();
      } catch {}
    };
  }, []);

  // Oyna ochilishi bilan eshitishni boshlaydi: kassir bitta bosadi va gapiradi
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!serverVoice || autoStarted.current) return;
    autoStarted.current = true;
    void startServerVoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverVoice]);

  useEffect(() => {
    if (!recording) {
      setRecSec(0);
      return;
    }
    const t = setInterval(() => setRecSec((s) => Math.min(MAX_RECORD_SEC, s + 1)), 1000);
    return () => clearInterval(t);
  }, [recording]);

  const apply = (res: AIParseSaleResult, goCheckout: boolean) => {
    const done = onApply(res, goCheckout);
    if (goCheckout && done.added.length) return;
    setResult(null);
    setText("");
    setAnswer("");
    setAdded(done.added.length ? { lines: done.added, undo: done.undo } : null);
  };

  const show = async (res: AIParseSaleResult, emptyMessage: string) => {
    if (!alive.current) return;
    setAdded(null);
    if (res.command) {
      const reply = await onCommand(res.command);
      if (!alive.current) return;
      setAnswer(reply);
      speak(reply);
      return;
    }
    setAnswer("");
    // Hali savatga qo'shilmagan ro'yxat yo'qolmaydi: yangi aytilganlar uning davomiga yoziladi
    const waiting = resultRef.current?.items.length ? resultRef.current : null;
    if (auto && !waiting && isCertain(res)) {
      apply(res, false);
      return;
    }
    const items = [...(waiting?.items ?? []), ...res.items];
    setResult({
      ...res,
      items,
      total_amount: round2(items.reduce((s, x) => s + x.subtotal, 0)),
      customer: res.customer ?? waiting?.customer ?? null,
      payment_mode: res.payment_mode ?? waiting?.payment_mode ?? null,
      due_date: res.due_date ?? waiting?.due_date ?? null,
    });
    if (res.items.length === 0) toast(emptyMessage, true);
  };

  const analyze = (inputText = text) => {
    const clean = inputText.trim();
    if (!clean) {
      toast("Avval mahsulotlarni ayting yoki yozing", true);
      return;
    }
    run(async () => {
      const res = await api<AIParseSaleResult>("/ai/parse-sale/", "POST", { text: clean });
      await show(res, "Katalogdan mos mahsulot topilmadi");
    });
  };

  const sendAudio = (blob: Blob) => {
    setUnsent(blob);
    run(async () => {
      const mime = blob.type.split(";")[0];
      const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
      const fd = new FormData();
      fd.append("audio", blob, `voice.${ext}`);
      const res = await api<AIParseSaleResult>("/ai/parse-sale/", "POST", fd);
      if (!alive.current) return;
      setUnsent(null);
      if (res.transcript) setText(res.transcript);
      await show(res, "Ovozdan mahsulot topilmadi — aniqroq ayting yoki matn yozing");
    });
  };

  const startServerVoice = async () => {
    if (starting.current) return;
    if (!navigator.onLine) {
      toast("Ovoz uchun internet kerak. Hozircha skaner yoki qidiruvdan foydalaning", true);
      return;
    }
    starting.current = true;
    try {
      const phrase = await recordPhrase({
        onLevel: setVoiceLevel,
        onDone: (audio) => {
          phraseRef.current = null;
          if (!alive.current) return;
          setRecording(false);
          setVoiceLevel(0);
          if (audio) sendAudio(audio);
          else toast("Ovoz eshitilmadi. Mikrofonga yaqinroq gapiring", true);
        },
      });
      if (!alive.current) {
        phrase.cancel();
        return;
      }
      phraseRef.current = phrase;
      setUnsent(null);
      setRecording(true);
    } catch {
      if (alive.current) toast("Mikrofonga ruxsat berilmadi. Telefon sozlamalaridan ruxsat bering yoki matn yozing", true);
    } finally {
      starting.current = false;
    }
  };

  const toggleMic = () => {
    if (recording) {
      phraseRef.current?.finish();
      try {
        speechRef.current?.stop();
      } catch {}
      return;
    }
    if (serverVoice) {
      void startServerVoice();
      return;
    }
    // Zaxira: serverda ovoz kaliti bo'lmasa brauzerning o'z tanigichi
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      toast("Ovozli buyruq hozir ishlamaydi. Matn yozing", true);
      return;
    }
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    let finalText = "";
    rec.onresult = (ev) => {
      let combined = "";
      for (let i = 0; i < ev.results.length; i++) {
        combined += ev.results[i][0]?.transcript || "";
      }
      finalText = combined.trim();
      setText(finalText);
    };
    rec.onerror = () => {
      setRecording(false);
      if (alive.current) toast("Mikrofon ruxsatini tekshiring yoki matn yozing", true);
    };
    rec.onend = () => {
      setRecording(false);
      if (alive.current && finalText.trim()) analyze(finalText);
    };
    speechRef.current = rec;
    setRecording(true);
    try {
      rec.start();
    } catch {
      setRecording(false);
    }
  };

  const setItemQty = (index: number, quantity: number) => {
    setResult((prev) => {
      if (!prev) return prev;
      const items = prev.items.map((it, i) =>
        i === index
          ? {
              ...it,
              quantity,
              subtotal: round2(quantity * it.unit_price),
              by_amount_uzs: null,
              stock_ok: it.unit === it.base_unit ? Boolean(getShopMeta()?.allow_negative_stock) || it.stock_qty >= quantity : it.stock_ok,
            }
          : it
      );
      return { ...prev, items, total_amount: round2(items.reduce((s, x) => s + x.subtotal, 0)) };
    });
  };

  /** "Pepsi" deyilganda 0.5 L va 1.5 L bo'lsa: kassir to'g'risini tanlaydi */
  const chooseAlternative = (index: number, uuid: string) => {
    setResult((prev) => {
      if (!prev) return prev;
      const items = prev.items.map((it, i) => {
        const alt = i === index ? it.alternatives?.find((a) => a.product_uuid === uuid) : undefined;
        if (!alt) return it;
        const quantity = it.by_amount_uzs && alt.unit_price > 0 ? round3(it.by_amount_uzs / alt.unit_price) : it.quantity;
        const { product_id, product_uuid, name, unit, unit_id, unit_price, stock_qty } = it;
        return {
          ...it,
          ...alt,
          base_unit: alt.unit,
          quantity,
          subtotal: round2(quantity * alt.unit_price),
          stock_ok: getShopMeta()?.allow_negative_stock || alt.stock_qty >= quantity,
          alternatives: [
            { product_id, product_uuid, name, unit, unit_id, unit_price, stock_qty },
            ...it.alternatives!.filter((a) => a.product_uuid !== uuid),
          ],
        };
      });
      return { ...prev, items, total_amount: round2(items.reduce((s, x) => s + x.subtotal, 0)) };
    });
  };

  const removeItem = (index: number) => {
    setResult((prev) => {
      if (!prev) return prev;
      const items = prev.items.filter((_, i) => i !== index);
      const total = round2(items.reduce((s, x) => s + x.subtotal, 0));
      return { ...prev, items, total_amount: total };
    });
  };

  const canVoice = serverVoice || hasSpeech;
  const barMultipliers = [0.35, 0.6, 0.85, 1, 0.75, 0.95, 0.65, 1, 0.8, 0.55, 0.9, 0.4];
  const micHint = busy
    ? "Hisoblanmoqda..."
    : recording
      ? `Gapiring, tugatsangiz o'zi to'xtaydi (${recSec} s)`
      : added || result || answer
        ? "Yana aytish uchun bosing"
        : "Bosing va gapiring";

  return (
    <Sheet title="Ovoz bilan savdo" onClose={onClose}>
      {canVoice && (
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            aria-label={recording ? "Tugatish" : "Gapirish"}
            disabled={busy}
            onClick={toggleMic}
            className={`w-20 h-20 rounded-full flex items-center justify-center text-white transition active:scale-95 disabled:opacity-70 ${
              recording ? "bg-rose-600" : "bg-brand-600 hover:bg-brand-700"
            }`}
          >
            {busy ? <Loader2 className="w-8 h-8 animate-spin" /> : recording ? <Square className="w-7 h-7 fill-current" /> : <Mic className="w-9 h-9" />}
          </button>
          <div role="status" className={`text-sm font-semibold ${recording ? "text-rose-700" : "text-slate-600"}`}>
            {micHint}
          </div>
          {recording && serverVoice && (
            <div className="flex items-center gap-1 h-6" aria-hidden="true">
              {barMultipliers.map((m, idx) => (
                <span key={idx} className="w-1 rounded-full bg-rose-500" style={{ height: `${Math.max(15, Math.round(voiceLevel * m * 100))}%` }} />
              ))}
            </div>
          )}
        </div>
      )}

      {unsent && !busy && !recording && (
        <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-sm text-amber-950 flex items-center justify-between gap-3">
          <span>Ovoz yuborilmadi. Aytganingiz saqlab turilibdi.</span>
          <button type="button" onClick={() => sendAudio(unsent)} className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 text-amber-950 text-xs font-bold">
            <RotateCcw className="w-4 h-4" /> Qayta yuborish
          </button>
        </div>
      )}

      {added && (
        <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-950 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-bold">Savatga qo&apos;shildi</div>
            {added.lines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              added.undo();
              setAdded(null);
              toast("Bekor qilindi");
            }}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-emerald-300 text-xs font-bold"
          >
            <Undo2 className="w-4 h-4" /> Bekor qilish
          </button>
        </div>
      )}

      {answer && (
        <div role="status" className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-base font-semibold text-emerald-950">
          {answer}
        </div>
      )}

      {!result && !added && !answer && (
        <div className="text-sm text-slate-600 space-y-1">
          <div>
            Tovar: <b>«2 ta non, 1 kilo 300 gramm shakar, 20 minglik guruch»</b>
          </div>
          <div>
            Buyruq: <b>«jami qancha», «shakarni olib tashla», «50 ming naqd oldim»</b>
          </div>
        </div>
      )}

      {!serverVoice && hasSpeech && (
        <div className="flex gap-1 justify-center">
          {(["uz-UZ", "ru-RU"] as const).map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setLang(l)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold ${lang === l ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600"}`}
            >
              {l === "uz-UZ" ? "O'zb" : "Рус"}
            </button>
          ))}
        </div>
      )}

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          analyze();
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Aytilgan gap yoki matn"
          placeholder="Yoki yozing: 3 ta non, 1 litr sut"
          className="min-w-0 flex-1 px-3.5 py-2.5 rounded-2xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-brand-500 focus:outline-none text-sm"
        />
        <button type="submit" disabled={busy || recording || !text.trim()} className="shrink-0 px-4 rounded-2xl bg-slate-900 text-white text-xs font-bold disabled:opacity-40">
          Topish
        </button>
      </form>

      {result && (
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="text-xs font-bold text-slate-700">Topilgan mahsulotlar ({result.items.length})</div>

          {result.items.length > 0 && (
            <div className="rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden bg-white">
              {result.items.map((it, idx) => (
                <div key={`${it.product_uuid}-${idx}`} className="px-3 py-2.5 space-y-2 text-sm">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                      <CheckCircle2 className={`w-4 h-4 shrink-0 ${it.stock_ok ? "text-emerald-600" : "text-rose-500"}`} />
                      <span className="truncate">{it.name}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span>
                        {it.quantity} {it.unit} × {Math.round(it.unit_price).toLocaleString("ru-RU")}
                      </span>
                      {it.by_amount_uzs ? (
                        <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                          {Math.round(it.by_amount_uzs).toLocaleString("ru-RU")} so&apos;mlik
                        </span>
                      ) : null}
                      {!it.stock_ok && <span className="text-rose-600 font-bold">· Qoldiq: {it.stock_qty} {it.base_unit}</span>}
                      {it.confidence < 0.85 && !it.alternatives?.length && (
                        <span className="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-bold">Tekshiring</span>
                      )}
                    </div>
                    {Boolean(it.alternatives?.length) && (
                      <select
                        aria-label="Qaysi biri?"
                        value={it.product_uuid}
                        onChange={(e) => chooseAlternative(idx, e.target.value)}
                        className="mt-1.5 w-full px-2 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-950"
                      >
                        <option value={it.product_uuid}>Qaysi biri? {it.name}</option>
                        {it.alternatives!.map((a) => (
                          <option key={a.product_uuid} value={a.product_uuid}>
                            {a.name} — {formatUZS(a.unit_price)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center rounded-xl bg-slate-50 border border-slate-200 overflow-hidden">
                      <button
                        type="button"
                        disabled={it.quantity <= qtyStep(it.unit)}
                        onClick={() => setItemQty(idx, round3(it.quantity - qtyStep(it.unit)))}
                        className="w-8 h-9 flex items-center justify-center text-slate-600 hover:bg-slate-200 disabled:opacity-30"
                        aria-label={`${it.name}: kamaytirish`}
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <QtyInput value={it.quantity} label={`${it.name}: miqdori`} onChange={(q) => setItemQty(idx, q)} />
                      <button
                        type="button"
                        onClick={() => setItemQty(idx, round3(it.quantity + qtyStep(it.unit)))}
                        className="w-8 h-9 flex items-center justify-center text-slate-600 hover:bg-slate-200"
                        aria-label={`${it.name}: ko'paytirish`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="font-extrabold text-slate-900 tabular-nums text-right ml-auto">
                      {formatUZS(it.subtotal)}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItem(idx)}
                      className="p-1 text-slate-400 hover:text-rose-600"
                      aria-label="O'chirish"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
              <div className="px-3 py-2.5 bg-slate-50 flex items-center justify-between font-bold">
                <span className="text-xs text-slate-600">Jami</span>
                <span className="text-base font-extrabold text-brand-700 tabular-nums">{formatUZS(result.total_amount)}</span>
              </div>
            </div>
          )}

          {(result.customer || result.payment_mode) && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              {result.customer && (
                <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-800 font-semibold">
                  Mijoz: {result.customer.full_name}
                </span>
              )}
              {result.payment_mode && (
                <span className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-900 font-semibold">
                  To&apos;lov: {result.payment_mode === "NASIYA" ? "Nasiya" : result.payment_mode === "CARD" ? "Karta" : "Naqd"}
                  {result.due_date ? ` (${result.due_date})` : ""}
                </span>
              )}
            </div>
          )}

          {result.customer_query && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              &laquo;{result.customer_query}&raquo; ismli mijoz aniq topilmadi. Mijozni to&apos;lov oynasida o&apos;zingiz tanlang.
            </div>
          )}

          {result.unmatched.length > 0 && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div>
                <b>Bazada topilmadi, savatga qo&apos;shilmaydi:</b> {result.unmatched.map((u) => `${u.quantity} ${u.unit} ${u.query}`.trim()).join(", ")}
              </div>
            </div>
          )}

          {result.items.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              <Btn tone="gray" onClick={() => apply(result, false)}>
                <ShoppingCart className="w-4 h-4" /> Savatga qo&apos;shish
              </Btn>
              <Btn onClick={() => apply(result, true)}>Savat + To&apos;lov →</Btn>
            </div>
          )}
        </div>
      )}

      <div className="pt-2 border-t border-slate-100 space-y-2.5">
        {cartCount > 0 && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-600">Savatda {cartCount} xil tovar</span>
            <b className="tabular-nums">{formatUZS(cartTotal)}</b>
          </div>
        )}
        <label className="flex items-center gap-2.5 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked);
              localStorage.setItem(AUTO_KEY, e.target.checked ? "1" : "0");
            }}
            className="w-5 h-5 accent-brand-600"
          />
          Hammasi aniq bo&apos;lsa, so&apos;ramasdan savatga qo&apos;shsin
        </label>
      </div>
    </Sheet>
  );
}
