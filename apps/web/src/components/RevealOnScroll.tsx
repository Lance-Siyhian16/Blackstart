"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

const STAGGER_MS = 110;
const MAX_STAGGER_STEPS = 6;
const SKIPPED_TAGS = new Set(["DIALOG", "SCRIPT", "TEMPLATE", "STYLE"]);

/**
 * Scroll-reveal controller: elements marked `data-reveal`, and every direct child of a
 * `data-reveal-group` container, slide and fade into place as they enter the viewport.
 * Group children are staggered in order. The hidden starting state lives in globals.css and
 * applies only when scripting is on and the visitor has not asked for reduced motion, so
 * content is never hidden for anyone who cannot see the animation.
 */
export function RevealOnScroll() {
  const pathname = usePathname();

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const reveal = (el: Element) => {
      el.setAttribute("data-revealed", "");
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            reveal(entry.target);
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -6% 0px" },
    );

    const collect = () => {
      document.querySelectorAll("[data-reveal-group]").forEach((group) => {
        Array.from(group.children).forEach((child, index) => {
          if (SKIPPED_TAGS.has(child.tagName) || child.hasAttribute("data-reveal")) {
            return;
          }
          child.setAttribute("data-reveal", "");
          if (child instanceof HTMLElement || child instanceof SVGElement) {
            child.style.setProperty(
              "--reveal-delay",
              `${Math.min(index, MAX_STAGGER_STEPS) * STAGGER_MS}ms`,
            );
          }
        });
      });

      document
        .querySelectorAll("[data-reveal]:not([data-revealed]):not([data-reveal-watched])")
        .forEach((el) => {
          if (reduced) {
            reveal(el);
            return;
          }
          el.setAttribute("data-reveal-watched", "");
          observer.observe(el);
        });
    };

    collect();

    // Pick up content that renders later (client-side navigation, late data).
    let scheduled = false;
    const mutationObserver = new MutationObserver(() => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        collect();
      });
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
    };
  }, [pathname]);

  return null;
}
