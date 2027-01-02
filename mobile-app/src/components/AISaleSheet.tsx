import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Mic, MicOff, Minus, Plus, ShoppingCart, Sparkles, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { getShopMeta } from "../lib/sync";
import { formatUZS, round2, round3 } from "../lib/util";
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

const MAX_RECORD_SEC = 25;

export default function AISaleSheet({
  onClose,
  onApply,
  onCommand,
}: {
  onClose: () => void;
  onApply: (result: AIParseSaleResult, goCheckout: boolean) => void;
  onCommand: (command: AICommand) => Promise<string>;
}) {
  const [answer, setAnswer] = useState("");
  const [text, setText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [geminiReady, setGeminiReady] = useState(false);
  const [lang, setLang] = useState<"uz-UZ" | "ru-RU">("uz-UZ");
  const [result, setResult] = useState<AIParseSaleResult | null>(null);

  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const peakLevelRef = useRef<number>(0);
  const chunksRef = useRef<Blob[]>([]);
  const speechRef = useRef<SpeechRecLike | null>(null);
  const { busy, run } = useBusy();
  const hasMediaRecorder = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";
  const hasSpeech = Boolean(getSpeechCtor());

  const cleanupAudioMeter = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      audioCtxRef.current?.close();
    } catch {}
    audioCtxRef.current = null;
    setVoiceLevel(0);
  };

  useEffect(() => {
    api<{ gemini_configured: boolean }>("/ai/status/")
      .then((s) => setGeminiReady(Boolean(s.gemini_configured)))
      .catch(() => undefined);
    return () => {
      cleanupAudioMeter();
      try {
        speechRef.current?.stop();
        mediaRecRef.current?.stop();
        streamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {}
    };
  }, []);

  useEffect(() => {
    if (!recording) {
      setRecSec(0);
      return;
    }
    const t = setInterval(() => {
      setRecSec((s) => {
        if (s + 1 >= MAX_RECORD_SEC) {
          stopRecording();
          return MAX_RECORD_SEC;
        }
        return s + 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [recording]);

  const show = async (res: AIParseSaleResult, emptyMessage: string) => {
    if (res.command) {
      setResult(null);
      const reply = await onCommand(res.command);
      setAnswer(reply);
      speak(reply);
      return;
    }
    setAnswer("");
    setResult(res);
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

  const analyzeAudioBlob = (blob: Blob, mime: string) => {
    run(async () => {
      const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
      const fd = new FormData();
      fd.append("audio", blob, `voice.${ext}`);
      const res = await api<AIParseSaleResult>("/ai/parse-sale/", "POST", fd);
      if (res.transcript) setText(res.transcript);
      await show(res, "Ovozdan mahsulot topilmadi — aniqroq ayting yoki matn yozing");
    });
  };

  const stopRecording = () => {
    setRecording(false);
    cleanupAudioMeter();
    try {
      if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
        mediaRecRef.current.stop();
      }
    } catch {}
    try {
      speechRef.current?.stop();
    } catch {}
  };

  const startVoiceMeter = (stream: MediaStream) => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      peakLevelRef.current = 0;

      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        const norm = Math.min(1, rms * 6.5);
        if (norm > peakLevelRef.current) peakLevelRef.current = norm;
        setVoiceLevel(norm);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      peakLevelRef.current = 1;
    }
  };

  const toggleMic = async () => {
    if (recording) {
      stopRecording();
      return;
    }

    // 1. Gemini Audio + Shovqin filtri (echoCancellation + noiseSuppression + autoGainControl)
    if (geminiReady && hasMediaRecorder) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        streamRef.current = stream;
        startVoiceMeter(stream);
        const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm")
            ? "audio/webm"
            : MediaRecorder.isTypeSupported("audio/mp4")
              ? "audio/mp4"
              : "";
        const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        chunksRef.current = [];
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          const hadVoice = peakLevelRef.current >= 0.03;
          const finalMime = rec.mimeType || mime || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: finalMime });
          if (!hadVoice) {
            toast("Ovoz eshitilmadi — mikrofonga yaqinroq gapiring", true);
            return;
          }
          if (blob.size > 400) {
            analyzeAudioBlob(blob, finalMime.split(";")[0]);
          }
        };
        mediaRecRef.current = rec;
        rec.start();
        setRecording(true);
        return;
      } catch {
        toast("Mikrofonga ruxsat berilmadi — sozlamalardan ruxsat bering yoki matn yozing", true);
        return;
      }
    }

    // 2. Zaxira: brauzer SpeechRecognition (offline / kalit bo'lmaganda)
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      toast("Ovoz yozish uchun mikrofonga ruxsat bering yoki matn yozing", true);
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
      toast("Mikrofon ruxsatini tekshiring yoki matn yozing", true);
    };
    rec.onend = () => {
      setRecording(false);
      if (finalText.trim()) analyze(finalText);
    };
    speechRef.current = rec;
    setRecording(true);
    try {
      rec.start();
    } catch {
      setRecording(false);
    }
  };

  const adjustItemQty = (index: number, delta: number) => {
    setResult((prev) => {
      if (!prev) return prev;
      const items = prev.items
        .map((it, i) => {
          if (i !== index) return it;
          const step = /^(kg|кг)$/i.test(it.unit) ? delta * 0.5 : delta;
          const nextQty = round3(Math.max(0, it.quantity + step));
          if (nextQty <= 0) return null;
          return {
            ...it,
            quantity: nextQty,
            subtotal: round2(nextQty * it.unit_price),
            by_amount_uzs: null,
          };
        })
        .filter((x): x is AIQuickSaleItem => x !== null);
      const total = round2(items.reduce((s, x) => s + x.subtotal, 0));
      return { ...prev, items, total_amount: total };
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

  const canVoice = (geminiReady && hasMediaRecorder) || hasSpeech;
  const barMultipliers = [0.35, 0.6, 0.85, 1, 0.75, 0.95, 0.65, 1, 0.8, 0.55, 0.9, 0.4];

  return (
    <Sheet title="AI Tezkor Savdo" onClose={onClose}>
      {answer ? (
        <div role="status" className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-base font-semibold text-emerald-950">
          {answer}
        </div>
      ) : (
        <div className="p-3 rounded-2xl bg-brand-50/70 border border-brand-200/80 text-xs text-brand-950 space-y-1">
          <div className="font-bold flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-brand-600" /> Shovqin filtrli AI — aniq hisoblaydi
            </span>
            <span className="px-2 py-0.5 rounded-full bg-white text-[10px] font-bold text-brand-700 border border-brand-200">
              {geminiReady ? "Gemini Audio" : "Tezkor tahlil"}
            </span>
          </div>
          <div className="text-brand-800">
            Namuna: <b>«2 ta non, 20 minglik shakar, bitta kola»</b> — «mmm, xmm, yo&apos;q 3 ta emas 2 ta» kabi so&apos;zlarni o&apos;zi tozalaydi!
          </div>
          <div className="text-brand-800">
            Yana: <b>«jami qancha», «shakarni olib tashla», «50 ming naqd oldim», «omborda nechta non bor», «bugungi savdo qancha»</b>
          </div>
        </div>
      )}

      <div className="space-y-2.5">
        {recording && (
          <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-rose-800">Eshityapman... (0:{String(recSec).padStart(2, "0")})</div>
                <div className="text-[11px] text-rose-600 truncate">Tashqi shovqin va «mmm/aaa» avtomatik filtrlanadi</div>
              </div>
            </div>
            <div className="flex items-center gap-0.5 h-7 shrink-0" aria-hidden="true">
              {barMultipliers.map((m, idx) => (
                <span
                  key={idx}
                  className="w-1 rounded-full bg-rose-500 transition-all duration-75"
                  style={{ height: `${Math.max(20, Math.round(voiceLevel * m * 100))}%` }}
                />
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500">Buyruq matni</span>
          {!geminiReady && hasSpeech && (
            <div className="flex gap-1">
              {(["uz-UZ", "ru-RU"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLang(l)}
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${lang === l ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600"}`}
                >
                  {l === "uz-UZ" ? "O'zb" : "Рус"}
                </button>
              ))}
            </div>
          )}
        </div>
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Masalan: 3 ta non, 20 minglik shakar, 1 litr sut..."
          className="w-full px-3.5 py-2.5 rounded-2xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-brand-500 focus:outline-none text-sm"
        />
        <div className="grid grid-cols-2 gap-2">
          {canVoice && (
            <Btn tone={recording ? "red" : "gray"} disabled={busy} onClick={toggleMic}>
              {recording ? <MicOff className="w-4 h-4 animate-pulse" /> : <Mic className="w-4 h-4" />}
              {recording ? `To'xtatish (0:${String(recSec).padStart(2, "0")})` : "Ovoz bilan aytish"}
            </Btn>
          )}
          <Btn disabled={busy || recording || !text.trim()} onClick={() => analyze()} className={canVoice ? "" : "col-span-2"}>
            <Sparkles className="w-4 h-4" /> {busy ? "Hisoblanmoqda..." : "Hisoblash"}
          </Btn>
        </div>
      </div>

      {result && (
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-slate-700">Topilgan mahsulotlar ({result.items.length})</span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 font-semibold">
              {result.engine === "gemini" ? "Gemini AI + Aniq baza" : "Tezkor aniq tahlil"}
            </span>
          </div>

          {result.items.length > 0 && (
            <div className="rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden bg-white">
              {result.items.map((it, idx) => (
                <div key={`${it.product_uuid}-${idx}`} className="px-3 py-2.5 flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0 flex-1">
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
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center rounded-xl bg-slate-50 border border-slate-200 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => adjustItemQty(idx, -1)}
                        className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-200"
                        aria-label="Kamaytirish"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustItemQty(idx, 1)}
                        className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-200"
                        aria-label="Ko'paytirish"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="font-extrabold text-slate-900 tabular-nums text-right min-w-[78px]">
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
                <span className="text-xs text-slate-600">JAMI SUMMA (100% aniq):</span>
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
              <Btn tone="gray" onClick={() => onApply(result, false)}>
                <ShoppingCart className="w-4 h-4" /> Savatga qo&apos;shish
              </Btn>
              <Btn onClick={() => onApply(result, true)}>Savat + To&apos;lov →</Btn>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
