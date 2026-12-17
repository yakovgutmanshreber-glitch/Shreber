"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const LAST_KEY = "nav:last:"; // + section ("/contacts") -> last full path in it
const SCROLL_KEY = "nav:scroll:"; // + full path -> scrollY

export const sectionOf = (pathname: string) => "/" + (pathname.split("/")[1] ?? "");

export function getLastPath(section: string): string | null {
  try {
    return sessionStorage.getItem(LAST_KEY + section);
  } catch {
    return null;
  }
}

// Remembers, per browser tab, (1) the last page visited inside each section so
// the sidebar returns to it (e.g. the contact you had open, not the list), and
// (2) the scroll position of every page, restored when you come back to it.
export function NavMemory() {
  const pathname = usePathname();
  const fullRef = useRef("");
  const ignoreSave = useRef(false);

  useEffect(() => {
    const full = pathname + window.location.search;
    fullRef.current = full;
    try {
      sessionStorage.setItem(LAST_KEY + sectionOf(pathname), full);
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event("nav-memory"));

    // Restore scroll once the page has rendered (data loads async, so retry
    // until the page is tall enough or ~2.5s passed).
    let y = 0;
    try {
      y = Number(sessionStorage.getItem(SCROLL_KEY + full) ?? 0);
    } catch {
      /* ignore */
    }
    ignoreSave.current = true;
    const stopIgnoring = () => (ignoreSave.current = false);
    window.addEventListener("wheel", stopIgnoring, { once: true, passive: true });
    window.addEventListener("touchstart", stopIgnoring, { once: true, passive: true });
    window.addEventListener("keydown", stopIgnoring, { once: true });
    let tries = 0;
    const timer = window.setInterval(() => {
      tries++;
      if (y <= 0) {
        if (tries >= 3) done();
        return;
      }
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      if (maxY >= y - 2 || tries >= 25) {
        window.scrollTo(0, y);
        done();
      }
    }, 100);
    function done() {
      window.clearInterval(timer);
      window.setTimeout(() => (ignoreSave.current = false), 150);
    }
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("wheel", stopIgnoring);
      window.removeEventListener("touchstart", stopIgnoring);
      window.removeEventListener("keydown", stopIgnoring);
    };
  }, [pathname]);

  useEffect(() => {
    let timer: number | undefined;
    const onScroll = () => {
      if (ignoreSave.current) return;
      const key = fullRef.current;
      const y = window.scrollY;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        try {
          sessionStorage.setItem(SCROLL_KEY + key, String(Math.round(y)));
        } catch {
          /* ignore */
        }
      }, 120);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(timer);
    };
  }, []);

  return null;
}
