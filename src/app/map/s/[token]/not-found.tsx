import Link from "next/link";

/** 열리지 않는 지도 링크(공유를 껐거나, 새 링크로 바꿨거나, 월드가 없어졌거나, 잘못된 주소). 이유는 가리지 않는다. */
export default function SharedMapNotFound() {
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-neutral-50 p-6 text-center">
    <h1 className="text-lg font-bold text-neutral-800">지도를 열 수 없어요</h1>
    <p className="max-w-sm text-sm leading-relaxed text-neutral-600">링크 공유가 꺼졌거나 새 링크로 바뀌었어요. 지도를 공유한 사람에게 새 링크를 받아 주세요.</p>
    <Link href="/" className="text-sm font-semibold text-neutral-800 underline underline-offset-4">BlockCanvas로 가기</Link>
  </main>;
}
