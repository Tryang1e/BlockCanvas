import {
  minecraftLinkHelp,
  normalizeMinecraftLinkError,
  MINECRAFT_LINK_FAQ_CODES,
  type MinecraftLinkHelp,
} from "@/lib/minecraftLinkHelp";

// 마인크래프트(Microsoft) 연동 실패 안내 — 허브(서버 컴포넌트)·대시보드(클라이언트) 공용이라 훅을 쓰지 않는다.

const LINK_CLASS = "text-[11px] font-semibold text-neutral-600 underline hover:text-black";

function HelpBody({ help }: { help: MinecraftLinkHelp }) {
  return (
    <>
      <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-neutral-600">
        {help.steps.map((s) => (
          <li key={s}>· {s}</li>
        ))}
      </ul>
      {help.links.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
          {help.links.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
              {l.label} ↗
            </a>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * 연동 실패 카드 — 원인, 해결 순서, 바로가기, 다시 연결 버튼.
 * code 는 주소창에서 온 값이라 normalize 로 알려진 코드만 쓴다. 차단·미설정은 다시 시도해도 같아서 버튼을 숨긴다.
 * 다시 연결하면 Microsoft 계정 선택 화면이 항상 뜬다(buildAuthorizeUrl 의 prompt=select_account).
 */
export function MinecraftLinkHelpCard({ code, retryHref }: { code: string | null | undefined; retryHref: string | null }) {
  const c = normalizeMinecraftLinkError(code);
  const help = minecraftLinkHelp(c);
  const retry = retryHref && c !== "blocked" && c !== "oauth_not_configured" ? retryHref : null;
  return (
    <div role="alert" className="rounded-2xl border border-rose-100 bg-rose-50/50 p-4 text-left">
      <p className="text-xs font-bold text-rose-600">{help.title}</p>
      <HelpBody help={help} />
      {retry && (
        <a
          href={retry}
          className="mt-3 inline-flex items-center justify-center px-3.5 py-2 rounded-xl bg-black text-white text-xs font-bold hover:bg-neutral-800 transition-colors"
        >
          다시 연결하기
        </a>
      )}
    </div>
  );
}

/** "연결이 안 될 때" — 자주 막히는 경우를 미리 펼쳐 볼 수 있게. */
export function MinecraftLinkFaq() {
  return (
    <details className="text-left">
      <summary className="cursor-pointer text-[11px] font-semibold text-neutral-400 hover:text-black select-none">
        연결이 안 될 때
      </summary>
      <div className="mt-2 space-y-3 pl-1">
        {MINECRAFT_LINK_FAQ_CODES.map((code) => {
          const help = minecraftLinkHelp(code);
          return (
            <div key={code}>
              <p className="text-[11px] font-bold text-neutral-700">{help.title}</p>
              <HelpBody help={help} />
            </div>
          );
        })}
      </div>
    </details>
  );
}
