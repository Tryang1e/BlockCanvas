"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import gsap from "gsap";
import styles from "./SchematicsView.module.css";

export default function SchematicDialog({ title, children, onClose, busy = false, tone }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  tone?: "world";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPointerDown = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-autofocus]")?.focus();
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(dialog, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.2, ease: "power2.out" });
    });
    return () => {
      media.revert();
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      data-tone={tone}
      style={{ margin: "auto" }}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onPointerDown={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        backdropPointerDown.current = event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
      }}
      onClick={(event) => {
        const beganOnBackdrop = backdropPointerDown.current;
        backdropPointerDown.current = false;
        if (!beganOnBackdrop || event.target !== event.currentTarget || busy) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
    >
      <div className={styles.dialogHeader}>
        <h3 id={titleId}>{title}</h3>
        <button type="button" onClick={onClose} disabled={busy} aria-label={`${title} 닫기`} className={styles.iconButton}><X size={19} /></button>
      </div>
      <div className={styles.dialogBody}>{children}</div>
    </dialog>
  );
}
