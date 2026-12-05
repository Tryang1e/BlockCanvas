"use client";

import {useEffect,useRef,useState} from "react";
import {Loader2,RefreshCw} from "lucide-react";
import {expandedWorldHeight,formatWorldHeight,parseWorldHeight,type WorldHeight} from "@/lib/worldHeight";

export default function WorldHeightControl({worldId,editable}:{worldId:string;editable:boolean}) {
  const [height,setHeight]=useState<WorldHeight|null>(null);
  const [busy,setBusy]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [message,setMessage]=useState<string|null>(null);
  const operation=useRef(0);
  useEffect(()=>{const abort=new AbortController();const current=++operation.current;
    fetch(`/api/world/${worldId}/height`,{cache:"no-store",signal:abort.signal}).then(r=>r.json()).then(result=>{
      if(operation.current!==current)return;
      const parsed=parseWorldHeight(result.height);setHeight(parsed);setMessage(parsed?null:result.error||"높이 확인 실패");
    }).catch(e=>{if(!abort.signal.aborted)setMessage(e instanceof Error?e.message:"높이 확인 실패");});
    return ()=>{abort.abort();
      // This is an async-operation counter, not a DOM ref; invalidate the latest running operation on unmount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      operation.current++;
    };
  },[worldId]);
  const expanded=height?expandedWorldHeight(height):false;
  const reload=async()=>{setBusy(true);try {const r=await fetch(`/api/world/${worldId}/height`,{cache:"no-store",signal:AbortSignal.timeout(90000)});const result=await r.json();
    const parsed=parseWorldHeight(result.height);setHeight(parsed);setMessage(parsed?null:result.error||"높이 확인 실패");}catch{setMessage("높이 확인 실패. 잠시 후 다시 시도해 주세요.");}finally{setBusy(false);}};
  const change=async()=>{
    setConfirm(false);setBusy(true);setMessage(null);const current=++operation.current;
    try {
      const response=await fetch(`/api/world/${worldId}/height`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expanded:!expanded}),signal:AbortSignal.timeout(20000)});
      const started=await response.json();if(!response.ok||!started.job?.id)throw new Error(started.error||"높이 변경 요청 실패");
      const deadline=Date.now()+12*60_000;
      while(Date.now()<deadline) {
        if(operation.current!==current)return;
        const status=await fetch(`/api/world/${worldId}/height?job=${encodeURIComponent(started.job.id)}`,{cache:"no-store",signal:AbortSignal.timeout(15000)});
        const data=await status.json();if(!status.ok||!data.job)throw new Error(data.error||"상태 확인 실패");
        if(data.job.status==="error")throw new Error(data.job.error||"높이 변경 실패");
        if(data.job.status==="done") {
          const applied=parseWorldHeight(data.job.result?.height);if(!applied)throw new Error("높이 변경 결과를 확인하지 못했습니다.");
          setHeight(applied);setMessage("높이 설정을 저장했습니다. 다음 입장 시 적용됩니다. 변경 전 자동 백업은 기존 합계 5개 제한에 포함됩니다.");return;
        }
        await new Promise(resolve=>setTimeout(resolve,2000));
      }
      throw new Error("응답 대기 시간이 지났습니다. 실제 높이를 새로 확인해 주세요.");
    }catch(e){if(operation.current===current)setMessage(e instanceof Error?e.message:"높이 변경 실패");}
    finally{if(operation.current===current)setBusy(false);}
  };
  return <div className="px-3 py-3 space-y-2">
    <div className="flex items-center justify-between gap-3">
      <div><p className="text-[13px] text-neutral-700">확장 높이 <span className="text-[11px] text-neutral-400">(개인월드 전용)</span></p>
        <p className="text-[11px] text-neutral-500">{height?`${expanded?"On":"Off"} · ${formatWorldHeight(height)}`:"실제 월드 높이 확인 중"}</p></div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={reload} disabled={busy} aria-label="월드 높이 새로 확인" className="text-neutral-500 disabled:opacity-40"><RefreshCw size={13}/></button>
        {editable&&<button type="button" disabled={busy||!height} onClick={()=>setConfirm(true)} data-world-action="primary" className="rounded-lg px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40">
          {busy?<Loader2 size={13} className="animate-spin"/>:expanded?"확장 끄기":"확장 켜기"}</button>}
      </div>
    </div>
    <p className="text-[10px] text-neutral-400">Off: -64~319 · On: -2000~2015(Y=2000 포함). 월드에 아무도 없을 때만 변경됩니다. 범위 밖 데이터가 있으면 축소하지 않습니다.</p>
    {confirm&&<div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-2">
      <p>{expanded?"기본 높이로 줄일까요? 범위 밖 블록·엔티티가 있으면 데이터는 지우지 않고 변경을 거부합니다.":"확장 높이(-2000~2015)를 켤까요? 다른 월드와 플롯 높이는 바뀌지 않습니다."} 변경 전 자동 백업 1개가 생성됩니다.</p>
      <div className="flex justify-end gap-3"><button type="button" onClick={()=>setConfirm(false)}>취소</button><button type="button" className="font-bold" onClick={change}>확인 후 변경</button></div>
    </div>}
    {message&&<p role="status" className="text-[11px] text-amber-800 leading-relaxed">{message}</p>}
  </div>;
}
