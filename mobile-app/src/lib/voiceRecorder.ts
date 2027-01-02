/** Bitta gapni yozib oladi va gap tugaganini o'zi sezadi: kassir faqat bir marta bosadi. */

const STEP_MS = 50;
const SILENCE_MS = 900;
const MIN_VOICE_MS = 200;
const NO_VOICE_MS = 8000;
export const MAX_RECORD_SEC = 25;

/** Do'kondagi doimiy shovqin darajasi o'zi aniqlanadi: gap shundan sezilarli baland bo'lishi kerak. */
export function createSilenceDetector() {
  const recent: number[] = [];
  let voiced = 0;
  let silence = 0;
  let elapsed = 0;
  return {
    heard: () => voiced >= MIN_VOICE_MS,
    step(rms: number): "listen" | "finished" | "nothing" {
      elapsed += STEP_MS;
      recent.push(rms);
      if (recent.length > 3000 / STEP_MS) recent.shift();
      const noise = Math.min(...recent);
      if (rms > Math.max(0.012, noise * 2.5)) {
        voiced += STEP_MS;
        silence = 0;
      } else {
        silence += STEP_MS;
      }
      if (voiced >= MIN_VOICE_MS) return silence >= SILENCE_MS ? "finished" : "listen";
      return elapsed >= NO_VOICE_MS ? "nothing" : "listen";
    },
  };
}

export interface PhraseRecording {
  /** Yozishni tugatib, ovozni yuboradi */
  finish: () => void;
  /** Yozuvni tashlab yuboradi */
  cancel: () => void;
}

export const canRecord = () =>
  typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";

/** onDone(null): ovoz eshitilmadi. Mikrofonga ruxsat bo'lmasa xato otadi. */
export async function recordPhrase(opts: { onLevel: (level: number) => void; onDone: (audio: Blob | null) => void }): Promise<PhraseRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
  let rec: MediaRecorder;
  try {
    rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    throw err;
  }
  const chunks: Blob[] = [];
  const detector = createSilenceDetector();
  let measured = false;
  let cancelled = false;
  let timer = 0;
  let ctx: AudioContext | null = null;

  const stop = () => {
    window.clearInterval(timer);
    window.clearTimeout(limit);
    if (rec.state !== "inactive") rec.stop();
  };
  const limit = window.setTimeout(stop, MAX_RECORD_SEC * 1000);

  rec.ondataavailable = (ev) => {
    if (ev.data?.size) chunks.push(ev.data);
  };
  rec.onstop = () => {
    window.clearInterval(timer);
    window.clearTimeout(limit);
    stream.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => undefined);
    if (cancelled) return;
    const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
    // Ovoz balandligi o'lchanmagan telefonda yozuvning o'zi yuboriladi
    opts.onDone(blob.size > 400 && (!measured || detector.heard()) ? blob : null);
  };
  rec.start();

  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      ctx = new Ctx();
      void ctx.resume().catch(() => undefined);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      timer = window.setInterval(() => {
        if (ctx?.state !== "running") return;
        measured = true;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const b of data) sum += ((b - 128) / 128) ** 2;
        const rms = Math.sqrt(sum / data.length);
        opts.onLevel(Math.min(1, rms * 6.5));
        if (detector.step(rms) !== "listen") stop();
      }, STEP_MS);
    }
  } catch {
    // O'lchab bo'lmasa kassir tugmani o'zi bosib tugatadi
  }

  return {
    finish: stop,
    cancel: () => {
      cancelled = true;
      stop();
    },
  };
}
