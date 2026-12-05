// 마인크래프트(Microsoft) 연동 실패 원인별 안내 — 허브·대시보드 공용. import 없음(노드 테스트 러너가 직접 불러 쓴다).

export type MinecraftLinkErrorCode =
  | "cancelled"
  | "no_xbox_profile"
  | "kr_verification"
  | "child_account"
  | "xbox_region"
  | "no_java"
  | "already_linked"
  | "blocked"
  | "oauth_not_configured"
  | "invalid_state"
  | "oauth_failed";

const CODES: readonly MinecraftLinkErrorCode[] = [
  "cancelled",
  "no_xbox_profile",
  "kr_verification",
  "child_account",
  "xbox_region",
  "no_java",
  "already_linked",
  "blocked",
  "oauth_not_configured",
  "invalid_state",
  "oauth_failed",
];

/** 쿼리스트링 등 밖에서 온 값 → 알려진 코드. 모르는 값은 oauth_failed(임의 문구를 화면에 그대로 싣지 않는다). */
export function normalizeMinecraftLinkError(raw: string | null | undefined): MinecraftLinkErrorCode {
  return CODES.find((c) => c === raw) ?? "oauth_failed";
}

/** Microsoft 가 콜백에 붙여 주는 error 파라미터 → 코드. 사용자가 동의 화면에서 취소하면 access_denied. */
export function oauthErrorParamCode(param: string | null | undefined): MinecraftLinkErrorCode {
  return param === "access_denied" ? "cancelled" : "oauth_failed";
}

export interface MinecraftLinkHelp {
  title: string;
  steps: string[];
  links: { label: string; href: string }[];
}

const HELP: Record<MinecraftLinkErrorCode, MinecraftLinkHelp> = {
  cancelled: {
    title: "Microsoft 로그인을 취소했어요.",
    steps: ["다시 연결하려면 아래 버튼을 눌러 주세요."],
    links: [],
  },
  no_xbox_profile: {
    title: "이 Microsoft 계정에 Xbox 프로필이 없어요.",
    steps: [
      "xbox.com 에 같은 Microsoft 계정으로 로그인해 Xbox 프로필을 만들어 주세요. (무료)",
      "프로필을 만든 뒤 다시 연결해 주세요.",
    ],
    links: [{ label: "Xbox 프로필 만들기", href: "https://www.xbox.com/ko-KR/" }],
  },
  kr_verification: {
    title: "한국 Microsoft 계정은 Xbox 본인(연령) 인증을 먼저 해야 해요.",
    steps: [
      "account.xbox.com 에 같은 Microsoft 계정으로 로그인해 안내에 따라 본인 인증을 마쳐 주세요.",
      "인증을 마친 뒤 다시 연결해 주세요.",
    ],
    links: [{ label: "Xbox 계정 페이지 열기", href: "https://account.xbox.com/" }],
  },
  child_account: {
    title: "만 18세 미만 Microsoft 계정은 보호자의 가족 그룹에 있어야 해요.",
    steps: [
      "보호자가 Microsoft 가족 설정에서 이 계정을 가족 구성원으로 추가해 주세요.",
      "추가된 뒤 다시 연결해 주세요.",
    ],
    links: [{ label: "Microsoft 가족 설정", href: "https://family.microsoft.com/" }],
  },
  xbox_region: {
    title: "이 Microsoft 계정의 국가·지역에서는 Xbox 서비스를 쓸 수 없어요.",
    steps: [
      "Microsoft 계정의 국가·지역 설정을 확인해 주세요.",
      "마인크래프트를 산 다른 Microsoft 계정이 있다면 그 계정으로 다시 시도해 주세요.",
    ],
    links: [{ label: "Microsoft 계정 정보", href: "https://account.microsoft.com/profile" }],
  },
  no_java: {
    title: "이 Microsoft 계정에서 마인크래프트 자바 에디션을 찾지 못했어요.",
    steps: [
      "자바 에디션을 다른 Microsoft 계정으로 샀다면, 다시 시도할 때 그 계정을 골라 주세요.",
      "게임패스나 새로 산 계정이라면 마인크래프트 런처에서 자바 에디션을 한 번 실행해 프로필 이름을 먼저 만들어 주세요.",
      "휴대폰·콘솔용(베드락 에디션)만 있는 계정은 연결할 수 없어요. 이 서버는 자바 에디션 전용이에요.",
    ],
    links: [{ label: "마인크래프트 런처 받기", href: "https://www.minecraft.net/ko-kr/download" }],
  },
  already_linked: {
    title: "이 마인크래프트 계정은 이미 다른 웹 계정에 연결돼 있어요.",
    steps: [
      "예전에 만든 웹 계정으로 로그인해 확인해 주세요. 아이디가 기억나지 않으면 로그인 화면의 아이디 찾기를 이용해 주세요.",
      "예전 계정이 있는데 Discord로 새로 가입했다면, 새 계정은 계정 설정에서 탈퇴한 뒤 예전 계정에 로그인해 Discord를 연결해 주세요.",
      "내가 연결한 적이 없는데 연결돼 있다면 운영진에게 문의해 주세요.",
    ],
    links: [],
  },
  blocked: {
    title: "이 마인크래프트 계정은 이용이 제한돼 연결할 수 없어요.",
    steps: ["문의가 필요하면 운영진에게 연락해 주세요."],
    links: [],
  },
  oauth_not_configured: {
    title: "Microsoft 로그인이 아직 설정되지 않았어요.",
    steps: ["관리자 설정이 필요해요. 운영진에게 알려 주세요."],
    links: [],
  },
  invalid_state: {
    title: "보안 확인 시간이 지났어요.",
    steps: ["로그인 창을 오래 열어 두면 생길 수 있어요. 다시 시도해 주세요."],
    links: [],
  },
  oauth_failed: {
    title: "Microsoft 인증에 실패했어요.",
    steps: [
      "잠시 후 다시 시도해 주세요.",
      "계속 안 되면 로그인 화면에서 다른 Microsoft 계정이 자동으로 골라지지 않았는지 확인해 주세요.",
    ],
    links: [],
  },
};

export function minecraftLinkHelp(code: MinecraftLinkErrorCode): MinecraftLinkHelp {
  return HELP[code];
}

/** 연결 버튼 옆에 미리 보여주는 한 줄. */
export const MINECRAFT_LINK_HINT = "마인크래프트 런처에 로그인하는 Microsoft 계정으로 로그인하세요.";

/** "연동이 안 될 때" 펼침에 보여줄, 자주 막히는 경우. */
export const MINECRAFT_LINK_FAQ_CODES: MinecraftLinkErrorCode[] = ["no_java", "kr_verification", "no_xbox_profile", "child_account"];
