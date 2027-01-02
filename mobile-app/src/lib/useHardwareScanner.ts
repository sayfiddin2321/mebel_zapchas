import { useEffect, useRef } from "react";

// Arzon Bluetooth skanerlar belgilar orasida 50-80 ms kutadi. Odam bunchalik tez 4 ta belgi va Enter bosmaydi
const MAX_GAP_MS = 100;
const MIN_LENGTH = 4;

/**
 * USB / Bluetooth skaner klaviatura kabi yozadi, lekin odamdan ancha tez va oxirida Enter (yoki Tab) bosadi.
 * Qidiruv maydoni tanlanmagan bo'lsa ham kod yo'qolmaydi. Matn maydoniga aralashmaydi, son maydoniga (miqdor, narx)
 * tushib qolgan shtrix-kodni esa qaytarib olib, tovar sifatida qo'shadi.
 */
export function useHardwareScanner(onCode: (code: string) => void, enabled = true) {
  const handler = useRef(onCode);
  handler.current = onCode;

  useEffect(() => {
    if (!enabled) return;
    let buffer = "";
    let last = 0;
    let field: HTMLInputElement | null = null;
    let fieldValue = "";
    const reset = () => {
      buffer = "";
      field = null;
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const numeric = el instanceof HTMLInputElement && /^(decimal|numeric|none)$/.test(el.inputMode) ? el : null;
      if (!numeric && el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) {
        reset();
        return;
      }
      // Tugma bosilgan vaqt: dastur band bo'lib (sinxron, rasm) kechiksa ham kodning boshi kesilmaydi
      const now = e.timeStamp;
      if (now - last > MAX_GAP_MS || field !== numeric) reset();
      if (e.key === "Enter" || e.key === "Tab") {
        if (buffer.length >= (field ? 8 : MIN_LENGTH)) {
          // Aks holda Enter tanlangan tugmani ham bosib yuboradi
          e.preventDefault();
          e.stopPropagation();
          const code = buffer;
          if (field) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, fieldValue);
            field.dispatchEvent(new Event("input", { bubbles: true }));
            field.blur();
          }
          reset();
          handler.current(code);
        }
        return;
      }
      if (e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return;
      last = now;
      if (!buffer && numeric) {
        field = numeric;
        fieldValue = numeric.value;
      }
      // Ruscha klaviaturada ham raqam tugmasi raqam bo'lib o'qiladi
      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      buffer += digit ? digit[1] : e.key;
      if (buffer.length > 1 && !field) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
