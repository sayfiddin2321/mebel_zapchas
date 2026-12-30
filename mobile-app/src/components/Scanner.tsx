import { useEffect, useRef, useState } from "react";
import { Flashlight, FlashlightOff, Keyboard } from "lucide-react";
import { Btn, inputCls, Sheet } from "./ui";

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: HTMLVideoElement) => Promise<NativeBarcodeResult[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => NativeBarcodeDetector;
  }
}

const NATIVE_FORMATS = ["ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e", "itf", "qr_code"];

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

/**
 * Tezkor shtrix-kod skaneri:
 * 1) Android WebView / Chrome'da apparatli BarcodeDetector (juda tez va aniq)
 * 2) Boshqa brauzerlarda @zxing/browser (TRY_HARDER + barcha 1D/QR formatlar)
 * 3) Qorong'i ombor uchun fonar (torch) + qo'lda kiritish zaxirasi
 */
export default function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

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
    let stopZxing: (() => void) | undefined;

    const handleDetected = (raw: string) => {
      const code = raw.trim();
      if (!code || cancelled) return;
      cancelled = true;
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
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          // Bitta kamerali noutbuk/planshetlar uchun zaxira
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
        const caps = track?.getCapabilities?.() as { torch?: boolean } | undefined;
        if (caps?.torch) setHasTorch(true);

        // 1-usul: Android Chrome / WebView native BarcodeDetector
        let detector: NativeBarcodeDetector | null = null;
        if (typeof window.BarcodeDetector === "function") {
          try {
            detector = new window.BarcodeDetector({ formats: NATIVE_FORMATS });
          } catch {
            detector = null;
          }
        }

        if (detector) {
          video.srcObject = stream;
          await video.play();
          setEngineLabel("Shtrix-kodni ramkaga tuting");
          const loop = async () => {
            if (cancelled || !videoRef.current || !detector) return;
            if (videoRef.current.readyState >= 2) {
              try {
                const found = await detector.detect(videoRef.current);
                const hit = found.find((f) => f.rawValue);
                if (hit?.rawValue) return handleDetected(hit.rawValue);
              } catch {
                // keyingi kadrda qayta urinadi
              }
            }
            rafTimer = window.setTimeout(loop, 120);
          };
          void loop();
          return;
        }

        // 2-usul: @zxing/browser (streamni o'zi video'ga ulaydi va ijro etadi)
        setEngineLabel("Shtrix-kodni ramkaga tuting");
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
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.ITF,
          BarcodeFormat.QR_CODE,
        ]);

        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 });
        const controls = await reader.decodeFromStream(stream, videoRef.current, (result) => {
          if (result) handleDetected(result.getText());
        });
        stopZxing = () => controls.stop();
        if (cancelled) stopZxing();
      } catch (err) {
        if (!cancelled) setError(explainCameraError(err));
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(rafTimer);
      stopZxing?.();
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
    <Sheet title="Shtrix-kod skaneri" onClose={onClose}>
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
              <div className="w-[78%] h-32 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] relative">
                <div className="absolute inset-x-3 top-1/2 h-0.5 bg-rose-500/80 animate-pulse" />
              </div>
            </div>
            {hasTorch && (
              <button
                type="button"
                onClick={toggleTorch}
                className="absolute top-3 right-3 p-2.5 rounded-xl bg-black/60 text-white backdrop-blur"
                aria-label="Fonar"
              >
                {torchOn ? <FlashlightOff className="w-5 h-5 text-amber-300" /> : <Flashlight className="w-5 h-5" />}
              </button>
            )}
          </div>
          <div className="text-center text-xs text-slate-500">{engineLabel}</div>
        </div>
      )}

      {(error || showManual) ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (manual.trim()) onCode(manual.trim());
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
