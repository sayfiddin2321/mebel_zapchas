import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Flashlight, FlashlightOff, Keyboard, Repeat, Volume2, VolumeX } from "lucide-react";
import { normalizeBarcode } from "../lib/barcode";
import { Btn, inputCls, Sheet } from "./ui";

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: HTMLVideoElement | HTMLCanvasElement) => Promise<NativeBarcodeResult[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: {
      new (opts?: { formats?: string[] }): NativeBarcodeDetector;
      getSupportedFormats?: () => Promise<string[]>;
    };
  }
}

// ITF va UPC-E ataylab yo'q: kamera ularni uzun kodning bir bo'lagidan ham "o'qib" yuboradi
const NATIVE_FORMATS = ["ean_13", "ean_8", "upc_a", "code_128", "code_39", "qr_code", "data_matrix"];
/** Shuncha vaqt ichida telefonning o'z skaneri hech narsa topmasa, zaxira skaner ham qo'shiladi. */
const FALLBACK_AFTER_MS = 3500;

/** Ba'zi telefonlarda BarcodeDetector bor ko'rinadi, lekin ishlamaydi: oldindan sinab ko'ramiz. */
async function createNativeDetector(): Promise<NativeBarcodeDetector | null> {
  const Detector = window.BarcodeDetector;
  if (typeof Detector !== "function") return null;
  try {
    const supported = (await Detector.getSupportedFormats?.()) ?? NATIVE_FORMATS;
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    if (!formats.includes("ean_13")) return null;
    const detector = new Detector({ formats });
    const probe = document.createElement("canvas");
    probe.width = probe.height = 32;
    probe.getContext("2d")?.fillRect(0, 0, 32, 32);
    await detector.detect(probe);
    return detector;
  } catch {
    return null;
  }
}

let sharedBeepCtx: AudioContext | null = null;
function playScanBeep(ok = true) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedBeepCtx || sharedBeepCtx.state === "closed") sharedBeepCtx = new Ctx();
    if (sharedBeepCtx.state === "suspended") void sharedBeepCtx.resume();
    const osc = sharedBeepCtx.createOscillator();
    const gain = sharedBeepCtx.createGain();
    osc.type = ok ? "sine" : "triangle";
    osc.frequency.setValueAtTime(ok ? 1480 : 480, sharedBeepCtx.currentTime);
    gain.gain.setValueAtTime(0.18, sharedBeepCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedBeepCtx.currentTime + (ok ? 0.09 : 0.16));
    osc.connect(gain);
    gain.connect(sharedBeepCtx.destination);
    osc.start();
    osc.stop(sharedBeepCtx.currentTime + (ok ? 0.095 : 0.17));
  } catch {
    // ovoz chiqarish bloklangan bo'lishi mumkin
  }
}

function explainCameraError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "Brauzerda kamera faqat HTTPS (yoki localhost) da va Android APK ilovada ochiladi. Hozir qo'lda shtrix-kod kiriting yoki APK orqali kiring.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Kamera ruxsati rad etildi. Telefon sozlamalari → Ilovalar → SavdoPOS → Ruxsatlar → Kamera ni yoqing.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "Ushbu qurilmada kamera topilmadi.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Kamera boshqa ilova tomonidan band qilingan. Boshqa ilovalarni yopib qayta urining.";
  }
  return "Kamerani ochib bo'lmadi. Ruxsatni tekshiring yoki shtrix-kodni qo'lda kiriting.";
}

export interface ScanFeedback {
  ok: boolean;
  label?: string;
  /** true bo'lsa skaner yopiladi (masalan noma'lum tovarni tezkor qo'shishga o'tganda) */
  close?: boolean;
}

/**
 * Professional shtrix-kod skaneri:
 * 1) Telefonning o'z skaneri (BarcodeDetector): tez
 * 2) @zxing/browser: birinchisi yo'q, buzilgan yoki bir necha soniya topa olmagan bo'lsa
 * 3) Uzluksiz kassa rejimi (continuous): kamera yopilmasdan "BIP!" ovozi + vibratsiya bilan ketma-ket urish
 * 4) Qorong'i ombor uchun fonar (torch) + qo'lda kiritish zaxirasi
 */
