"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { getWorldMapShare, shareWorldMap, unshareWorldMap } from "@/app/actions/worldMapShare";
import { mapShareUrl } from "@/lib/map-tiles/share";
import WorldActionDialog from "./WorldActionDialog";
import styles from "./WorldDetail.module.css";

type Reply = Awaited<ReturnType<typeof getWorldMapShare>>;
const FAILED = "링크 공유를 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";

/**
 * 월드 지도의 링크 공유 창(소유자 전용, 건축 대시보드 월드 상세의 지도 탭). 링크를 받은 사람은 로그인하지 않아도
 * 그 월드의 웹 지도를 둘러보기만 한다(src/app/map/s/[token]). 새 링크로 바꾸거나 공유를 끄면 예전 링크는 바로 안 열린다.
 */
export default function WorldMapShareDialog({ worldId, worldName, suspended = false, onClose }: {
  worldId: string;
  worldName: string;
  /** 관리자가 이 월드의 공유를 정지함(explore_suspended): 링크가 열리지 않고, 새 링크도 만들지 않는다. 끄기만 된다. */
  suspended?: boolean;
  onClose: () => void;
}) {
  // undefined: 아직 모름(불러오는 중이거나 불러오지 못함), null: 공유 꺼짐.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    getWorldMapShare(worldId).then(
      reply => { if (!live) return; if (reply.success) setToken(reply.token); else setMessage({ error: true, text: reply.error }); },
      () => { if (live) setMessage({ error: true, text: FAILED }); },
    ).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [worldId]);

  const run = async (action: () => Promise<Reply>, done: string) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const reply = await action();
      if (!reply.success) setMessage({ error: true, text: reply.error });
      else {
        setToken(reply.token);
        if (done) setMessage({ error: false, text: done });
      }
    } catch { setMessage({ error: true, text: FAILED }); }
    finally { setBusy(false); }
  };
  const url = token ? mapShareUrl(token, window.location.origin) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setMessage({ error: false, text: "링크를 복사했어요." });
    } catch {
      // http 로 열었거나 브라우저가 막은 경우: 주소를 선택해 두고 직접 복사하게 한다.
      inputRef.current?.select();
      setMessage({ error: false, text: "자동으로 복사하지 못했어요. 선택된 주소를 직접 복사해 주세요." });
    }
  };
  const shown = !loading && token && !suspended;

  return <WorldActionDialog title="지도 링크 공유" busy={busy} onClose={onClose}>
    <div className={styles.entityConfirmation}>
      <h3>지도 링크 공유</h3>
      <p>링크를 받은 사람은 로그인하지 않아도 <strong>{worldName}</strong>의 지도를 둘러보기만 할 수 있어요. 월드에 들어가거나 무언가를 바꿀 수는 없어요.</p>
      {suspended && <p role="alert" className={styles.modalFeedback} data-error="true">관리자가 이 월드의 공유를 정지해서 링크가 열리지 않아요.</p>}
      {loading ? <p>공유 상태를 불러오는 중…</p> : shown ? <>
        <div>
          <input ref={inputRef} readOnly value={url} aria-label="지도 공유 링크" onFocus={event => event.currentTarget.select()}
            className="min-h-12 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-800" />
          <button type="button" disabled={busy} onClick={() => void copy()}><Copy size={16} aria-hidden="true" className="mr-1 inline align-[-3px]" /> 복사</button>
        </div>
        <p className="text-[13px] text-neutral-500">지도는 약 15분마다 새로 그려져요. 새 링크로 바꾸거나 공유를 끄면 이 링크는 바로 열리지 않아요.</p>
      </> : token === null && !suspended ? <p>지금은 링크로 공유하지 않고 있어요.</p> : null}
      {message && <p role={message.error ? "alert" : "status"} className={styles.modalFeedback} data-error={message.error || undefined}>{message.text}</p>}
      <div>
        <button type="button" data-dialog-autofocus disabled={busy} onClick={onClose}>닫기</button>
        {!loading && token === null && !suspended &&
          <button type="button" disabled={busy} onClick={() => void run(() => shareWorldMap(worldId, false), "")}>링크 만들기</button>}
        {shown &&
          <button type="button" disabled={busy} onClick={() => void run(() => shareWorldMap(worldId, true), "새 링크를 만들었어요. 예전 링크는 이제 열리지 않아요.")}>새 링크로 바꾸기</button>}
        {!loading && token &&
          <button type="button" data-danger disabled={busy} onClick={() => void run(() => unshareWorldMap(worldId), "공유를 껐어요. 예전 링크는 이제 열리지 않아요.")}>공유 끄기</button>}
      </div>
    </div>
  </WorldActionDialog>;
}
