"use client";

import { useEffect, useRef } from "react";

/** Silent loop of the CLI compiling several projects. Stays on its poster with reduced motion. */
export function HeroVideo() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (query.matches) video.pause();
      else void video.play().catch(() => {});
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  return (
    <video
      ref={ref}
      className="block aspect-[4/3] w-full border border-rule bg-paper"
      src="/media/hero.mp4"
      poster="/media/hero-poster.webp"
      width={1200}
      height={900}
      muted
      loop
      playsInline
      preload="metadata"
      aria-label="The latex-api CLI compiles a paper, a CV, a poster, a brochure and a thesis; each PDF lands on a pile next to the terminal."
    />
  );
}