export default function Scanner({
  onCode,
  onClose,
  continuous = false,
  onContinuousCode,
}: {
  onCode: (code: string) => void;
  onClose: () => void;
  continuous?: boolean;
  onContinuousCode?: (code: string) => ScanFeedback;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onCodeRef = useRef(onCode);
  const onContRef = useRef(onContinuousCode);
  onCodeRef.current = onCode;
  onContRef.current = onContinuousCode;

  const [rapidMode, setRapidMode] = useState(continuous);
  const rapidRef = useRef(rapidMode);
  rapidRef.current = rapidMode;

  const [soundOn, setSoundOn] = useState(true);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;

  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const [scannedCount, setScannedCount] = useState(0);
  const [lastBanner, setLastBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [flashOk, setFlashOk] = useState(false);

  const [error, setError] = useState("");
  const [torchOn, setTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [manual, setManual] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [engineLabel, setEngineLabel] = useState("Kamera ochilmoqda...");

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafTimer = 0;
    let zxingTimer = 0;

    const handleDetected = (raw: string) => {
      const code = normalizeBarcode(raw);
      if (!code || cancelled) return;

      const now = Date.now();
      // Uzluksiz rejimda bir xil kodni 1.4 soniya ichida 2 marta urib yubormaslik
      if (rapidRef.current && onContRef.current) {
        // Kod kadrda turgan paytda vaqt yangilanadi: tovar qo'lda turib qolsa qayta-qayta qo'shilmaydi
        const same = lastScanRef.current.code === code && now - lastScanRef.current.at < 1400;
        lastScanRef.current = { code, at: now };
        if (same) return;
        const fb = onContRef.current(code);
        if (soundRef.current) playScanBeep(fb.ok);
        navigator.vibrate?.(fb.ok ? 55 : [40, 40, 40]);
        if (fb.close) {
          cancelled = true;
          return;
        }
        if (fb.ok) {
          setScannedCount((c) => c + 1);
          setFlashOk(true);
          window.setTimeout(() => setFlashOk(false), 320);
        }
        setLastBanner({ ok: fb.ok, text: fb.label || code });
        return;
      }

      cancelled = true;
      if (soundRef.current) playScanBeep(true);
      navigator.vibrate?.(60);
      onCodeRef.current(code);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(explainCameraError(null));
        return;
      }

      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) return;

        const track = stream.getVideoTracks()[0] ?? null;
        trackRef.current = track;
        const caps = track?.getCapabilities?.() as { torch?: boolean; focusMode?: string[] } | undefined;
        if (caps?.torch) setHasTorch(true);
        if (caps?.focusMode?.includes("continuous")) {
          void track?.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => undefined);
        }

        setEngineLabel("Shtrix-kodni ramkaga tuting");
        video.srcObject = stream;
        await video.play();

        const startZxing = async () => {
          const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
            import("@zxing/browser"),
            import("@zxing/library"),
          ]);
          if (cancelled || !videoRef.current) return;
          const hints = new Map();
          hints.set(DecodeHintType.TRY_HARDER, true);
          hints.set(DecodeHintType.POSSIBLE_FORMATS, [
            BarcodeFormat.EAN_13,
            BarcodeFormat.EAN_8,
            BarcodeFormat.UPC_A,
            BarcodeFormat.CODE_128,
            BarcodeFormat.CODE_39,
            BarcodeFormat.QR_CODE,
            BarcodeFormat.DATA_MATRIX,
          ]);
          const reader = new BrowserMultiFormatReader(hints);
          // Faqat ramka atrofi o'qiladi: kod kattaroq ko'rinadi va yondagi tovar aralashmaydi
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          let turn = 0;
          const tick = () => {
            const v = videoRef.current;
            if (cancelled || !v || !ctx) return;
            if (v.readyState >= 2 && v.videoWidth) {
              const wide = turn++ % 3 === 2;
              const w = Math.round(v.videoWidth * (wide ? 1 : 0.8));
              const h = Math.round(v.videoHeight * (wide ? 1 : 0.5));
              const scale = Math.min(1, 1100 / w);
              canvas.width = Math.round(w * scale);
              canvas.height = Math.round(h * scale);
              ctx.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
              try {
                handleDetected(reader.decodeFromCanvas(canvas).getText());
              } catch {
                // bu kadrda kod yo'q
              }
            }
            zxingTimer = window.setTimeout(tick, 130);
          };
          tick();
        };

        const detector = await createNativeDetector();
        if (!detector) {
          await startZxing();
          return;
        }
        const startedAt = Date.now();
        let errors = 0;
        let seen = false;
        let zxingOn = false;
        const loop = async () => {
          const v = videoRef.current;
          if (cancelled || !v) return;
          if (v.readyState >= 2) {
            try {
              const hit = (await detector.detect(v)).find((f) => f.rawValue)?.rawValue;
              errors = 0;
              if (hit) {
                seen = true;
                handleDetected(hit);
              }
            } catch {
              errors += 1;
            }
          }
          if (cancelled) return;
          if (!zxingOn && !seen && (errors >= 5 || Date.now() - startedAt > FALLBACK_AFTER_MS)) {
            zxingOn = true;
            void startZxing().catch(() => undefined);
          }
          if (errors < 5) rafTimer = window.setTimeout(loop, 110);
        };
        void loop();
      } catch (err) {
        if (!cancelled) setError(explainCameraError(err));
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(rafTimer);
      window.clearTimeout(zxingTimer);
      stream?.getTracks().forEach((t) => t.stop());
      trackRef.current = null;
    };
  }, []);

  async function toggleTorch() {
    const track = trackRef.current;
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      // ba'zi qurilmalarda fonar cheklangan bo'lishi mumkin
    }
  }

  return (
    <Sheet title={rapidMode ? "Tezkor uzluksiz skaner" : "Shtrix-kod skaneri"} onClose={onClose}>
      {error ? (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-sm space-y-2">
          <div className="font-semibold">Kamera ishga tushmadi</div>
          <div>{error}</div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-[4/3]">
            <video ref={videoRef} playsInline muted autoPlay className="w-full h-full object-cover" />
            {/* Skanerlash ramkasi */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className={`w-[80%] h-32 rounded-2xl border-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] relative transition-colors duration-150 ${
                  flashOk ? "border-emerald-300 bg-emerald-400/20" : "border-emerald-400/90"
                }`}
              >
                <div className="absolute inset-x-3 top-1/2 h-0.5 bg-rose-500/80 animate-pulse" />
              </div>
            </div>
            {/* Yuqori boshqaruv tugmalari */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
              {onContinuousCode ? (
                <button
                  type="button"
                  onClick={() => setRapidMode((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold backdrop-blur transition ${
                    rapidMode ? "bg-emerald-600/90 text-white" : "bg-black/60 text-white/90"
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" /> {rapidMode ? "Uzluksiz: YOQ" : "1 marta"}
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSoundOn((v) => !v)}
                  className="p-2 rounded-xl bg-black/60 text-white backdrop-blur"
                  aria-label="Ovoz"
                  title={soundOn ? "Bip ovozi yoqilgan" : "Ovoz o'chirilgan"}
                >
                  {soundOn ? <Volume2 className="w-4 h-4 text-emerald-300" /> : <VolumeX className="w-4 h-4 text-slate-300" />}
                </button>
                {hasTorch && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    className="p-2 rounded-xl bg-black/60 text-white backdrop-blur"
                    aria-label="Fonar"
                  >
                    {torchOn ? <FlashlightOff className="w-4 h-4 text-amber-300" /> : <Flashlight className="w-4 h-4" />}
                  </button>
                )}
              </div>
            </div>
            {/* Oxirgi skanerlangan mahsulot yorlig'i */}
            {lastBanner && (
              <div
                className={`absolute bottom-3 left-3 right-3 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 backdrop-blur ${
                  lastBanner.ok ? "bg-emerald-600/95 text-white" : "bg-amber-600/95 text-white"
                }`}
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{lastBanner.text}</span>
              </div>
            )}
          </div>
          <div className="text-center text-xs text-slate-500">
            {rapidMode ? "Ketma-ket skanerlang — har bir tovar darhol savatga tushadi!" : engineLabel}
          </div>
        </div>
      )}

      {rapidMode && scannedCount > 0 && (
        <Btn onClick={onClose}>
          Tayyor — Savatga o&apos;tish ({scannedCount} ta qo&apos;shildi) →
        </Btn>
      )}

      {(error || showManual) ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!manual.trim()) return;
            if (rapidMode && onContinuousCode) {
              const fb = onContinuousCode(normalizeBarcode(manual));
              if (soundOn) playScanBeep(fb.ok);
              setManual("");
              if (fb.ok) setScannedCount((c) => c + 1);
              setLastBanner({ ok: fb.ok, text: fb.label || manual.trim() });
            } else {
              onCode(normalizeBarcode(manual));
            }
          }}
        >
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Shtrix-kod raqamini yozing..."
            className={inputCls}
            autoFocus={Boolean(error)}
          />
          <Btn small type="submit" disabled={!manual.trim()}>
            OK
          </Btn>
        </form>
      ) : (
        <Btn small tone="gray" onClick={() => setShowManual(true)} className="w-full">
          <Keyboard className="w-4 h-4" /> Kodni qo&apos;lda kiritish
        </Btn>
      )}
    </Sheet>
  );
}
