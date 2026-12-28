import { useEffect, useRef } from "react";

/** Android "orqaga" tugmasi va Escape: eng ustki oyna yopiladi, ilova birdan yopilib ketmaydi. */
const stack: Array<{ run: () => void }> = [];

export function useBack(handler: (() => void) | null) {
  const latest = useRef(handler);
  latest.current = handler;
  const active = handler !== null;
  useEffect(() => {
    if (!active) return;
    const entry = { run: () => latest.current?.() };
    stack.push(entry);
    return () => {
      stack.splice(stack.indexOf(entry), 1);
    };
  }, [active]);
}

export function goBack(): boolean {
  const top = stack[stack.length - 1];
  top?.run();
  return Boolean(top);
}
