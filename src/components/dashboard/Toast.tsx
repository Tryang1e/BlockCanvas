"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { CheckCircle2, ShieldAlert, X } from "lucide-react";
import styles from "./Toast.module.css";

gsap.registerPlugin(useGSAP);

export type ToastMsg = { type: "success" | "error"; text: string } | null;
const subscribe = () => () => {};
const clientBody = () => document.body;
const serverBody = () => null;

/** Success stays for six seconds; reading with pointer/keyboard pauses dismissal. */
export default function Toast({ message, onClose, active = true }: { message: ToastMsg; onClose: () => void; active?: boolean }) {
  const body = useSyncExternalStore(subscribe, clientBody, serverBody);
  const toastRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);

  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!active || message?.type !== "success") return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay: number) => {
      timer = setTimeout(() => {
        if (toastRef.current?.matches(":hover, :focus-within")) schedule(1000);
        else closeRef.current();
      }, delay);
    };
    schedule(6000);
    return () => clearTimeout(timer);
  }, [message, active]);

  useGSAP(() => {
    if (!active || !toastRef.current || !message) return;
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(toastRef.current, { opacity: 0, y: 12 }, {
        opacity: 1, y: 0, duration: 0.2, ease: "power2.out", clearProps: "opacity,transform",
      });
    });
    return () => media.revert();
  }, { dependencies: [message, body, active], revertOnUpdate: true });

  if (!active || !message || !body) return null;
  return createPortal(
    <div ref={toastRef} className={styles.toast} data-tone={message.type}
      role={message.type === "error" ? "alert" : "status"}
      aria-live={message.type === "error" ? "assertive" : "polite"} aria-atomic="true">
      <span className={styles.icon} aria-hidden="true">
        {message.type === "success" ? <CheckCircle2 size={22} /> : <ShieldAlert size={22} />}
      </span>
      <div className={styles.body}>
        <strong>{message.type === "success" ? "완료했습니다" : "확인해 주세요"}</strong>
        <p>{message.text}</p>
      </div>
      <button type="button" onClick={onClose} aria-label="알림 닫기" className={styles.close}><X size={18} /></button>
    </div>, body,
  );
}
