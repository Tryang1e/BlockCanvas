"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { Check } from "lucide-react";
import { plotWorldTitle } from "@/lib/plotWorlds";
import styles from "./PlotsView.module.css";
import tipStyles from "./PlotTile.module.css";

interface PlotTileProps {
  plot: {
    uid: string;
    id: string;
    world: string;
    alias: string | null;
    owned: boolean;
    ownerName?: string;
    trusted: { name: string }[];
    auctionPrice?: number | null;
  };
  selected: boolean;
  active: boolean;
  onSelect: () => void;
}

type Placement = CSSProperties;

/** Compact plot picker. Details live outside the scrolling list so they cannot be clipped. */
export default function PlotTile({ plot, selected, active, onSelect }: PlotTileProps) {
  const tooltipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyboardFocus = useRef(false);
  const pointerFocus = useRef(false);
  const [state, setState] = useState<{ active: boolean; placement: Placement | null }>({ active, placement: null });

  // The workspace keeps inactive tabs mounted; never restore an old tooltip on return.
  if (state.active !== active) setState({ active, placement: null });
  const placement = state.active === active && active ? state.placement : null;

  const cancelTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const dismiss = useCallback(() => {
    cancelTimer();
    setState((previous) => previous.placement ? { ...previous, placement: null } : previous);
  }, [cancelTimer]);

  const show = useCallback(() => {
    cancelTimer();
    const button = buttonRef.current;
    if (!active || !button) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(256, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const below = window.innerHeight - rect.bottom - 16;
    const above = rect.top - 16;
    // Prefer the requested bottom placement; only flip at the viewport edge.
    const requiredHeight = tooltipRef.current ? tooltipRef.current.scrollHeight + 2 : 190;
    const onBottom = below >= requiredHeight || below >= above;
    const next: Placement = {
      left, width,
      ...(onBottom ? { top: rect.bottom + 8 } : { bottom: window.innerHeight - rect.top + 8 }),
      maxHeight: Math.max(48, onBottom ? below : above),
    };
    setState((previous) => previous.active === active && previous.placement &&
      Object.entries(next).every(([key, value]) => previous.placement?.[key as keyof Placement] === value) &&
      previous.placement.top === next.top && previous.placement.bottom === next.bottom
      ? previous : { active, placement: next });
  }, [active, cancelTimer]);

  const open = !!placement;
  // Measure the actual content before paint, including long names and auction prices.
  useLayoutEffect(() => {
    if (!open) return;
    show();
  }, [open, show, plot.alias, plot.ownerName, plot.auctionPrice, plot.trusted.length]);

  const leave = () => {
    cancelTimer();
    if (!keyboardFocus.current) timer.current = setTimeout(dismiss, 140);
  };

  useEffect(() => () => {
    cancelTimer();
    keyboardFocus.current = false;
    pointerFocus.current = false;
  }, [active, cancelTimer]);

  useEffect(() => {
    if (!placement) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && tooltipRef.current?.contains(event.target)) return;
      const button = buttonRef.current;
      if (keyboardFocus.current && button && event.target instanceof Element && event.target.contains(button)) {
        const rect = button.getBoundingClientRect();
        const bounds = event.target.getBoundingClientRect();
        if (rect.top >= Math.max(0, bounds.top) && rect.bottom <= Math.min(window.innerHeight, bounds.bottom)) {
          show();
          return;
        }
      }
      dismiss();
    };
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && tooltipRef.current?.contains(event.target)) return;
      dismiss();
    };
    const onOtherTile = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-plot-uid]") && !buttonRef.current?.contains(event.target)) dismiss();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("pointerover", onOtherTile);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("pointerover", onOtherTile);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [placement, dismiss, show]);

  const world = plotWorldTitle(plot.world);
  const ownership = plot.owned ? "내 플롯" : "초대된 플롯";
  const label = `${world}, 플롯 ${plot.id}${plot.alias ? `, ${plot.alias}` : ""}, ${ownership}${plot.auctionPrice != null ? ", 경매중" : ""}`;
  const coordinates = plot.id.split(";");

  return <>
    <button
      ref={buttonRef}
      type="button"
      className={styles.plotCard}
      aria-label={label}
      aria-pressed={selected}
      aria-describedby={placement ? tooltipId : undefined}
      data-plot-uid={plot.uid}
      onClick={onSelect}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") show();
      }}
      onPointerLeave={leave}
      onPointerDown={() => { pointerFocus.current = true; keyboardFocus.current = false; dismiss(); }}
      onFocus={() => {
        if (!pointerFocus.current) { keyboardFocus.current = true; show(); }
        pointerFocus.current = false;
      }}
      onBlur={() => { keyboardFocus.current = false; pointerFocus.current = false; leave(); }}
    >
      <Image className={styles.plotIcon} src="/world-icons/Grass_Block.png" alt="" width={32} height={32} sizes="32px" draggable={false} />
      <span className={styles.plotCoordinates} aria-hidden="true">{coordinates.map((coordinate, index) => <span key={index}>{index > 0 && <span aria-hidden="true">, </span>}{coordinate}</span>)}</span>
      {selected && <Check className={styles.plotSelectedMark} size={13} strokeWidth={3} aria-hidden="true" />}
    </button>
    {placement && createPortal(<div
      ref={tooltipRef}
      id={tooltipId}
      role="tooltip"
      className={tipStyles.tooltip}
      style={placement}
      data-side={placement.top !== undefined ? "bottom" : "top"}
      onPointerEnter={cancelTimer}
      onPointerLeave={leave}
    >
      <strong>{plot.alias || `플롯 ${plot.id}`}</strong>
      <p className={tipStyles.location}>{world} · {plot.id}</p>
      <dl>
        <div><dt>소유</dt><dd>{plot.owned ? "내 플롯" : plot.ownerName ? `${plot.ownerName} · 초대됨` : "초대된 플롯"}</dd></div>
        <div><dt>초대된 멤버</dt><dd>{plot.trusted.length}명</dd></div>
        {plot.auctionPrice != null && <div><dt>경매중</dt><dd>{plot.auctionPrice.toLocaleString()}코인</dd></div>}
      </dl>
      <span className={tipStyles.hint}>클릭하면 지도와 관리 정보가 열립니다.</span>
    </div>, document.body)}
  </>;
}
