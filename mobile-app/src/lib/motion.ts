import { useEffect, useRef } from "react";
import Lenis from "lenis";
import gsap from "gsap";

/**
 * Initializes Lenis smooth inertial scrolling synchronized with GSAP's ticker
 * so scrolling and GSAP animations share one 60/120fps render loop.
 */
export function useLenisSmoothScroll() {
  useEffect(() => {
    const lenis = new Lenis({
      duration: 1.05,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      touchMultiplier: 1.5,
    });

    const onTick = (time: number) => {
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(onTick);
    gsap.ticker.lagSmoothing(0);

    return () => {
      gsap.ticker.remove(onTick);
      lenis.destroy();
    };
  }, []);
}

/**
 * Choreographs buttery GSAP staggered entrance animations for mobile cards/items.
 */
export function useGsapStagger(deps: unknown[] = []) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el?.querySelector(".gsap-item")) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".gsap-item",
        { y: 18, opacity: 0, scale: 0.98 },
        {
          y: 0,
          opacity: 1,
          scale: 1,
          duration: 0.45,
          stagger: { amount: 0.25 },
          ease: "power3.out",
          clearProps: "transform",
        }
      );
    }, el);
    return () => ctx.revert();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return containerRef;
}

/**
 * Tactile press bounce animation via GSAP.
 */
export function pulseElement(target: HTMLElement | null) {
  if (!target) return;
  gsap.fromTo(
    target,
    { scale: 0.94 },
    { scale: 1, duration: 0.32, ease: "back.out(2.2)" }
  );
}
