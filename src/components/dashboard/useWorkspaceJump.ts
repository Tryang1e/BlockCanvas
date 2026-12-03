"use client";

import { useCallback, useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollToPlugin } from "gsap/ScrollToPlugin";

// A workspace can contain several hook users. A new jump replaces its previous one.
const running = new WeakMap<HTMLElement, () => void>();
const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab", "Escape"]);
const outlineProperties = ["outline-color", "outline-style", "outline-width", "outline-offset"];
const scrollProperties = ["scroll-behavior", "scroll-snap-type"];

export type WorkspaceJumpOptions = {
  align?: "nearest" | "start";
  focus?: boolean;
  highlight?: boolean;
};

function saveStyles(element: HTMLElement, properties: string[]) {
  const saved = properties.map((property) => [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)]);
  return () => {
    for (const [property, value, priority] of saved) {
      if (value) element.style.setProperty(property, value, priority);
      else element.style.removeProperty(property);
    }
  };
}

/** Jump within the nearest workspace only. Targets should have an id and tabIndex={-1}. */
export function useWorkspaceJump(active = true) {
  const enabled = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);

  const stop = useCallback(() => { cleanup.current?.(); }, []);

  useEffect(() => {
    enabled.current = active;
    if (!active) stop();
    return () => { enabled.current = false; stop(); };
  }, [active, stop]);

  return useCallback((target: HTMLElement | null, options?: WorkspaceJumpOptions) => {
    stop();
    if (!enabled.current || !target?.isConnected || target.closest("[hidden]") || !target.getClientRects().length) return;
    const container = target.closest<HTMLElement>("[data-workspace-scroll]");
    if (!container || container === target || container.clientHeight <= 0) return;
    running.get(container)?.();

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const stickyHeight = Array.from(container.querySelectorAll<HTMLElement>("[data-workspace-sticky]"))
      .filter((element) => element.closest("[data-workspace-scroll]") === container
        && element.getClientRects().length > 0
        && element !== target && !target.contains(element) && !element.contains(target)
        && !!(element.compareDocumentPosition(target) & window.Node.DOCUMENT_POSITION_FOLLOWING))
      .reduce((height, element) => {
        const style = window.getComputedStyle(element);
        const inset = style.position === "sticky" ? Number.parseFloat(style.top) : 0;
        // Preceding toolbars may stick only after scrolling; reserve their full bottom edge.
        // A later toolbar or the destination's own menu cannot cover the destination heading.
        // Static markers and an automatic inset retain the original height-only offset.
        return Math.max(height, element.getBoundingClientRect().height + (Number.isFinite(inset) ? inset : 0));
      }, 0);
    const top = Math.max(0, containerRect.top + container.clientTop) + stickyHeight + 12;
    const bottom = Math.min(window.innerHeight, containerRect.top + container.clientTop + container.clientHeight) - 12;
    if (bottom <= top) return;

    // Explicit navigation can align a section even when its heading is barely visible.
    // Nearest alignment keeps incidental focus changes from moving a readable section.
    let delta = 0;
    if (options?.align === "start" || targetRect.top < top || targetRect.top >= bottom) delta = targetRect.top - top;
    else if (targetRect.height <= bottom - top && targetRect.bottom > bottom) delta = targetRect.bottom - bottom;
    const destination = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + delta));
    const shouldScroll = Math.abs(destination - container.scrollTop) > 1;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const reduced = motion.matches;
    const restoreScroll = saveStyles(container, scrollProperties);
    let restoreOutline: (() => void) | null = null;
    let scrollTween: gsap.core.Tween | null = null;
    let outlineTween: gsap.core.Tween | null = null;
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    function cancel() {
      if (disposed) return;
      disposed = true;
      scrollTween?.kill();
      outlineTween?.kill();
      if (highlightTimer !== null) clearTimeout(highlightTimer);
      container!.removeEventListener("wheel", cancel, true);
      container!.removeEventListener("touchstart", cancel, true);
      container!.removeEventListener("pointerdown", cancel, true);
      container!.removeEventListener("keydown", onKey, true);
      motion.removeEventListener("change", onMotionChange);
      restoreOutline?.();
      restoreScroll();
      if (running.get(container!) === cancel) running.delete(container!);
      if (cleanup.current === cancel) cleanup.current = null;
    }

    function onKey(event: KeyboardEvent) { if (scrollKeys.has(event.key)) cancel(); }
    function onMotionChange(event: MediaQueryListEvent) { if (event.matches) cancel(); }

    function arrive() {
      if (disposed || !enabled.current || !target!.isConnected || target!.closest("[hidden]") || !target!.getClientRects().length) { cancel(); return; }
      if (options?.focus !== false) target!.focus({ preventScroll: true });
      if (disposed) return;
      if (options?.highlight === false) { cancel(); return; }
      restoreOutline = saveStyles(target!, outlineProperties);
      const accent = window.getComputedStyle(container!).getPropertyValue("--build-accent").trim() || "#c84535";
      target!.style.setProperty("outline-color", accent);
      target!.style.setProperty("outline-style", "solid");
      target!.style.setProperty("outline-width", "2px");
      target!.style.setProperty("outline-offset", "3px");
      if (reduced) highlightTimer = setTimeout(cancel, 800);
      else {
        const [red, green, blue] = gsap.utils.splitColor(window.getComputedStyle(target!).outlineColor);
        outlineTween = gsap.to(target, { outlineColor: `rgba(${red}, ${green}, ${blue}, 0)`, duration: 0.8, ease: "power1.out", onComplete: cancel });
      }
    }

    cleanup.current = cancel;
    running.set(container, cancel);
    container.addEventListener("wheel", cancel, { passive: true, capture: true });
    container.addEventListener("touchstart", cancel, { passive: true, capture: true });
    container.addEventListener("pointerdown", cancel, { passive: true, capture: true });
    container.addEventListener("keydown", onKey, true);
    motion.addEventListener("change", onMotionChange);

    if (!shouldScroll) { arrive(); return; }
    // ScrollToPlugin changes these properties too. Restore them even if a tween is killed mid-flight.
    container.style.setProperty("scroll-behavior", "auto");
    container.style.setProperty("scroll-snap-type", "none");
    if (reduced) {
      container.scrollTop = destination;
      arrive();
      return;
    }
    gsap.registerPlugin(ScrollToPlugin);
    scrollTween = gsap.to(container, {
      scrollTo: { y: destination, autoKill: true, onAutoKill: cancel },
      duration: 0.35,
      ease: "power2.out",
      onComplete: arrive,
    });
  }, [stop]);
}

export default useWorkspaceJump;
