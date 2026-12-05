"use client";

import { useEffect, useRef, type ReactNode } from "react";
import gsap from "gsap";
import styles from "./WorldActionDialog.module.css";

/** Native modality keeps every background control inert, including keyboard navigation. */
export default function WorldActionDialog({ title, children, onClose, busy = false, wide = false }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  wide?: boolean | "editor";
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropPointerDown = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-autofocus]")?.focus({ preventScroll: true });
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(dialog, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.18, ease: "power2.out", clearProps: "opacity,transform" });
    });
    return () => {
      media.revert();
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.closest("[hidden], [inert]")) previous.focus({ preventScroll: true });
    };
  }, []);

  return <dialog ref={dialogRef} className={styles.dialog} data-wide={wide || undefined} aria-label={title} aria-modal="true" aria-busy={busy}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onPointerDown={(event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      backdropPointerDown.current = event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
    }}
    onClick={(event) => {
      const fromBackdrop = backdropPointerDown.current;
      backdropPointerDown.current = false;
      if (!fromBackdrop || busy || event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}>
    {children}
  </dialog>;
}
