import { useEffect, useRef, useState } from "react";
import { Sheet } from "./ui";

/** Kamera orqali shtrix-kod o'qish. Kutubxona faqat kerak bo'lganda yuklanadi. */
export default function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [error, setError] = useState("");

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (cancelled) return;
        const controls = await new BrowserMultiFormatReader().decodeFromConstraints(
          { video: { facingMode: "environment" } },
          videoRef.current!,
          (result, _err, ctl) => {
            if (!result || cancelled) return;
            cancelled = true;
            ctl.stop();
            navigator.vibrate?.(60);
            onCodeRef.current(result.getText());
          }
        );
        stop = () => controls.stop();
        if (cancelled) stop();
      } catch {
        if (!cancelled) setError("Kamerani ochib bo'lmadi. Kamera ruxsatini tekshiring (brauzerda HTTPS kerak).");
      }
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  return (
    <Sheet title="Shtrix-kodni kameraga tuting" onClose={onClose}>
      {error ? (
        <div className="p-4 rounded-xl bg-rose-50 text-rose-700 text-sm">{error}</div>
      ) : (
        <video ref={videoRef} playsInline muted className="w-full aspect-[4/3] object-cover rounded-2xl bg-slate-900" />
      )}
    </Sheet>
  );
}
