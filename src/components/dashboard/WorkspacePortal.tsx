"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

const subscribe = () => () => {};
const clientBody = () => document.body;
const serverBody = () => null;

/** Fixed overlays must escape the scrolling workspace and its stacking contexts. */
export default function WorkspacePortal({ children }: { children: ReactNode }) {
  const body = useSyncExternalStore(subscribe, clientBody, serverBody);
  return body ? createPortal(<div data-workspace-overlay-root style={{ position: "relative", zIndex: 20000 }}>{children}</div>, body) : null;
}
